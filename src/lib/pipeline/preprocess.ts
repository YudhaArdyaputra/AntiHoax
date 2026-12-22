import sharp from "sharp";
import { createHash } from "crypto";
import { detectVideoPlatform } from "@/lib/utils";
import type { MediaMetadata, VideoPlatform } from "@/types";

export interface PreprocessedImage {
  base64: string;
  mimeType: string;
  phash: string;
  metadata: MediaMetadata;
}

/**
 * Compute a 64-bit difference hash (dHash) from an image buffer.
 * Robust against minor resizing, recompression, and format conversions.
 */
async function computePerceptualHash(buffer: Buffer): Promise<string> {
  const { data } = await sharp(buffer)
    .grayscale()
    .resize(9, 8, { fit: "fill" })
    .raw()
    .toBuffer({ resolveWithObject: true });

  let bits = "";
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const left = data[row * 9 + col];
      const right = data[row * 9 + col + 1];
      bits += left > right ? "1" : "0";
    }
  }

  let hex = "";
  for (let i = 0; i < 64; i += 4) {
    hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  }
  return hex;
}

/**
 * Normalize an uploaded image:
 * - Reads metadata & EXIF presence before stripping
 * - Computes perceptual hash for caching
 * - Resizes to max 2048px preserving aspect ratio
 * - Converts to clean JPEG/WEBP buffer (strips EXIF for privacy)
 */
export async function preprocessImage(
  base64Input: string,
  mimeTypeInput: string
): Promise<PreprocessedImage> {
  const buffer = Buffer.from(base64Input, "base64");
  const img = sharp(buffer);
  const meta = await img.metadata();

  const hasExif = Boolean(meta.exif && meta.exif.length > 0);
  const exifSummaryParts: string[] = [];
  if (meta.format) exifSummaryParts.push(`format: ${meta.format}`);
  if (meta.width && meta.height) exifSummaryParts.push(`dimensi: ${meta.width}x${meta.height}`);
  if (hasExif) exifSummaryParts.push("memiliki metadata EXIF");
  else exifSummaryParts.push("tidak ada metadata EXIF (umum pada screenshot/re-upload)");

  const phash = await computePerceptualHash(buffer).catch(() =>
    createHash("sha256").update(buffer).digest("hex").slice(0, 16)
  );

  // Normalize size and strip EXIF
  const outputMime = mimeTypeInput === "image/png" ? "image/png" : "image/jpeg";
  let pipeline = sharp(buffer).rotate().resize({
    width: 2048,
    height: 2048,
    fit: "inside",
    withoutEnlargement: true,
  });

  const normalizedBuffer =
    outputMime === "image/png"
      ? await pipeline.png({ compressionLevel: 8 }).toBuffer()
      : await pipeline.jpeg({ quality: 88 }).toBuffer();

  return {
    base64: normalizedBuffer.toString("base64"),
    mimeType: outputMime,
    phash,
    metadata: {
      format: meta.format,
      width: meta.width,
      height: meta.height,
      hasExif,
      exifSummary: exifSummaryParts.join(", "),
    },
  };
}

export interface VideoLinkInfo {
  platform: VideoPlatform;
  originalUrl: string;
  title?: string;
  author?: string;
  description?: string;
  thumbnailBase64?: string;
  thumbnailMimeType?: string;
  resolvedVideoUrl?: string;
  canWatchDirectly: boolean;
}

/**
 * Fetch metadata (oEmbed / Open Graph) for non-YouTube video URLs
 * so we get real title, caption, author, and thumbnail image for analysis.
 * If VIDEO_DOWNLOADER_API_URL is configured (e.g., self-hosted Cobalt instance),
 * attempts to resolve a direct media URL as well.
 */
export async function resolveVideoUrl(
  url: string,
  signal?: AbortSignal
): Promise<VideoLinkInfo> {
  const platform = detectVideoPlatform(url);

  if (platform === "youtube") {
    return {
      platform,
      originalUrl: url,
      canWatchDirectly: true,
    };
  }

  const info: VideoLinkInfo = {
    platform,
    originalUrl: url,
    canWatchDirectly: false,
  };

  // 1. Optional self-hosted/third-party video downloader hook (e.g. Cobalt API)
  const downloaderApi = process.env.VIDEO_DOWNLOADER_API_URL;
  if (downloaderApi) {
    try {
      const res = await fetch(downloaderApi, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ url, videoQuality: "720" }),
        signal,
      });
      if (res.ok) {
        const data = (await res.json()) as { url?: string; status?: string };
        if (data.url && /^https?:\/\//i.test(data.url)) {
          info.resolvedVideoUrl = data.url;
        }
      }
    } catch {
      // Fallback to oEmbed / OG metadata
    }
  }

  // 2. Try TikTok oEmbed API
  if (platform === "tiktok") {
    try {
      const oembed = `https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`;
      const res = await fetch(oembed, { signal });
      if (res.ok) {
        const data = (await res.json()) as {
          title?: string;
          author_name?: string;
          thumbnail_url?: string;
        };
        info.title = data.title;
        info.author = data.author_name;
        if (data.thumbnail_url) {
          const thumb = await fetchThumbnailAsBase64(data.thumbnail_url, signal);
          if (thumb) {
            info.thumbnailBase64 = thumb.base64;
            info.thumbnailMimeType = thumb.mimeType;
          }
        }
      }
    } catch {
      // Continue to OG scrape fallback
    }
  }

  // 3. Try Twitter/X oEmbed API
  if (platform === "twitter" && !info.title) {
    try {
      const oembed = `https://publish.twitter.com/oembed?url=${encodeURIComponent(url)}`;
      const res = await fetch(oembed, { signal });
      if (res.ok) {
        const data = (await res.json()) as { author_name?: string; html?: string };
        info.author = data.author_name;
        if (data.html) {
          info.description = data.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        }
      }
    } catch {
      // Continue to OG scrape fallback
    }
  }

  // 4. Generic Open Graph metadata fallback (Instagram, Facebook, TikTok, etc.)
  if (!info.title && !info.description) {
    try {
      const res = await fetch(url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; AntiHoaxBot/2.0)",
          Accept: "text/html",
        },
        redirect: "follow",
        signal,
      });
      if (res.ok) {
        const html = await res.text();
        const getMeta = (prop: string) => {
          const re = new RegExp(
            `<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`,
            "i"
          );
          const m = html.match(re);
          return m?.[1]?.replace(/&amp;/g, "&").replace(/&quot;/g, '"');
        };
        info.title = getMeta("og:title") || getMeta("twitter:title");
        info.description = getMeta("og:description") || getMeta("description");
        const ogImage = getMeta("og:image") || getMeta("twitter:image");
        if (ogImage && !info.thumbnailBase64) {
          const thumb = await fetchThumbnailAsBase64(ogImage, signal);
          if (thumb) {
            info.thumbnailBase64 = thumb.base64;
            info.thumbnailMimeType = thumb.mimeType;
          }
        }
      }
    } catch {
      // Non-critical — URL alone will be noted honestly
    }
  }

  return info;
}

async function fetchThumbnailAsBase64(
  imageUrl: string,
  signal?: AbortSignal
): Promise<{ base64: string; mimeType: string } | null> {
  try {
    const res = await fetch(imageUrl, { signal });
    if (!res.ok) return null;
    const contentType = res.headers.get("content-type") || "image/jpeg";
    if (!contentType.startsWith("image/")) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 4 * 1024 * 1024) return null;
    return {
      base64: buf.toString("base64"),
      mimeType: contentType.split(";")[0],
    };
  } catch {
    return null;
  }
}
