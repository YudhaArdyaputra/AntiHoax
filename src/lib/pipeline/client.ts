import { GoogleGenAI, type ContentListUnion, type GenerateContentConfig } from "@google/genai";

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey: string | null = null;

export function getGenAI(): GoogleGenAI {
  const apiKey = process.env.GOOGLE_AI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("GOOGLE_AI_API_KEY tidak dikonfigurasi di environment.");
  }
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = new GoogleGenAI({ apiKey });
    cachedApiKey = apiKey;
  }
  return cachedClient;
}

/**
 * Single primary Gemini model — NO fallback model switching.
 * Configurable via GEMINI_MODEL env var.
 */
export function getPrimaryGeminiModel(): string {
  const envModel = process.env.GEMINI_MODEL?.trim();
  if (envModel) return envModel;
  return "gemini-3.5-flash-lite";
}

export function getCurrentDateID(): string {
  return new Date().toLocaleDateString("id-ID", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

export class GeminiServiceError extends Error {
  status: number;
  retryAfterSeconds?: number;

  constructor(message: string, status = 503, retryAfterSeconds?: number) {
    super(message);
    this.name = "GeminiServiceError";
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface CallGeminiResult {
  text: string;
  model: string;
  groundingChunks: Array<{ uri?: string; title?: string }>;
  webSearchQueries: string[];
}

// ── Per-instance concurrency limiter & request pacing ─────────────────────────
const MAX_CONCURRENCY = Math.max(
  1,
  Number(process.env.GEMINI_MAX_CONCURRENCY || "2")
);
const MIN_REQUEST_INTERVAL_MS = Math.max(
  0,
  Number(process.env.GEMINI_MIN_INTERVAL_MS || "250")
);

let activeRequests = 0;
let lastRequestAt = 0;
const waitQueue: Array<() => void> = [];

async function acquireSlot(signal?: AbortSignal): Promise<() => void> {
  if (signal?.aborted) {
    const abortErr = new Error("Permintaan dibatalkan atau timeout.");
    abortErr.name = "AbortError";
    throw abortErr;
  }

  if (activeRequests >= MAX_CONCURRENCY) {
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        const idx = waitQueue.indexOf(onRelease);
        if (idx >= 0) waitQueue.splice(idx, 1);
        const abortErr = new Error("Permintaan dibatalkan atau timeout.");
        abortErr.name = "AbortError";
        reject(abortErr);
      };

      const onRelease = () => {
        if (signal) signal.removeEventListener("abort", onAbort);
        resolve();
      };

      if (signal) signal.addEventListener("abort", onAbort, { once: true });
      waitQueue.push(onRelease);
    });
  }

  activeRequests++;

  // Pace outgoing requests slightly to prevent burst spikes on the same instance
  const elapsed = Date.now() - lastRequestAt;
  if (MIN_REQUEST_INTERVAL_MS > 0 && elapsed < MIN_REQUEST_INTERVAL_MS) {
    await sleep(MIN_REQUEST_INTERVAL_MS - elapsed, signal);
  }
  lastRequestAt = Date.now();

  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeRequests = Math.max(0, activeRequests - 1);
    const next = waitQueue.shift();
    if (next) next();
  };
}

// ── Circuit breaker for sustained 429 / 503 high-demand spikes ────────────────
let consecutiveSpikeErrors = 0;
let circuitOpenUntil = 0;
let lastCircuitStatus: 429 | 503 = 503;

const CIRCUIT_THRESHOLD = 3;
const CIRCUIT_OPEN_MS_503 = 18_000;
const CIRCUIT_OPEN_MS_429 = 30_000;

function recordSuccess(): void {
  consecutiveSpikeErrors = 0;
  circuitOpenUntil = 0;
}

function recordSpikeError(status: 429 | 503, retryAfterMs?: number): void {
  consecutiveSpikeErrors++;
  if (consecutiveSpikeErrors >= CIRCUIT_THRESHOLD || status === 429) {
    lastCircuitStatus = status;
    const baseMs = status === 429 ? CIRCUIT_OPEN_MS_429 : CIRCUIT_OPEN_MS_503;
    const duration = retryAfterMs ? Math.min(Math.max(retryAfterMs, baseMs), 60_000) : baseMs;
    circuitOpenUntil = Date.now() + duration;
  }
}

