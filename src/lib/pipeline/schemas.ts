import { z } from "zod";

export const VerdictSchema = z.enum([
  "HOAKS",
  "FAKTA",
  "KONTEKS_HILANG",
  "TIDAK_DAPAT_DIVERIFIKASI",
]);

export const HoaxDNAPatternSchema = z.enum([
  "URGENCY",
  "AUTHORITY_FAKE",
  "EMOTIONAL_MANIPULATION",
  "OUTDATED_RECYCLED",
  "MISATTRIBUTION",
  "CLICKBAIT",
  "CONSPIRACY",
  "FABRICATED_DATA",
  "DEEPFAKE",
  "OUT_OF_CONTEXT",
]);

export const MediaManipulationSchema = z.enum([
  "NONE",
  "AI_GENERATED",
  "EDITED",
  "OUT_OF_CONTEXT",
  "OLD_RECYCLED",
  "UNCERTAIN",
]);

export const ExtractionSchema = z.object({
  detected_language: z.string().default("id"),
  summary: z.string().default(""),
  ocr_text: z.string().default(""),
  audio_transcript: z.string().default(""),
  factual_claims: z.array(z.string()).default([]),
  implicit_claims: z.array(z.string()).default([]),
  entities: z
    .object({
      people: z.array(z.string()).default([]),
      locations: z.array(z.string()).default([]),
      dates: z.array(z.string()).default([]),
      organizations: z.array(z.string()).default([]),
    })
    .default({ people: [], locations: [], dates: [], organizations: [] }),
  search_queries: z.array(z.string()).default([]),
});

export type ExtractionOutput = z.infer<typeof ExtractionSchema>;

export const AuthenticitySchema = z.object({
  manipulation: MediaManipulationSchema.default("UNCERTAIN"),
  confidence: z.number().min(0).max(100).default(50),
  indicators: z.array(z.string()).default([]),
  summary: z.string().default(""),
});

export type AuthenticityOutput = z.infer<typeof AuthenticitySchema>;

export const ClaimResultSchema = z.object({
  claim: z.string(),
  verdict: VerdictSchema,
  confidence: z.number().min(0).max(100),
  explanation: z.string(),
  sources_count: z.number().int().min(0).default(0),
});

export const AdjudicationSchema = z.object({
  verdict: VerdictSchema,
  confidence_score: z.number().min(0).max(100),
  title: z.string(),
  explanation: z.string(),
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
});

export type AdjudicationOutput = z.infer<typeof AdjudicationSchema>;

/** Helper to safely parse JSON from LLM output with markdown fence & prose stripping */
export function safeParseJson<T>(raw: string, schema: z.ZodType<T>): T {
  let cleaned = raw.trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*\n?/i, "").replace(/\n?```\s*$/i, "");
  cleaned = cleaned.trim();

  try {
    const parsed = JSON.parse(cleaned);
    return schema.parse(parsed);
  } catch {
    // Grounded responses may occasionally include prose around a JSON block
    const fenceMatch = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenceMatch?.[1]) {
      const parsed = JSON.parse(fenceMatch[1].trim());
      return schema.parse(parsed);
    }

    const firstBrace = raw.indexOf("{");
    const lastBrace = raw.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      const parsed = JSON.parse(raw.slice(firstBrace, lastBrace + 1));
      return schema.parse(parsed);
    }

    throw new SyntaxError("Tidak ditemukan objek JSON valid dalam respons model.");
  }
}
