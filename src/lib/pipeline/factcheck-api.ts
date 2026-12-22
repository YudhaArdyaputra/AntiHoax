import type { FactCheckMatch } from "@/types";

interface GoogleClaimReview {
  publisher?: { name?: string; site?: string };
  url?: string;
  title?: string;
  textualRating?: string;
  languageCode?: string;
}

interface GoogleClaimItem {
  text?: string;
  claimReview?: GoogleClaimReview[];
}

interface GoogleFactCheckResponse {
  claims?: GoogleClaimItem[];
}

/**
 * Queries the Google Fact Check Tools API (claims:search) for known fact-checks.
 * Gracefully returns [] if FACTCHECK_API_KEY is not configured or request fails.
 */
export async function searchFactCheckAPI(
  queries: string[],
  signal?: AbortSignal
): Promise<FactCheckMatch[]> {
  const apiKey = process.env.FACTCHECK_API_KEY;
  if (!apiKey) return [];

  const uniqueQueries = Array.from(
    new Set(queries.map((q) => q.trim()).filter((q) => q.length >= 4))
  ).slice(0, 3);

  if (uniqueQueries.length === 0) return [];

  const seenUrls = new Set<string>();
  const matches: FactCheckMatch[] = [];

  await Promise.all(
    uniqueQueries.map(async (query) => {
      try {
        const url = new URL("https://factchecktools.googleapis.com/v1alpha1/claims:search");
        url.searchParams.set("query", query);
        url.searchParams.set("languageCode", "id");
        url.searchParams.set("pageSize", "5");
        url.searchParams.set("key", apiKey);

        const res = await fetch(url.toString(), { signal });
        if (!res.ok) return;

        const data = (await res.json()) as GoogleFactCheckResponse;
        for (const claim of data.claims ?? []) {
          for (const review of claim.claimReview ?? []) {
            if (!review.url || seenUrls.has(review.url)) continue;
            seenUrls.add(review.url);
            matches.push({
              title: review.title || claim.text || "Cek Fakta",
              publisher: review.publisher?.name || review.publisher?.site || "Lembaga Cek Fakta",
              rating: review.textualRating || "Tidak disebutkan",
              url: review.url,
              claim_text: claim.text,
            });
          }
        }
      } catch {
        // Non-critical — continue without Fact Check API match
      }
    })
  );

  return matches.slice(0, 8);
}

/** Classify a textual rating from a fact-check agency into a normalized polarity */
export function classifyFactCheckRating(
  rating: string
): "false" | "true" | "misleading" | "unknown" {
  const lower = rating.toLowerCase();
  if (
    /hoaks|hoax|salah|palsu|false|fake|keliru|bohong|fabricated|disinformasi|menyesatkan/.test(
      lower
    )
  ) {
    if (/sebagian|misleading|konteks|context|partly|mixed/.test(lower)) {
      return "misleading";
    }
    return "false";
  }
  if (/sebagian|misleading|out of context|konteks|missing context|partly|mixed/.test(lower)) {
    return "misleading";
  }
  if (/benar|fakta|true|accurate|terverifikasi|valid/.test(lower)) {
    return "true";
  }
  return "unknown";
}