function assertCircuitClosed(): void {
  const remainingMs = circuitOpenUntil - Date.now();
  if (remainingMs > 0) {
    const retryAfter = Math.ceil(remainingMs / 1000);
    if (lastCircuitStatus === 429) {
      throw new GeminiServiceError(
        `Batas kuota Gemini sedang tercapai. Coba lagi dalam ${retryAfter} detik.`,
        429,
        retryAfter
      );
    }
    throw new GeminiServiceError(
      `Server Gemini sedang padat (high demand). Coba lagi dalam ${retryAfter} detik.`,
      503,
      retryAfter
    );
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const abortErr = new Error("Permintaan dibatalkan atau timeout.");
      abortErr.name = "AbortError";
      return reject(abortErr);
    }

    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    const onAbort = () => {
      clearTimeout(timer);
      const abortErr = new Error("Permintaan dibatalkan atau timeout.");
      abortErr.name = "AbortError";
      reject(abortErr);
    };

    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}

function createAttemptSignal(
  outerSignal: AbortSignal | undefined,
  timeoutMs: number
): { signal: AbortSignal; cleanup: () => void; wasPerCallTimeout: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onOuterAbort = () => controller.abort();
  if (outerSignal) {
    if (outerSignal.aborted) {
      controller.abort();
    } else {
      outerSignal.addEventListener("abort", onOuterAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    wasPerCallTimeout: () => timedOut && !outerSignal?.aborted,
    cleanup: () => {
      clearTimeout(timer);
      if (outerSignal) outerSignal.removeEventListener("abort", onOuterAbort);
    },
  };
}

function parseRetryAfterMs(error: unknown): number | undefined {
  const msg = error instanceof Error ? error.message : String(error ?? "");
  // Google API error messages often contain: "Please retry in 12.3s" or "retryDelay":"12s"
  const secMatch =
    msg.match(/retry\s+in\s+([\d.]+)\s*s/i) ||
    msg.match(/"retryDelay"\s*:\s*"([\d.]+)s"/i);
  if (secMatch) {
    const seconds = Number(secMatch[1]);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.ceil(seconds * 1000);
    }
  }
  return undefined;
}

function classifyGeminiError(error: unknown): {
  isTransient: boolean;
  status: number;
  retryAfterMs?: number;
} {
  const errObj = error as { status?: number; code?: number; message?: string };
  const msg = (errObj?.message || "").toLowerCase();
  const status = errObj?.status ?? errObj?.code ?? 0;

  if (
    status === 429 ||
    msg.includes("429") ||
    msg.includes("resource_exhausted") ||
    msg.includes("quota") ||
    msg.includes("rate limit")
  ) {
    return {
      isTransient: true,
      status: 429,
      retryAfterMs: parseRetryAfterMs(error),
    };
  }

  if (
    status === 503 ||
    status === 500 ||
    status === 502 ||
    status === 504 ||
    msg.includes("unavailable") ||
    msg.includes("high demand") ||
    msg.includes("overloaded") ||
    msg.includes("deadline exceeded")
  ) {
    return {
      isTransient: true,
      status: 503,
      retryAfterMs: parseRetryAfterMs(error),
    };
  }

  return { isTransient: false, status: status || 500 };
}

/**
 * Call the single primary Gemini model with:
 * - NO fallback model switching
 * - Concurrency limiter + request pacing
 * - Circuit breaker for 429/503 spikes
 * - Exponential backoff with full jitter
 */
export async function callGemini(params: {
  contents: ContentListUnion;
  config?: GenerateContentConfig;
  signal?: AbortSignal;
  model?: string;
  stageName?: string;
  perAttemptTimeoutMs?: number;
  maxRetries?: number;
}): Promise<CallGeminiResult> {
  assertCircuitClosed();

  const ai = getGenAI();
  const model = params.model?.trim() || getPrimaryGeminiModel();
  const stage = params.stageName ?? "pipeline";
  const perAttemptMs =
    params.perAttemptTimeoutMs ?? (stage === "verify" ? 18_000 : 28_000);
  const maxRetries = params.maxRetries ?? 2; // total attempts = maxRetries + 1
  const maxBackoffMs = 6_000;

  let lastError: unknown = null;
  let lastStatus = 503;
  let lastRetryAfterMs: number | undefined;

  for (let attemptIndex = 0; attemptIndex <= maxRetries; attemptIndex++) {
    if (params.signal?.aborted) {
      const abortErr = new Error("Permintaan dibatalkan atau timeout.");
      abortErr.name = "AbortError";
      throw abortErr;
    }

    const release = await acquireSlot(params.signal);
    const attempt = createAttemptSignal(params.signal, perAttemptMs);

    try {
      console.log(
        `[AntiHoax:${stage}] Gemini ${model}${
          attemptIndex > 0 ? ` (retry ${attemptIndex}/${maxRetries})` : ""
        }`
      );

      const response = await ai.models.generateContent({
        model,
        contents: params.contents,
        config: {
          ...params.config,
          abortSignal: attempt.signal,
        },
      });

      const text = response.text ?? "";
      if (!text.trim()) {
        throw new Error(`Respons kosong dari model ${model}`);
      }

      const candidate = response.candidates?.[0];
      const groundingMeta = candidate?.groundingMetadata;
      const groundingChunks =
        groundingMeta?.groundingChunks
          ?.map((chunk) => ({
            uri: chunk.web?.uri,
            title: chunk.web?.title,
          }))
          .filter((c) => Boolean(c.uri)) ?? [];

      const webSearchQueries = groundingMeta?.webSearchQueries ?? [];

      recordSuccess();
      console.log(
        `[AntiHoax:${stage}] ✓ ${model} (grounding chunks: ${groundingChunks.length})`
      );
      return { text, model, groundingChunks, webSearchQueries };
    } catch (error: unknown) {
      lastError = error;

      if (params.signal?.aborted) {
        throw error;
      }

      if (attempt.wasPerCallTimeout()) {
        lastStatus = 503;
        console.warn(
          `[AntiHoax:${stage}] ✗ ${model} timeout setelah ${perAttemptMs}ms`
        );
        if (attemptIndex < maxRetries) {
          const backoff = Math.min(maxBackoffMs, 800 * Math.pow(2, attemptIndex));
          const jittered = Math.floor(Math.random() * backoff + 300);
          await sleep(jittered, params.signal);
          continue;
        }
        recordSpikeError(503);
        break;
      }

      const classified = classifyGeminiError(error);
      lastStatus = classified.status;
      lastRetryAfterMs = classified.retryAfterMs;

      console.warn(
        `[AntiHoax:${stage}] ✗ ${model} gagal (${classified.status}):`,
        error instanceof Error ? error.message : error
      );

      if (classified.status === 429) {
        // Don't burn more quota retrying aggressively on 429 if server asks for long delay
        if (classified.retryAfterMs && classified.retryAfterMs > 10_000) {
          recordSpikeError(429, classified.retryAfterMs);
          break;
        }
      }

      if (classified.isTransient && attemptIndex < maxRetries) {
        const baseBackoff = Math.min(maxBackoffMs, 1000 * Math.pow(2, attemptIndex));
        const waitMs = classified.retryAfterMs
          ? Math.min(classified.retryAfterMs, maxBackoffMs)
          : Math.floor(Math.random() * baseBackoff + 400);
        await sleep(waitMs, params.signal);
        continue;
      }

      if (classified.status === 429 || classified.status === 503) {
        recordSpikeError(classified.status, classified.retryAfterMs);
      }
      break;
    } finally {
      attempt.cleanup();
      release();
    }
  }

  const retryAfterSeconds = lastRetryAfterMs
    ? Math.ceil(lastRetryAfterMs / 1000)
    : undefined;

  if (lastStatus === 429) {
    throw new GeminiServiceError(
      retryAfterSeconds
        ? `Batas permintaan (kuota) Gemini tercapai. Silakan coba lagi dalam ${retryAfterSeconds} detik.`
        : "Batas permintaan (kuota) Gemini telah tercapai. Silakan coba lagi dalam beberapa menit.",
      429,
      retryAfterSeconds
    );
  }
  if (lastStatus === 503) {
    throw new GeminiServiceError(
      "Layanan Gemini sedang sibuk (high demand). Silakan coba sesaat lagi.",
      503,
      retryAfterSeconds
    );
  }

  throw new GeminiServiceError(
    lastError instanceof Error
      ? lastError.message
      : "Terjadi kesalahan saat menghubungi server Gemini.",
    lastStatus || 500
  );
}

/**
 * Backward-compatible alias — strictly uses the single primary Gemini model
 * with exponential backoff & circuit breaker (NO fallback models).
 */
export async function callGeminiWithFallback(params: {
  contents: ContentListUnion;
  config?: GenerateContentConfig;
  signal?: AbortSignal;
  stageName?: string;
  perAttemptTimeoutMs?: number;
}): Promise<CallGeminiResult> {
  return callGemini({
    contents: params.contents,
    config: params.config,
    signal: params.signal,
    stageName: params.stageName,
    perAttemptTimeoutMs: params.perAttemptTimeoutMs,
  });
}

// ── In-flight request deduplication (prevents duplicate Gemini calls on spikes)
const inFlightRequests = new Map<string, Promise<unknown>>();

export function withInFlightDedup<T>(
  key: string,
  fn: () => Promise<T>
): Promise<T> {
  const existing = inFlightRequests.get(key) as Promise<T> | undefined;
  if (existing) {
    console.log(`[AntiHoax:dedup] Sharing in-flight request for key ${key.slice(0, 12)}...`);
    return existing;
  }

  const promise = fn().finally(() => {
    inFlightRequests.delete(key);
  });
  inFlightRequests.set(key, promise);
  return promise;
}
