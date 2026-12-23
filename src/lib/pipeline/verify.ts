import { callGeminiWithFallback, getCurrentDateID } from "./client";
import { searchFactCheckAPI } from "./factcheck-api";
import type { ExtractionOutput } from "./schemas";
import type { FactCheckMatch, Source } from "@/types";

const TRUSTED_HIGH_DOMAINS = [
  ".go.id",
  "turnbackhoax.id",
  "cekfakta.com",
  "kompas.com",
  "tempo.co",
  "antaranews.com",
  "bbc.com",
  "cnnindonesia.com",
  "detik.com",
  "liputan6.com",
  "reuters.com",
  "apnews.com",
  "who.int",
  "afp.com",
  "mafindo.or.id",
  "kemkes.go.id",
  "bnpb.go.id",
  "komdigi.go.id",
  "kominfo.go.id",
];

export function scoreDomainCredibility(url: string): "tinggi" | "sedang" {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (TRUSTED_HIGH_DOMAINS.some((d) => host === d || host.endsWith(d) || host.includes(d))) {
      return "tinggi";
    }
  } catch {
    // ignore invalid url
  }
  return "sedang";
}

export interface VerificationResult {
  findingsSummary: string;
  sources: Source[];
  trustedSourceCount: number;
  factCheckMatches: FactCheckMatch[];
  searchQueriesUsed: string[];
  searchAvailable: boolean;
}

// Cooldown tracker so we don't keep hammering googleSearch grounding while it returns 429
let groundingCooldownUntil = 0;

/**
 * Stage 2: Verify extracted claims using REAL Google Search Grounding + Fact Check Tools API.
 * Only URLs that actually appear in groundingMetadata (or Fact Check API) are accepted as sources.
 */
export async function runVerification(params: {
  extraction: ExtractionOutput;
  signal?: AbortSignal;
}): Promise<VerificationResult> {
  const { extraction, signal } = params;
  const currentDate = getCurrentDateID();

  const queries = [
    ...extraction.search_queries,
    ...extraction.factual_claims.slice(0, 2),
  ].filter(Boolean);

  if (queries.length === 0 && extraction.summary) {
    queries.push(extraction.summary.slice(0, 120));
  }

  // Run Fact Check Tools API and Gemini Google Search Grounding in parallel
  const [factCheckMatches, groundingResult] = await Promise.all([
    searchFactCheckAPI(queries, signal),
    (async () => {
      if (Date.now() < groundingCooldownUntil) {
        return {
          text: "Pencarian real-time (Google Search Grounding) sedang jeda sementara karena batas kuota API. Verifikasi dilanjutkan dengan Fact Check API dan analisis konten.",
          model: "cooldown",
          groundingChunks: [],
          webSearchQueries: [],
        };
      }

      const claimsText = extraction.factual_claims.length
        ? extraction.factual_claims.map((c, i) => `${i + 1}. ${c}`).join("\n")
        : extraction.summary;

      const prompt = `Hari ini adalah ${currentDate}.

Gunakan Google Search untuk memverifikasi klaim-klaim berikut secara objektif:
${claimsText}

${extraction.ocr_text ? `Teks yang terlihat di media:\n${extraction.ocr_text.slice(0, 600)}\n` : ""}
${extraction.entities.dates.length ? `Tanggal terkait: ${extraction.entities.dates.join(", ")}\n` : ""}
${extraction.entities.people.length ? `Tokoh terkait: ${extraction.entities.people.join(", ")}\n` : ""}

Prioritaskan sumber tepercaya Indonesia dan internasional: situs .go.id, TurnBackHoax/Mafindo, Cek Fakta Kompas/Tempo/Liputan6, ANTARA, BBC Indonesia, CNN Indonesia, Detik, Reuters, WHO.

Tuliskan ringkasan temuan pencarian yang objektif per klaim (apa yang dikonfirmasi, apa yang dibantah, dan apakah ada perbedaan tanggal/konteks). Jangan mengarang URL.`;

      try {
        return await callGeminiWithFallback({
          stageName: "verify",
          contents: prompt,
          config: {
            tools: [{ googleSearch: {} }],
            temperature: 0.1,
            maxOutputTokens: 2048,
          },
          signal,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const isQuota = msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED") || msg.toLowerCase().includes("kuota") || msg.toLowerCase().includes("quota");
        if (isQuota) {
          groundingCooldownUntil = Date.now() + 60_000;
        }
        console.warn(
          `[AntiHoax:verify] Google Search grounding unavailable (${isQuota ? "quota/429" : "error"}):`,
          msg
        );
        return {
          text: isQuota
            ? "Pencarian real-time (Google Search Grounding) sedang mencapai batas kuota API. Verifikasi dilanjutkan menggunakan analisis konten dan sumber Fact Check API bila tersedia."
            : "Pencarian real-time tidak tersedia saat ini. Verifikasi berbasis sumber terbatas.",
          model: "fallback",
          groundingChunks: [],
          webSearchQueries: [],
        };
      }
    })(),
  ]);

  // Build deduplicated, verified source list from REAL groundingMetadata + Fact Check API
  const seenUrls = new Set<string>();
  const sources: Source[] = [];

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

  for (const chunk of groundingResult.groundingChunks) {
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

  // Sort high-credibility sources first
  sources.sort((a, b) => (a.credibility === "tinggi" ? -1 : 1) - (b.credibility === "tinggi" ? -1 : 1));
  const trustedSourceCount = sources.filter((s) => s.credibility === "tinggi").length;
  const searchAvailable =
    (groundingResult.model !== "fallback" && groundingResult.model !== "cooldown") ||
    factCheckMatches.length > 0;

  return {
    findingsSummary: groundingResult.text,
    sources: sources.slice(0, 8),
    trustedSourceCount,
    factCheckMatches,
    searchQueriesUsed: groundingResult.webSearchQueries,
    searchAvailable,
  };
}
