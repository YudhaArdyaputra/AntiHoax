import { Redis } from "@upstash/redis";
import { Ratelimit } from "@upstash/ratelimit";

const redisUrl = process.env.UPSTASH_REDIS_REST_URL || "";
const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN || "";

// Create Redis client (optional — works without Redis via in-memory + Supabase cache)
export const redis =
  redisUrl && redisToken
    ? new Redis({ url: redisUrl, token: redisToken })
    : null;

export const CACHE_TTL_SECONDS = 86400; // 24 hours (Redis & Supabase)
const MEMORY_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour (warm serverless instance)
const MEMORY_CACHE_MAX_ENTRIES = 200;

// ── Layer 1: In-memory cache (0ms, zero external cost) ────────────────────────
interface MemoryCacheEntry {
  value: unknown;
  expiresAt: number;
}

const memoryCache = new Map<string, MemoryCacheEntry>();

function getMemoryCache<T>(key: string): T | null {
  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    memoryCache.delete(key);
    return null;
  }
  // Refresh insertion order for basic LRU behavior
  memoryCache.delete(key);
  memoryCache.set(key, entry);
  return entry.value as T;
}

function setMemoryCache(key: string, value: unknown): void {
  if (memoryCache.size >= MEMORY_CACHE_MAX_ENTRIES) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey) memoryCache.delete(oldestKey);
  }
  memoryCache.set(key, {
    value,
    expiresAt: Date.now() + MEMORY_CACHE_TTL_MS,
  });
}

// ── Rate limiter: Upstash Redis (distributed) or in-memory (per instance) ────
const RATE_LIMIT_MAX_REQUESTS = Math.max(
  1,
  Number(process.env.RATE_LIMIT_PER_MIN || "6")
);
const RATE_LIMIT_WINDOW_MS = 60_000;

export const rateLimiter = redis
  ? new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(RATE_LIMIT_MAX_REQUESTS, "1 m"),
      analytics: true,
      prefix: "antihoax_rl",
    })
  : null;

const memoryRateBuckets = new Map<string, number[]>();

export async function checkRateLimit(
  identifier: string,
  bucketPrefix = "check"
): Promise<{ success: boolean; retryAfterSeconds: number }> {
  const key = `${bucketPrefix}:${identifier}`;

  if (rateLimiter) {
    try {
      const { success, reset } = await rateLimiter.limit(key);
      return {
        success,
        retryAfterSeconds: success ? 0 : Math.max(1, Math.ceil((reset - Date.now()) / 1000)),
      };
    } catch {
      // Fall through to in-memory limiter if Redis hiccups
    }
  }

  const now = Date.now();
  const windowStart = now - RATE_LIMIT_WINDOW_MS;
  const timestamps = (memoryRateBuckets.get(key) ?? []).filter((t) => t > windowStart);

  if (timestamps.length >= RATE_LIMIT_MAX_REQUESTS) {
    const oldest = timestamps[0];
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - now) / 1000));
    memoryRateBuckets.set(key, timestamps);
    return { success: false, retryAfterSeconds };
  }

  timestamps.push(now);
  memoryRateBuckets.set(key, timestamps);

  // Light cleanup to prevent unbounded growth on long-lived instances
  if (memoryRateBuckets.size > 1000) {
    for (const [k, list] of memoryRateBuckets.entries()) {
      const filtered = list.filter((t) => t > windowStart);
      if (filtered.length === 0) memoryRateBuckets.delete(k);
      else memoryRateBuckets.set(k, filtered);
    }
  }

  return { success: true, retryAfterSeconds: 0 };
}

export async function getCached<T>(key: string): Promise<T | null> {
  // Layer 1: In-memory cache
  const memHit = getMemoryCache<T>(key);
  if (memHit) return memHit;

  // Layer 2: Upstash Redis (if configured)
  if (!redis) return null;
  try {
    const val = await redis.get(`fact:${key}`);
    if (!val) return null;
    const parsed = (typeof val === "string" ? JSON.parse(val) : val) as T;
    setMemoryCache(key, parsed);
    return parsed;
  } catch {
    return null;
  }
}

export async function setCache(key: string, data: unknown): Promise<void> {
  setMemoryCache(key, data);

  if (!redis) return;
  try {
    await redis.setex(`fact:${key}`, CACHE_TTL_SECONDS, JSON.stringify(data));
  } catch {
    // Silently fail — caching is non-critical
  }
}
