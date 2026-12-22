import { callGeminiWithFallback, getCurrentDateID } from "./client";
import { classifyFactCheckRating } from "./factcheck-api";
import {
  AdjudicationSchema,
  safeParseJson,
  type AdjudicationOutput,
  type AuthenticityOutput,
  type ExtractionOutput,
} from "./schemas";
import type { VerificationResult } from "./verify";
import type { VerdictType } from "@/types";

const ADJUDICATE_SYSTEM = `Kamu adalah Hakim Verifikasi Fakta (Adjudicator) senior AntiHoax AI untuk Indonesia.
Kamu TIDAK membaca media mentah — kamu hanya menilai berdasarkan bukti terstruktur yang diberikan:
1. Hasil ekstraksi klaim/teks/transkrip
2. Temuan verifikasi Google Search Grounding + lembaga cek fakta
3. Indikasi keaslian media (jika ada)

ATURAN VERDICT:
- HOAKS: Terbukti salah, dimanipulasi, dibantah sumber tepercaya/cek fakta, atau jelas menyesatkan.
- FAKTA: Terbukti benar berdasarkan minimal 2 sumber tepercaya yang relevan.
- KONTEKS_HILANG: Inti faktanya benar/asli, tetapi dipotong, tanggal/lokasi tidak sesuai, atau framing menyesatkan.
- TIDAK_DAPAT_DIVERIFIKASI: Bukti dari sumber pencarian tidak cukup atau bertentangan tanpa kejelasan. JANGAN menebak HOAKS bila bukti tidak cukup.

Untuk "claim_results", beri verdict individual untuk setiap klaim utama (maks 5) sehingga satu video/gambar bisa terlihat jika "sebagian benar".

HOAX DNA (hanya isi pola yang benar-benar didukung bukti):
URGENCY | AUTHORITY_FAKE | EMOTIONAL_MANIPULATION | OUTDATED_RECYCLED | MISATTRIBUTION | CLICKBAIT | CONSPIRACY | FABRICATED_DATA | DEEPFAKE | OUT_OF_CONTEXT

WAJIB respons HANYA JSON valid sesuai schema:
{
  "verdict": "HOAKS|FAKTA|KONTEKS_HILANG|TIDAK_DAPAT_DIVERIFIKASI",
  "confidence_score": [0-100],
  "title": "Ringkasan klaim 10-15 kata",
  "explanation": "Penjelasan padat 3-4 kalimat dalam Bahasa Indonesia berbasis bukti",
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
  ]
}`;

export interface AdjudicationResult {
  output: AdjudicationOutput;
  runsAgreed: boolean;
  runsCount: number;
  agreementRatio: number;
  hardRuleTriggered?: string;
}

function buildAdjudicationPrompt(params: {
  inputType: "text" | "image" | "video";
  extraction: ExtractionOutput;
  verification: VerificationResult;
  authenticity?: AuthenticityOutput;
}): string {
  const { inputType, extraction, verification, authenticity } = params;
  const currentDate = getCurrentDateID();

  const factCheckText = verification.factCheckMatches.length
    ? verification.factCheckMatches
        .map((m) => `- [${m.publisher}] "${m.title}" → Rating: ${m.rating}`)
        .join("\n")
    : "Tidak ada kecocokan langsung di Google Fact Check Tools API.";

  const sourcesText = verification.sources.length
    ? verification.sources
        .map((s) => `- [${s.credibility.toUpperCase()}] ${s.title} (${s.url})`)
        .join("\n")
    : "Tidak ada sumber eksternal terverifikasi.";

  const authText = authenticity
    ? `Status: ${authenticity.manipulation} (confidence: ${authenticity.confidence}%)
Indikator: ${authenticity.indicators.join("; ") || "-"}
Ringkasan: ${authenticity.summary}`
    : "Tidak berlaku (input teks).";

  return `Hari ini: ${currentDate}
Tipe input: ${inputType}

=== TAHAP 1: EKSTRAKSI ===
Bahasa: ${extraction.detected_language}
Ringkasan: ${extraction.summary}
OCR Teks: ${extraction.ocr_text || "-"}
Transkrip Audio: ${extraction.audio_transcript || "-"}
Klaim Faktual: ${extraction.factual_claims.join(" | ") || "-"}
Klaim Implisit: ${extraction.implicit_claims.join(" | ") || "-"}
Entitas: Tokoh=${extraction.entities.people.join(", ") || "-"}, Lokasi=${extraction.entities.locations.join(", ") || "-"}, Tanggal=${extraction.entities.dates.join(", ") || "-"}, Lembaga=${extraction.entities.organizations.join(", ") || "-"}

=== TAHAP 2: VERIFIKASI (GROUNDING & FACT CHECK API) ===
Jumlah sumber kredibilitas tinggi: ${verification.trustedSourceCount}
Ringkasan Temuan Search:
${verification.findingsSummary}

Kecocokan Fact Check Tools API:
${factCheckText}

Daftar Sumber Terverifikasi:
${sourcesText}

=== TAHAP 3: KEASLIAN MEDIA ===
${authText}

Tentukan verdict akhir, breakdown per klaim, dan Hoax DNA.`;
}

