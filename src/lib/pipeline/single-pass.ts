import type { Part } from "@google/genai";
import { z } from "zod";
import { callGemini, getCurrentDateID, type CallGeminiResult } from "./client";
import { classifyFactCheckRating, searchFactCheckAPI } from "./factcheck-api";
import { scoreDomainCredibility } from "./verify";
import {
  AuthenticitySchema,
  ClaimResultSchema,
  HoaxDNAPatternSchema,
  safeParseJson,
  VerdictSchema,
} from "./schemas";
import type { FactCheckResult, InputType, MediaMetadata, Source, VerdictType } from "@/types";

const SinglePassSchema = z.object({
  verdict: VerdictSchema,
  confidence_score: z.number().min(0).max(100),
  title: z.string(),
  explanation: z.string(),
  extracted_text: z.string().default(""),
  key_claims: z.array(z.string()).default([]),
  misleading_elements: z.array(z.string()).default([]),
  claim_results: z.array(ClaimResultSchema).default([]),
  keywords: z.array(z.string()).default([]),
  context: z.string().default(""),
  detected_language: z.string().default("id"),
  hoax_dna: z
    .array(
      z.object({
        pattern: HoaxDNAPatternSchema,
        confidence: z.number().min(0).max(100),
        description: z.string(),
      })
    )
    .default([]),
  media_manipulation: AuthenticitySchema.nullish(),
});

const SINGLE_PASS_SYSTEM = `Kamu adalah AntiHoax AI — sistem verifikasi fakta senior untuk Indonesia.
Lakukan seluruh analisis secara menyeluruh dalam SATU tahap yang akurat, objektif, dan berbasis bukti nyata:
1. WAJIB gunakan Google Search untuk memverifikasi klaim, angka statistik, tanggal, kutipan, dan peristiwa terbaru secara langsung. Prioritaskan sumber resmi/tepercaya Indonesia dan internasional: situs .go.id, TurnBackHoax/Mafindo, Cek Fakta Kompas/Tempo/Liputan6, ANTARA, BBC Indonesia, CNN Indonesia, Detik, Reuters, WHO.
2. Ekstrak teks penting (OCR jika gambar, transkrip ringkas jika video) ke "extracted_text".
3. Identifikasi klaim faktual utama (maks 5) ke "key_claims" dan beri verdict individual di "claim_results".
4. Jika input adalah gambar/video, nilai indikasi keaslian media di "media_manipulation" (NONE | AI_GENERATED | EDITED | OUT_OF_CONTEXT | OLD_RECYCLED | UNCERTAIN). Gunakan bahasa hati-hati ("indikasi", "kemungkinan").
5. Tentukan verdict akhir berdasarkan hasil pencarian Google Search dan kecocokan lembaga cek fakta:
   - HOAKS: Terbukti salah, dimanipulasi, dibantah sumber tepercaya/cek fakta, atau jelas menyesatkan.
   - FAKTA: Terbukti benar berdasarkan sumber tepercaya atau konsensus faktual terverifikasi.
   - KONTEKS_HILANG: Inti faktanya benar/asli, namun dipotong, tanggal/lokasi tidak sesuai, atau framing menyesatkan.
   - TIDAK_DAPAT_DIVERIFIKASI: Bukti dari pencarian tetap tidak cukup atau bertentangan tanpa kejelasan. JANGAN menebak HOAKS jika ragu.
6. Isi "hoax_dna" hanya untuk pola yang benar-benar terbukti:
   URGENCY | AUTHORITY_FAKE | EMOTIONAL_MANIPULATION | OUTDATED_RECYCLED | MISATTRIBUTION | CLICKBAIT | CONSPIRACY | FABRICATED_DATA | DEEPFAKE | OUT_OF_CONTEXT
7. JANGAN mengarang URL sumber.

WAJIB respons HANYA JSON valid (tanpa teks pembuka/penutup di luar JSON):
{
  "verdict": "HOAKS|FAKTA|KONTEKS_HILANG|TIDAK_DAPAT_DIVERIFIKASI",
  "confidence_score": [0-100],
  "title": "Ringkasan klaim 10-15 kata",
  "explanation": "Penjelasan padat 3-4 kalimat dalam Bahasa Indonesia berbasis bukti",
  "extracted_text": "teks OCR/transkrip jika ada, atau string kosong",
  "key_claims": ["klaim 1", "klaim 2"],
  "misleading_elements": ["elemen menyesatkan jika ada"],
  "claim_results": [
    {
      "claim": "klaim",
      "verdict": "HOAKS|FAKTA|KONTEKS_HILANG|TIDAK_DAPAT_DIVERIFIKASI",
      "confidence": [0-100],
      "explanation": "penjelasan singkat 1 kalimat",
      "sources_count": [integer]
    }
  ],
  "keywords": ["kw1", "kw2"],
  "context": "konteks tambahan penting",
  "detected_language": "id|jv|su|ms|en|tl|btk",
  "hoax_dna": [
    { "pattern": "URGENCY", "confidence": [0-100], "description": "alasan singkat" }
  ],
  "media_manipulation": {
    "manipulation": "NONE|AI_GENERATED|EDITED|OUT_OF_CONTEXT|OLD_RECYCLED|UNCERTAIN",
    "confidence": [0-100],
    "indicators": ["indikator visual jika ada"],
    "summary": "Ringkasan singkat"
  }
}`;

