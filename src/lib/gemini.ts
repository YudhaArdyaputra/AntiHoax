import type { FactCheckResult } from "@/types";
import { runFactCheckPipeline, type PipelineInput } from "./pipeline";

/**
 * Backward-compatible wrapper around the v2 multi-stage fact-check pipeline.
 */
export async function analyzeContent(
  input: string | PipelineInput,
  signal?: AbortSignal
): Promise<FactCheckResult> {
  const normalized: PipelineInput =
    typeof input === "string" ? { inputType: "text", content: input } : input;

  const { result } = await runFactCheckPipeline(normalized, signal);
  return result;
}
