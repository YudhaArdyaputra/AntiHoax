import type { Part } from "@google/genai";
import type { FactCheckResult, InputType, MediaMetadata } from "@/types";
import { runExtraction } from "./extract";
import { runVerification } from "./verify";
import { runAuthenticityCheck } from "./authenticity";
import { runAdjudication } from "./adjudicate";
import { calibrateConfidence } from "./calibrate";
import { runSinglePassPipeline } from "./single-pass";
import {
  preprocessImage,
  resolveVideoUrl,
} from "./preprocess";
import {
  uploadVideoToGeminiFiles,
  deleteGeminiFile,
} from "./files";

export type PipelineInput =
  | { inputType: "text"; content: string }
  | { inputType: "image"; base64: string; mimeType: string; caption?: string }
  | {
      inputType: "video";
      url?: string;
      geminiFileUri?: string;
      geminiFileMimeType?: string;
      geminiFileName?: string;
      base64?: string;
      mimeType?: string;
      caption?: string;
    };

export const PIPELINE_VERSION = "v2.0";

/**
 * Multi-stage AntiHoax verification pipeline:
 * Preprocess -> Stage 1 (Extract) -> Stage 2 (Verify + Grounding + FactCheck API)
 *            + Stage 3 (Media Authenticity) -> Stage 4 (Adjudicate + Hard Rules) -> Calibrate
 */
