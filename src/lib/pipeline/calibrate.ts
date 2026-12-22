import type { AdjudicationResult } from "./adjudicate";
import type { AuthenticityOutput } from "./schemas";
import type { VerificationResult } from "./verify";
import type { EvidenceStrength } from "@/types";
import { classifyFactCheckRating } from "./factcheck-api";

export interface CalibrationResult {
  confidence: number;
  evidenceStrength: EvidenceStrength;
  needsHumanReview: boolean;
}

/**
 * Calibrate final confidence score using observable signals instead of trusting raw LLM confidence:
 * - Multi-run agreement ratio
 * - Number and credibility of real grounded sources
 * - Fact Check Tools API direct matches
 * - Hard-rule adjustments & media authenticity confidence
 */
export function calibrateConfidence(params: {
  adjudication: AdjudicationResult;
  verification: VerificationResult;
  authenticity?: AuthenticityOutput;
}): CalibrationResult {
  const { adjudication, verification, authenticity } = params;
  const raw = Math.max(0, Math.min(100, Math.round(adjudication.output.confidence_score)));

  // Determine evidence strength
  let evidenceStrength: EvidenceStrength = "lemah";
  if (verification.factCheckMatches.length > 0 || verification.trustedSourceCount >= 2) {
    evidenceStrength = "kuat";
  } else if (verification.trustedSourceCount === 1 || verification.sources.length >= 2) {
    evidenceStrength = "sedang";
  }

  // Build calibrated score starting from a conservative anchor blended with raw LLM confidence
  let evidenceScore = verification.searchAvailable ? 35 : 65;
  if (evidenceStrength === "kuat") evidenceScore = 82;
  else if (evidenceStrength === "sedang") evidenceScore = 62;

  const hasExactFactCheck = verification.factCheckMatches.some(
    (m) => classifyFactCheckRating(m.rating) !== "unknown"
  );
  if (hasExactFactCheck) {
    evidenceScore = Math.min(95, evidenceScore + 10);
  }

  // Blend raw model confidence + evidence-grounded score
  let calibrated = verification.searchAvailable
    ? raw * 0.4 + evidenceScore * 0.6
    : raw * 0.65 + evidenceScore * 0.35;

  // Apply self-consistency multiplier
  if (!adjudication.runsAgreed) {
    calibrated *= 0.8 + 0.2 * adjudication.agreementRatio;
  }

  // Hard rule penalty when downgraded
  if (adjudication.hardRuleTriggered) {
    calibrated = Math.min(calibrated, 72);
  }

  // Cap slightly when live search was unavailable so confidence remains honest
  if (!verification.searchAvailable && evidenceStrength === "lemah") {
    calibrated = Math.min(calibrated, 84);
  }

  // Low-confidence cap for unverified verdicts
  if (adjudication.output.verdict === "TIDAK_DAPAT_DIVERIFIKASI") {
    calibrated = Math.min(calibrated, 58);
  }

  // Boost slightly if authenticity clearly detected AI/edited AND verdict is HOAKS
  if (
    authenticity &&
    (authenticity.manipulation === "AI_GENERATED" || authenticity.manipulation === "EDITED") &&
    authenticity.confidence >= 80 &&
    adjudication.output.verdict === "HOAKS"
  ) {
    calibrated = Math.min(94, calibrated + 5);
  }

  const finalConfidence = Math.max(15, Math.min(96, Math.round(calibrated)));

  const needsHumanReview =
    !adjudication.runsAgreed ||
    finalConfidence < 65 ||
    adjudication.output.verdict === "TIDAK_DAPAT_DIVERIFIKASI" ||
    Boolean(adjudication.hardRuleTriggered && evidenceStrength === "lemah");

  return {
    confidence: finalConfidence,
    evidenceStrength,
    needsHumanReview,
  };
}
