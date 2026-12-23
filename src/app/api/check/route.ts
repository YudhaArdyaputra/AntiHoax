import { NextRequest } from "next/server";
import { ZodError } from "zod";
import { runFactCheckPipeline, type PipelineInput } from "@/lib/pipeline";
import { GeminiServiceError, withInFlightDedup } from "@/lib/pipeline/client";
import { deleteGeminiFile } from "@/lib/pipeline/files";
import { supabaseAdmin } from "@/lib/supabase";
import { checkRateLimit, getCached, setCache, CACHE_TTL_SECONDS } from "@/lib/redis";
import {
  hashContent,
  isValidImageType,
  isValidVideoType,
  isValidVideoUrl,
  normalizeVerdict,
} from "@/lib/utils";
import type { FactCheckResult, InputType } from "@/types";

export const maxDuration = 60;

export async function POST(request: NextRequest) {
  let uploadedGeminiFileName: string | undefined;

  try {
    // 1. Rate Limiting (Upstash Redis if configured, else in-memory per instance)
    const forwarded = request.headers.get("x-forwarded-for");
    const realIp = request.headers.get("x-real-ip");
    const ip = forwarded?.split(",")[0]?.trim() || realIp || "anonymous";

    const { success, retryAfterSeconds } = await checkRateLimit(ip, "check");
    if (!success) {
      return Response.json(
        {
          error: `Terlalu banyak permintaan. Tunggu ${retryAfterSeconds} detik sebelum mencoba lagi.`,
          retry_after: retryAfterSeconds,
        },
        {
          status: 429,
          headers: { "Retry-After": String(retryAfterSeconds) },
        }
      );
    }

    // 2. Request Validation
    const body = await request.json();
    const {
      inputType,
      content,
      caption,
      imageBase64,
      imageMimeType,
      videoUrl,
      videoBase64,
      videoMimeType,
      geminiFileUri,
      geminiFileMimeType,
      geminiFileName,
    } = body as {
      inputType?: InputType;
      content?: string;
      caption?: string;
      imageBase64?: string;
      imageMimeType?: string;
      videoUrl?: string;
      videoBase64?: string;
      videoMimeType?: string;
      geminiFileUri?: string;
      geminiFileMimeType?: string;
      geminiFileName?: string;
    };

    if (geminiFileName) {
      uploadedGeminiFileName = geminiFileName;
    }

    if (!inputType || !["text", "image", "video"].includes(inputType)) {
      return Response.json(
        { error: "Tipe input harus 'text', 'image', atau 'video'." },
        { status: 400 }
      );
    }

    let pipelineInput: PipelineInput;
    let rawCacheKey: string;
    let dbInputContent: string;

    if (inputType === "text") {
      if (!content || typeof content !== "string" || content.trim().length === 0) {
        return Response.json(
          { error: "Teks tidak boleh kosong." },
          { status: 400 }
        );
      }
      if (content.length > 3000) {
        return Response.json(
          { error: "Teks terlalu panjang. Maksimal 3000 karakter." },
          { status: 400 }
        );
      }
      pipelineInput = { inputType: "text", content: content.trim() };
      rawCacheKey = `text:${content.trim()}`;
      dbInputContent = content.trim();
    } else if (inputType === "image") {
      if (!imageBase64 || !imageMimeType) {
        return Response.json(
          { error: "Data gambar dan tipe MIME wajib disertakan." },
          { status: 400 }
        );
      }
      if (!isValidImageType(imageMimeType)) {
        return Response.json(
          { error: "Format gambar tidak didukung. Gunakan JPEG, PNG, WEBP, atau GIF." },
          { status: 400 }
        );
      }
      pipelineInput = {
        inputType: "image",
        base64: imageBase64,
        mimeType: imageMimeType,
        caption: typeof caption === "string" ? caption.trim() : undefined,
      };
      rawCacheKey = `img:${imageBase64.slice(0, 500)}:${imageBase64.length}:${caption || ""}`;
      dbInputContent = caption?.trim() || `[Gambar: ${imageMimeType}]`;
    } else {
      // video
      if (!videoUrl && !videoBase64 && !geminiFileUri) {
        return Response.json(
          { error: "Sertakan URL video atau upload file video." },
          { status: 400 }
        );
      }
      if (videoUrl && !isValidVideoUrl(videoUrl)) {
        return Response.json(
          { error: "URL video tidak valid. Pastikan diawali http:// atau https://." },
          { status: 400 }
        );
      }
      if (videoBase64 && videoMimeType && !isValidVideoType(videoMimeType)) {
        return Response.json(
          { error: "Format video tidak didukung." },
          { status: 400 }
        );
      }
      pipelineInput = {
        inputType: "video",
        url: videoUrl?.trim(),
        geminiFileUri,
        geminiFileMimeType,
        geminiFileName,
        base64: videoBase64,
        mimeType: videoMimeType || "video/mp4",
        caption: typeof caption === "string" ? caption.trim() : undefined,
      };
      rawCacheKey = videoUrl
        ? `vidurl:${videoUrl.trim()}:${caption || ""}`
        : geminiFileUri
        ? `viduri:${geminiFileUri}:${caption || ""}`
        : `vid:${(videoBase64 || "").slice(0, 500)}:${(videoBase64 || "").length}:${caption || ""}`;
      dbInputContent = videoUrl?.trim() || caption?.trim() || "[Video diunggah]";
    }

    // 3. Caching Logic (v2b prefix for binary HOAKS/FAKTA output)
    const contentKey = hashContent(`v2b:${rawCacheKey}`);

    const cached = await getCached<FactCheckResult>(contentKey);
    if (cached) {
      return Response.json(
        {
          ...cached,
          verdict: normalizeVerdict(cached.verdict),
          is_cached: true,
          created_at: new Date().toISOString(),
        },
        { status: 200 }
      );
    }

    // Layer 3 Cache: Supabase fact_checks table (persistent across cold starts, no Redis needed)
    try {
      const cutoffIso = new Date(Date.now() - CACHE_TTL_SECONDS * 1000).toISOString();
      const { data: dbCached } = await supabaseAdmin
        .from("fact_checks")
        .select("*")
        .eq("content_hash", contentKey)
        .gte("created_at", cutoffIso)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (dbCached) {
        const hydrated: FactCheckResult = {
          id: dbCached.id,
          verdict: normalizeVerdict(dbCached.verdict),
          confidence_score: dbCached.confidence_score,
          title: dbCached.title,
          explanation: dbCached.explanation,
          key_claims: dbCached.key_claims || [],
          misleading_elements: dbCached.misleading_elements || [],
          sources: dbCached.sources || [],
          keywords: dbCached.keywords || [],
          context: dbCached.context || "",
          hoax_dna: dbCached.hoax_dna || [],
          detected_language: dbCached.detected_language || "id",
          input_type: dbCached.input_type || inputType,
          pipeline_version: dbCached.pipeline_version || "v2.0",
          evidence_strength: dbCached.evidence_strength || undefined,
          needs_human_review: dbCached.needs_human_review ?? false,
          media_manipulation: dbCached.media_manipulation || undefined,
          claim_results: dbCached.claim_results || [],
          fact_check_matches: dbCached.fact_check_matches || [],
          media_metadata: dbCached.media_metadata || undefined,
          extracted_text: dbCached.extracted_text || undefined,
          is_cached: true,
          created_at: dbCached.created_at,
        };
        await setCache(contentKey, hydrated);
        return Response.json(hydrated, { status: 200 });
      }
    } catch {
      // Non-critical — proceed to Gemini if Supabase cache read fails
    }

    // 4. Run Pipeline (default single-pass, single Gemini model, NO fallback)
    //    with in-flight deduplication so identical concurrent requests share 1 call.
    const controller = new AbortController();
    const timeoutMs = inputType === "video" ? 52_000 : 45_000;
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    let result: FactCheckResult;
    let cacheKeyHint: string | undefined;
    try {
      const pipelineRes = await withInFlightDedup(contentKey, () =>
        runFactCheckPipeline(pipelineInput, controller.signal)
      );
      result = pipelineRes.result;
      cacheKeyHint = pipelineRes.cacheKeyHint;
    } catch (aiError: unknown) {
      if (aiError instanceof Error && aiError.name === "AbortError") {
        return Response.json(
          {
            error:
              inputType === "video"
                ? "Analisis video melebihi batas waktu. Coba gunakan video yang lebih pendek."
                : "Permintaan melebihi batas waktu. Silakan coba lagi.",
          },
          { status: 504 }
        );
      }
      console.error("[/api/check] Pipeline error:", aiError);
      if (aiError instanceof GeminiServiceError) {
        const headers: Record<string, string> = {};
        if (aiError.retryAfterSeconds) {
          headers["Retry-After"] = String(aiError.retryAfterSeconds);
        }
        return Response.json(
          {
            error: aiError.message,
            retry_after: aiError.retryAfterSeconds,
          },
          { status: aiError.status, headers }
        );
      }
      if (aiError instanceof ZodError || aiError instanceof SyntaxError) {
        return Response.json(
          {
            error: "Format respons model AI tidak sesuai. Silakan coba lagi.",
          },
          { status: 502 }
        );
      }
      const errObj = aiError as { status?: number; message?: string };
      const errorMessage =
        errObj instanceof Error
          ? errObj.message
          : "Terjadi kesalahan saat memproses permintaan. Coba lagi dalam beberapa detik.";
      return Response.json(
        { error: errorMessage },
        { status: errObj.status || 500 }
      );
    } finally {
      clearTimeout(timeoutId);
    }

    // Also cache under perceptual hash key for images if available
    const phashKey = cacheKeyHint
      ? hashContent(`v2b:${cacheKeyHint}:${caption || ""}`)
      : null;

    // 5. Save to Supabase (including v2 pipeline columns)
    let dbRecord: { id: string } | null = null;
    try {
      const { data } = await supabaseAdmin
        .from("fact_checks")
        .insert({
          input_type: inputType,
          input_content: dbInputContent,
          content_hash: phashKey || contentKey,
          verdict: result.verdict,
          confidence_score: result.confidence_score,
          title: result.title,
          explanation: result.explanation,
          key_claims: result.key_claims,
          misleading_elements: result.misleading_elements,
          sources: result.sources,
          keywords: result.keywords,
          context: result.context,
          hoax_dna: result.hoax_dna || [],
          detected_language: result.detected_language || "id",
          is_cached: false,
          pipeline_version: result.pipeline_version || "v2.0",
          evidence_strength: result.evidence_strength || null,
          needs_human_review: result.needs_human_review ?? false,
          media_manipulation: result.media_manipulation || null,
          claim_results: result.claim_results || [],
          fact_check_matches: result.fact_check_matches || [],
          media_metadata: result.media_metadata || null,
          extracted_text: result.extracted_text || null,
        })
        .select("id")
        .single();

      dbRecord = data;

      // Update global app_stats
      if (dbRecord) {
        try {
          const { data: stats } = await supabaseAdmin
            .from("app_stats")
            .select("*")
            .eq("id", 1)
            .single();
          if (stats) {
            const updates: Record<string, number> = {
              total_checks: (stats.total_checks || 0) + 1,
            };
            if (result.verdict === "HOAKS")
              updates.total_hoaks = (stats.total_hoaks || 0) + 1;
            else
              updates.total_fakta = (stats.total_fakta || 0) + 1;

            await supabaseAdmin.from("app_stats").update(updates).eq("id", 1);

            try {
              const { redis } = await import("@/lib/redis");
              if (redis) await redis.del("app:stats");
            } catch {
              // ignore
            }
          }
        } catch (statsErr) {
          console.error("Failed to update app_stats:", statsErr);
        }
      }
    } catch (dbError) {
      console.error("Supabase insert error:", dbError);
    }

    // 6. Save to Cache
    await setCache(contentKey, result);
    if (phashKey && phashKey !== contentKey) {
      await setCache(phashKey, result);
    }

    // 7. Return Response
    return Response.json(
      {
        ...result,
        id: dbRecord?.id || `local-check-${Date.now()}`,
        is_cached: false,
        created_at: new Date().toISOString(),
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("Unhandled error in /api/check:", error);
    return Response.json(
      { error: "Terjadi kesalahan pada server. Silakan coba lagi nanti." },
      { status: 500 }
    );
  } finally {
    if (uploadedGeminiFileName) {
      await deleteGeminiFile(uploadedGeminiFileName);
    }
  }
}