// Cooldown tracker if Google Search Grounding hits 429 quota
let singlePassGroundingCooldownUntil = 0;

export async function runSinglePassPipeline(params: {
  inputType: InputType;
  textContent: string;
  mediaParts: Part[];
  extraContext: string;
  mediaMetadata?: MediaMetadata;
  pipelineVersion: string;
  signal?: AbortSignal;
}): Promise<FactCheckResult> {
  const { inputType, textContent, mediaParts, extraContext, mediaMetadata, pipelineVersion, signal } =
    params;

  // Query Google Fact Check Tools API first (does not consume Gemini quota)
  const factCheckMatches = textContent
    ? await searchFactCheckAPI([textContent.slice(0, 140)], signal)
    : [];

  const factCheckContext = factCheckMatches.length
    ? `\n\nKecocokan dari Google Fact Check Tools API:\n${factCheckMatches
        .map((m) => `- [${m.publisher}] "${m.title}" → Rating: ${m.rating}`)
        .join("\n")}`
    : "";

  const currentDate = getCurrentDateID();
  let promptText = `Hari ini adalah ${currentDate}.
Tipe input: ${inputType}.
Gunakan Google Search untuk memverifikasi klaim pada konten berikut, lalu kembalikan hasil verifikasi HANYA dalam format JSON valid.`;

  if (extraContext) {
    promptText += `\n\nKonteks tambahan:\n${extraContext}`;
  }
  if (textContent) {
    promptText += `\n\nTeks/Caption:\n${textContent}`;
  }
  if (factCheckContext) {
    promptText += factCheckContext;
  }
  if (inputType === "text") {
    promptText += `\n\nCatatan: Untuk input teks, isi "media_manipulation" sebagai null atau hilangkan.`;
  }

  const parts: Part[] = [{ text: promptText }, ...mediaParts];
  const enableGrounding =
    process.env.GEMINI_SINGLE_PASS_GROUNDING !== "false" &&
    Date.now() >= singlePassGroundingCooldownUntil;

  let response: CallGeminiResult;
  let usedGrounding = false;

  if (enableGrounding) {
    try {
      // Omit responseMimeType when googleSearch tool is active so it works across all Gemini models
      response = await callGemini({
        stageName: "single-pass-grounded",
        contents: [{ role: "user", parts }],
        config: {
          systemInstruction: SINGLE_PASS_SYSTEM,
          tools: [{ googleSearch: {} }],
          temperature: 0.1,
          maxOutputTokens: 3072,
        },
        perAttemptTimeoutMs: inputType === "video" ? 42_000 : 32_000,
        maxRetries: 1,
        signal,
      });
      usedGrounding = true;
    } catch (err) {
      if (signal?.aborted) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      const isQuota =
        msg.includes("429") ||
        msg.includes("RESOURCE_EXHAUSTED") ||
        msg.toLowerCase().includes("kuota") ||
        msg.toLowerCase().includes("quota");
      if (isQuota) {
        singlePassGroundingCooldownUntil = Date.now() + 60_000;
      }
      console.warn(
        `[AntiHoax:single-pass] Google Search Grounding gagal, fallback ke mode tanpa grounding:`,
        msg
      );
      response = await callGemini({
        stageName: "single-pass",
        contents: [{ role: "user", parts }],
        config: {
          systemInstruction: SINGLE_PASS_SYSTEM,
          temperature: 0.1,
          maxOutputTokens: 2048,
          responseMimeType: "application/json",
        },
        perAttemptTimeoutMs: inputType === "video" ? 38_000 : 28_000,
        maxRetries: 1,
        signal,
      });
    }
  } else {
    response = await callGemini({
      stageName: "single-pass",
      contents: [{ role: "user", parts }],
      config: {
        systemInstruction: SINGLE_PASS_SYSTEM,
        temperature: 0.1,
        maxOutputTokens: 2048,
        responseMimeType: "application/json",
      },
      perAttemptTimeoutMs: inputType === "video" ? 38_000 : 28_000,
      maxRetries: 2,
      signal,
    });
  }

  let parsed: z.infer<typeof SinglePassSchema>;
  try {
    parsed = safeParseJson(response.text, SinglePassSchema);
  } catch (parseErr) {
    if (!usedGrounding) throw parseErr;
    // If grounded response returned non-JSON prose, retry once in strict JSON mode
    console.warn("[AntiHoax:single-pass] Respons grounded bukan JSON valid, mengulang dalam mode JSON ketat.");
    const retryRes = await callGemini({
      stageName: "single-pass-json-fallback",
      contents: [{ role: "user", parts }],
      config: {
        systemInstruction: SINGLE_PASS_SYSTEM,
        temperature: 0.1,
        maxOutputTokens: 2048,
        responseMimeType: "application/json",
      },
      perAttemptTimeoutMs: inputType === "video" ? 38_000 : 28_000,
      maxRetries: 1,
      signal,
    });
    response = retryRes;
    usedGrounding = false;
    parsed = safeParseJson(retryRes.text, SinglePassSchema);
  }

  // Build verified sources from Fact Check API matches + real Google Search Grounding chunks (never hallucinated URLs)
  const sources: Source[] = [];
  const seenUrls = new Set<string>();
  for (const match of factCheckMatches) {
    if (!match.url || seenUrls.has(match.url)) continue;
    seenUrls.add(match.url);
    sources.push({
      title: `[Cek Fakta] ${match.title}`,
      url: match.url,
      snippet: `Rating ${match.publisher}: ${match.rating}`,
      credibility: "tinggi",
    });
  }

  for (const chunk of response.groundingChunks) {
    const uri = chunk.uri;
    if (!uri || seenUrls.has(uri)) continue;
    seenUrls.add(uri);
    sources.push({
      title: chunk.title || uri,
      url: uri,
      snippet: "Sumber terverifikasi dari Google Search Grounding.",
      credibility: scoreDomainCredibility(uri),
    });
  }

  sources.sort(
    (a, b) =>
      (a.credibility === "tinggi" ? -1 : 1) - (b.credibility === "tinggi" ? -1 : 1)
  );
  const finalSources = sources.slice(0, 8);
  const trustedSourceCount = finalSources.filter((s) => s.credibility === "tinggi").length;

  // Hard safety rules matching multi-stage adjudicate logic
  let finalVerdict: VerdictType = parsed.verdict;
  let hardRuleNote: string | undefined;

  const fcPolarities = factCheckMatches.map((m) => classifyFactCheckRating(m.rating));
  const hasFactCheckFalse = fcPolarities.includes("false");
  const hasFactCheckTrue = fcPolarities.includes("true");
  const hasFactCheckMisleading = fcPolarities.includes("misleading");

  if (hasFactCheckFalse && finalVerdict === "FAKTA") {
    finalVerdict = "HOAKS";
    hardRuleNote = "Lembaga cek fakta terverifikasi menandai klaim ini sebagai salah/hoaks.";
  } else if (hasFactCheckMisleading && finalVerdict === "FAKTA") {
    finalVerdict = "KONTEKS_HILANG";
    hardRuleNote = "Lembaga cek fakta menilai klaim ini menyesatkan atau kurang konteks.";
  }

  let confidence = Math.round(parsed.confidence_score);
  if (!hasFactCheckFalse && !hasFactCheckTrue && finalSources.length === 0) {
    // Cap confidence when neither Fact Check API nor Google Search Grounding returned sources
    confidence = Math.min(confidence, finalVerdict === "TIDAK_DAPAT_DIVERIFIKASI" ? 55 : 85);
  } else if (finalVerdict === "TIDAK_DAPAT_DIVERIFIKASI") {
    confidence = Math.min(confidence, 58);
  }

  const evidenceStrength =
    trustedSourceCount >= 2 || hasFactCheckFalse || hasFactCheckTrue
      ? "kuat"
      : trustedSourceCount === 1 || finalSources.length >= 2
      ? "sedang"
      : "lemah";

  const needsHumanReview =
    finalVerdict === "TIDAK_DAPAT_DIVERIFIKASI" || confidence < 60;

  const context = hardRuleNote
    ? parsed.context
      ? `${parsed.context} | Catatan sistem: ${hardRuleNote}`
      : `Catatan sistem: ${hardRuleNote}`
    : parsed.context;

  return {
    verdict: finalVerdict,
    confidence_score: confidence,
    title: parsed.title,
    explanation: parsed.explanation,
    key_claims: parsed.key_claims,
    misleading_elements: parsed.misleading_elements,
    sources: finalSources,
    keywords: parsed.keywords,
    context,
    hoax_dna: parsed.hoax_dna,
    detected_language: parsed.detected_language || "id",
    input_type: inputType,
    pipeline_version: usedGrounding ? `${pipelineVersion}-spg` : `${pipelineVersion}-sp`,
    media_manipulation:
      inputType === "image" || inputType === "video"
        ? parsed.media_manipulation ?? undefined
        : undefined,
    claim_results: parsed.claim_results,
    evidence_strength: evidenceStrength,
    needs_human_review: needsHumanReview,
    fact_check_matches: factCheckMatches,
    media_metadata: mediaMetadata,
    extracted_text: parsed.extracted_text?.trim() || undefined,
  };
}
