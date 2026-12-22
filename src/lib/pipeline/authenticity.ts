import type { Part } from "@google/genai";
import { callGeminiWithFallback } from "./client";
import { AuthenticitySchema, safeParseJson, type AuthenticityOutput } from "./schemas";
import type { MediaMetadata } from "@/types";

const AUTHENTICITY_SYSTEM = `Kamu adalah analis keaslian media digital untuk AntiHoax AI.
Tugasmu mendeteksi INDIKASI manipulasi visual/audio pada gambar atau video.
PENTING: Model AI tidak bisa memastikan deepfake 100%, jadi selalu gunakan bahasa yang hati-hati ("indikasi", "kemungkinan", "perlu verifikasi").

Kategori "manipulation":
- "NONE": Tidak ditemukan indikasi manipulasi yang jelas
- "AI_GENERATED": Indikasi kuat konten dibuat/dihasilkan AI (artefak jari/tangan, tekstur kulit/rambut terlalu halus, teks rusak/tidak konsisten, pencahayaan/bayangan janggal, background melengkung)
- "EDITED": Indikasi pengeditan/splicing/screenshot palsu (font berbeda, alignment miring, tepi potongan tidak wajar, noise/kompresi tidak merata)
- "OUT_OF_CONTEXT": Media tampak asli tetapi ada indikasi tidak sesuai narasi/caption
- "OLD_RECYCLED": Ada petunjuk visual bahwa ini rekaman lama (gaya, tanggal watermark, cuaca, atribut lama)
- "UNCERTAIN": Kualitas terlalu rendah atau bukti visual tidak cukup untuk menyimpulkan

WAJIB respons HANYA JSON valid:
{
  "manipulation": "NONE|AI_GENERATED|EDITED|OUT_OF_CONTEXT|OLD_RECYCLED|UNCERTAIN",
  "confidence": [0-100],
  "indicators": ["indikator visual konkret 1", "indikator 2"],
  "summary": "Ringkasan 1-2 kalimat dengan nada hati-hati"
}`;

export async function runAuthenticityCheck(params: {
  mediaParts: Part[];
  mediaType: "image" | "video";
  metadata?: MediaMetadata;
  captionContext?: string;
  signal?: AbortSignal;
}): Promise<AuthenticityOutput> {
  if (!params.mediaParts.length) {
    return AuthenticitySchema.parse({
      manipulation: "UNCERTAIN",
      confidence: 0,
      indicators: ["Media visual langsung tidak tersedia untuk dianalisis."],
      summary: "Analisis keaslian media tidak dapat dijalankan tanpa file gambar/video.",
    });
  }

  let prompt = `Analisis keaslian ${params.mediaType === "image" ? "gambar" : "video"} berikut. Periksa tanda AI-generated, editing/splicing, manipulasi teks/screenshot, ketidaksesuaian lip-sync/audio (jika video), atau indikasi daur ulang.`;
  if (params.metadata?.exifSummary) {
    prompt += `\nInfo metadata: ${params.metadata.exifSummary}.`;
  }
  if (params.captionContext) {
    prompt += `\nKonteks caption/ringkasan: ${params.captionContext.slice(0, 400)}`;
  }

  try {
    const res = await callGeminiWithFallback({
      stageName: "authenticity",
      contents: [{ role: "user", parts: [{ text: prompt }, ...params.mediaParts] }],
      config: {
        systemInstruction: AUTHENTICITY_SYSTEM,
        temperature: 0.1,
        maxOutputTokens: 1024,
        responseMimeType: "application/json",
      },
      signal: params.signal,
    });

    return safeParseJson(res.text, AuthenticitySchema);
  } catch (err) {
    console.warn("[AntiHoax:authenticity] Failed:", err);
    return AuthenticitySchema.parse({
      manipulation: "UNCERTAIN",
      confidence: 30,
      indicators: [],
      summary: "Analisis keaslian media tidak dapat diselesaikan saat ini.",
    });
  }
}
