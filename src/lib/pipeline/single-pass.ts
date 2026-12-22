import type { Part } from "@google/genai";
import { z } from "zod";
import { callGemini, getCurrentDateID } from "./client";
import { classifyFactCheckRating, searchFactCheckAPI } from "./factcheck-api";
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
Lakukan seluruh analisis secara menyeluruh dalam SATU tahap yang akurat dan objektif:
1. Ekstrak teks penting (OCR jika gambar, transkrip ringkas jika video) ke "extracted_text".
2. Identifikasi klaim faktual utama (maks 5) ke "key_claims" dan beri verdict individual di "claim_results".
3. Jika input adalah gambar/video, nilai indikasi keaslian media di "media_manipulation" (NONE | AI_GENERATED | EDITED | OUT_OF_CONTEXT | OLD_RECYCLED | UNCERTAIN). Gunakan bahasa hati-hati ("indikasi", "kemungkinan").
4. Tentukan verdict akhir:
   - HOAKS: Terbukti salah, dimanipulasi, dibantah lembaga cek fakta/pengetahuan terverifikasi, atau jelas menyesatkan.
   - FAKTA: Benar berdasarkan konsensus faktual/sumber tepercaya.
   - KONTEKS_HILANG: Inti faktanya benar/asli, namun dipotong, tanggal/lokasi tidak sesuai, atau framing menyesatkan.
   - TIDAK_DAPAT_DIVERIFIKASI: Bukti tidak cukup atau peristiwa terlalu baru untuk dipastikan tanpa pencarian langsung. JANGAN menebak HOAKS jika ragu.
5. Isi "hoax_dna" hanya untuk pola yang benar-benar terbukti:
   URGENCY | AUTHORITY_FAKE | EMOTIONAL_MANIPULATION | OUTDATED_RECYCLED | MISATTRIBUTION | CLICKBAIT | CONSPIRACY | FABRICATED_DATA | DEEPFAKE | OUT_OF_CONTEXT
6. JANGAN mengarang URL sumber.

WAJIB respons HANYA JSON valid:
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
Analisis konten berikut dan kembalikan hasil verifikasi dalam JSON valid.`;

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

  const response = await callGemini({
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

  const parsed = safeParseJson(response.text, SinglePassSchema);

  // Build verified sources from Fact Check API matches (never hallucinated URLs)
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
  if (!hasFactCheckFalse && !hasFactCheckTrue && sources.length === 0) {
    // Slightly cap confidence when no external fact-check link matched
    confidence = Math.min(confidence, finalVerdict === "TIDAK_DAPAT_DIVERIFIKASI" ? 55 : 85);
  }

  const evidenceStrength =
    sources.length >= 2 || hasFactCheckFalse || hasFactCheckTrue
      ? "kuat"
      : sources.length === 1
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
    sources,
    keywords: parsed.keywords,
    context,
    hoax_dna: parsed.hoax_dna,
    detected_language: parsed.detected_language || "id",
    input_type: inputType,
    pipeline_version: `${pipelineVersion}-sp`,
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