export async function runFactCheckPipeline(
  input: PipelineInput,
  signal?: AbortSignal
): Promise<{ result: FactCheckResult; cacheKeyHint?: string }> {
  const inputType: InputType = input.inputType;
  let mediaParts: Part[] = [];
  let mediaMetadata: MediaMetadata | undefined;
  let extraContext = "";
  let textContent = "";
  let cacheKeyHint: string | undefined;
  let tempGeminiFileName: string | undefined;

  try {
    // ── Preprocess ──────────────────────────────────────────────────────────
    if (input.inputType === "text") {
      textContent = input.content;
    } else if (input.inputType === "image") {
      const processed = await preprocessImage(input.base64, input.mimeType);
      cacheKeyHint = `img:${processed.phash}`;
      mediaMetadata = processed.metadata;
      if (input.caption) {
        textContent = input.caption;
      }
      if (processed.metadata.exifSummary) {
        extraContext = `Metadata gambar: ${processed.metadata.exifSummary}`;
      }
      mediaParts = [
        {
          inlineData: {
            data: processed.base64,
            mimeType: processed.mimeType,
          },
        },
      ];
    } else if (input.inputType === "video") {
      if (input.caption) textContent = input.caption;

      if (input.geminiFileUri) {
        mediaParts = [
          {
            fileData: {
              fileUri: input.geminiFileUri,
              mimeType: input.geminiFileMimeType || "video/mp4",
            },
          },
        ];
        cacheKeyHint = `viduri:${input.geminiFileUri}`;
        mediaMetadata = { format: input.geminiFileMimeType || "video/mp4" };
      } else if (input.url) {
        cacheKeyHint = `vidurl:${input.url.trim()}`;
        const linkInfo = await resolveVideoUrl(input.url, signal);
        mediaMetadata = {
          platform: linkInfo.platform,
          originalUrl: linkInfo.originalUrl,
        };

        if (linkInfo.canWatchDirectly) {
          // YouTube URL — Gemini supports watching YouTube directly via fileData
          mediaParts = [
            {
              fileData: {
                fileUri: linkInfo.originalUrl,
                mimeType: "video/mp4",
              },
            },
          ];
          extraContext = `Sumber: Video YouTube (${linkInfo.originalUrl}). Tonton visual, dengarkan audio, dan baca teks di video.`;
        } else if (linkInfo.resolvedVideoUrl) {
          // If optional downloader API resolved a direct video URL, pass it
          mediaParts = [
            {
              fileData: {
                fileUri: linkInfo.resolvedVideoUrl,
                mimeType: "video/mp4",
              },
            },
          ];
          extraContext = `Sumber: Video ${linkInfo.platform} (${linkInfo.originalUrl}). ${linkInfo.title || ""} ${linkInfo.description || ""}`.trim();
        } else {
          // Non-YouTube fallback: use oEmbed / OG metadata + thumbnail image if available
          const metaLines = [
            `Platform video: ${linkInfo.platform}`,
            `URL asli: ${linkInfo.originalUrl}`,
            linkInfo.title ? `Judul: ${linkInfo.title}` : "",
            linkInfo.author ? `Pembuat/Akun: ${linkInfo.author}` : "",
            linkInfo.description ? `Deskripsi/Caption: ${linkInfo.description}` : "",
            "Catatan: File video langsung tidak dapat diakses dari platform ini tanpa upload langsung, jadi analisis didasarkan pada metadata/thumbnail yang berhasil diambil.",
          ].filter(Boolean);
          extraContext = metaLines.join("\n");

          if (linkInfo.thumbnailBase64 && linkInfo.thumbnailMimeType) {
            mediaParts = [
              {
                inlineData: {
                  data: linkInfo.thumbnailBase64,
                  mimeType: linkInfo.thumbnailMimeType,
                },
              },
            ];
          }
        }
      } else if (input.base64) {
        const buffer = Buffer.from(input.base64, "base64");
        const mimeType = input.mimeType || "video/mp4";
        // For larger videos (> 3.5 MB raw), upload to Gemini Files API
        if (buffer.length > 3.5 * 1024 * 1024) {
          const uploaded = await uploadVideoToGeminiFiles(buffer, mimeType);
          tempGeminiFileName = uploaded.name;
          mediaParts = [
            {
              fileData: {
                fileUri: uploaded.uri,
                mimeType: uploaded.mimeType,
              },
            },
          ];
        } else {
          mediaParts = [
            {
              inlineData: {
                data: input.base64,
                mimeType,
              },
            },
          ];
        }
        mediaMetadata = { format: mimeType };
      }
    }

    // ── Single-pass mode (default for Vercel free tier & Gemini quota protection) ─
    // Cuts Gemini calls per check from 3–4 down to 1 while keeping the same model.
    const useSinglePass = process.env.GEMINI_SINGLE_PASS !== "false";
    if (useSinglePass) {
      const singlePassResult = await runSinglePassPipeline({
        inputType,
        textContent,
        mediaParts,
        extraContext,
        mediaMetadata,
        pipelineVersion: PIPELINE_VERSION,
        signal,
      });
      return { result: singlePassResult, cacheKeyHint };
    }

    // ── Stage 1: Extraction ─────────────────────────────────────────────────
    const extraction = await runExtraction({
      inputType,
      textContent,
      mediaParts,
      extraContext,
      signal,
    });

    // ── Stage 2 (Verification) & Stage 3 (Authenticity) in parallel ─────────
    const [verification, authenticity] = await Promise.all([
      runVerification({ extraction, signal }),
      inputType === "image" || inputType === "video"
        ? runAuthenticityCheck({
            mediaParts,
            mediaType: inputType,
            metadata: mediaMetadata,
            captionContext: `${textContent}\n${extraction.summary}`.trim(),
            signal,
          })
        : Promise.resolve(undefined),
    ]);

    // ── Stage 4: Adjudication (with hard rules & self-consistency) ──────────
    const adjudication = await runAdjudication({
      inputType,
      extraction,
      verification,
      authenticity,
      signal,
    });

    // ── Calibration ─────────────────────────────────────────────────────────
    const calibrated = calibrateConfidence({
      adjudication,
      verification,
      authenticity,
    });

    const combinedExtracted = [extraction.ocr_text, extraction.audio_transcript]
      .filter(Boolean)
      .join("\n\n")
      .trim();

    const result: FactCheckResult = {
      verdict: adjudication.output.verdict,
      confidence_score: calibrated.confidence,
      title: adjudication.output.title,
      explanation: adjudication.output.explanation,
      key_claims:
        adjudication.output.key_claims.length > 0
          ? adjudication.output.key_claims
          : extraction.factual_claims,
      misleading_elements: adjudication.output.misleading_elements,
      sources: verification.sources,
      keywords: adjudication.output.keywords,
      context: adjudication.output.context,
      hoax_dna: adjudication.output.hoax_dna,
      detected_language: adjudication.output.detected_language || extraction.detected_language || "id",
      // v2 fields
      input_type: inputType,
      pipeline_version: PIPELINE_VERSION,
      media_manipulation: authenticity,
      claim_results: adjudication.output.claim_results,
      evidence_strength: calibrated.evidenceStrength,
      needs_human_review: calibrated.needsHumanReview,
      fact_check_matches: verification.factCheckMatches,
      media_metadata: mediaMetadata,
      extracted_text: combinedExtracted || undefined,
    };

    return { result, cacheKeyHint };
  } finally {
    if (tempGeminiFileName) {
      await deleteGeminiFile(tempGeminiFileName);
    }
  }
}