function majorityVerdict(verdicts: VerdictType[]): { winner: VerdictType; ratio: number } {
  const counts = new Map<VerdictType, number>();
  for (const v of verdicts) {
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  let winner = verdicts[0];
  let maxCount = 0;
  for (const [v, count] of counts.entries()) {
    if (count > maxCount) {
      maxCount = count;
      winner = v;
    }
  }
  return { winner, ratio: maxCount / verdicts.length };
}

/**
 * Stage 4: Adjudication with self-consistency (2 runs + tie-breaker if disagreed)
 * and HARD CODE RULES that cannot be overridden by prompt drift.
 */
export async function runAdjudication(params: {
  inputType: "text" | "image" | "video";
  extraction: ExtractionOutput;
  verification: VerificationResult;
  authenticity?: AuthenticityOutput;
  signal?: AbortSignal;
}): Promise<AdjudicationResult> {
  const prompt = buildAdjudicationPrompt(params);

  const runOnce = async (temperature: number) => {
    const res = await callGeminiWithFallback({
      stageName: "adjudicate",
      contents: prompt,
      config: {
        systemInstruction: ADJUDICATE_SYSTEM,
        temperature,
        maxOutputTokens: 3072,
        responseMimeType: "application/json",
      },
      signal: params.signal,
    });
    return safeParseJson(res.text, AdjudicationSchema);
  };

  // Self-consistency: default to 1 pass for reliability under API rate limits.
  // Set SELF_CONSISTENCY_RUNS=2 in env to enable multi-pass majority voting + tie-breaker.
  const desiredRuns = Math.max(1, Math.min(3, Number(process.env.SELF_CONSISTENCY_RUNS || "1")));
  const runs: AdjudicationOutput[] = [];
  let lastRunError: unknown = null;

  if (desiredRuns >= 2) {
    const settled = await Promise.allSettled([runOnce(0.1), runOnce(0.2)]);
    for (const s of settled) {
      if (s.status === "fulfilled") runs.push(s.value);
      else lastRunError = s.reason;
    }

    // Tie-breaker pass if first 2 disagree
    if (runs.length === 2 && runs[0].verdict !== runs[1].verdict) {
      try {
        const third = await runOnce(0.05);
        runs.push(third);
      } catch {
        // proceed with the 2 runs we have
      }
    }
  } else {
    try {
      const single = await runOnce(0.1);
      runs.push(single);
    } catch (err) {
      lastRunError = err;
    }
  }

  if (runs.length === 0) {
    const detail = lastRunError instanceof Error ? lastRunError.message : String(lastRunError || "");
    throw new Error(
      detail || "Tahap adjudikasi gagal menghasilkan keputusan valid."
    );
  }

  const verdicts = runs.map((r) => r.verdict);
  const { winner, ratio } = majorityVerdict(verdicts);
  const selected = runs.find((r) => r.verdict === winner) ?? runs[0];
  const runsAgreed = ratio === 1;

  // ── HARD RULES IN CODE ────────────────────────────────────────────────────
  let finalVerdict: VerdictType = selected.verdict;
  let hardRuleTriggered: string | undefined;
  let fallbackNote: string | undefined;

  const fcPolarities = params.verification.factCheckMatches.map((m) =>
    classifyFactCheckRating(m.rating)
  );
  const hasFactCheckFalse = fcPolarities.includes("false");
  const hasFactCheckTrue = fcPolarities.includes("true");
  const hasFactCheckMisleading = fcPolarities.includes("misleading");

  // Rule 1: If Fact Check API explicitly rates the claim FALSE, verdict CANNOT be FAKTA
  if (hasFactCheckFalse && finalVerdict === "FAKTA") {
    finalVerdict = "HOAKS";
    hardRuleTriggered = "Lembaga cek fakta terverifikasi menandai klaim ini sebagai salah/hoaks.";
  }

  // Rule 2: If Fact Check API flags MISLEADING and verdict is FAKTA, downgrade to KONTEKS_HILANG
  if (hasFactCheckMisleading && finalVerdict === "FAKTA") {
    finalVerdict = "KONTEKS_HILANG";
    hardRuleTriggered = "Lembaga cek fakta menilai klaim ini menyesatkan atau kurang konteks.";
  }

  // Rule 3: FAKTA requires at least 2 trusted grounded sources OR a verified Fact Check TRUE match
  if (
    finalVerdict === "FAKTA" &&
    params.verification.trustedSourceCount < 2 &&
    !hasFactCheckTrue
  ) {
    finalVerdict = "TIDAK_DAPAT_DIVERIFIKASI";
    hardRuleTriggered =
      "Verdict FAKTA diturunkan karena sumber tepercaya terverifikasi kurang dari 2.";
  }

  // Rule 4: Without ANY external sources and no clear AI/edited authenticity finding,
  // avoid asserting HOAKS when search actually ran with no results OR model confidence is low.
  // If live search was unavailable (429/quota), keep high-confidence (>=80) HOAKS verdicts
  // for well-known false claims instead of falsely downgrading everything to unverified.
  const strongMediaManipulation =
    params.authenticity &&
    (params.authenticity.manipulation === "AI_GENERATED" ||
      params.authenticity.manipulation === "EDITED") &&
    params.authenticity.confidence >= 75;

  const highConfidenceModelHoaks =
    selected.confidence_score >= 80 ||
    selected.claim_results.some((c) => c.verdict === "HOAKS" && c.confidence >= 85);

  if (
    finalVerdict === "HOAKS" &&
    params.verification.sources.length === 0 &&
    !hasFactCheckFalse &&
    !strongMediaManipulation
  ) {
    if (params.verification.searchAvailable || !highConfidenceModelHoaks) {
      finalVerdict = "TIDAK_DAPAT_DIVERIFIKASI";
      hardRuleTriggered =
        "Bukti eksternal tidak mencukupi untuk menyimpulkan HOAKS secara pasti.";
    } else {
      fallbackNote =
        "Verifikasi dilakukan berbasis pengetahuan internal model karena pencarian real-time sedang terkena batas kuota.";
    }
  }

  // Rule 5: If runs strongly disagree (50/50 split with 2 runs), escalate to TIDAK_DAPAT_DIVERIFIKASI
  if (runs.length === 2 && ratio === 0.5 && !hasFactCheckFalse && !hasFactCheckTrue) {
    finalVerdict = "TIDAK_DAPAT_DIVERIFIKASI";
    hardRuleTriggered = "Model adjudikasi tidak mencapai kesepakatan antar-pengujian.";
  }

  const output: AdjudicationOutput = {
    ...selected,
    verdict: finalVerdict,
    detected_language: params.extraction.detected_language || selected.detected_language || "id",
  };

  const noteToAppend = hardRuleTriggered || fallbackNote;
  if (noteToAppend) {
    output.context = output.context
      ? `${output.context} | Catatan sistem: ${noteToAppend}`
      : `Catatan sistem: ${noteToAppend}`;
  }

  return {
    output,
    runsAgreed,
    runsCount: runs.length,
    agreementRatio: ratio,
    hardRuleTriggered,
  };
}
