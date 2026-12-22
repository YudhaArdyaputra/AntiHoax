import type { Part } from "@google/genai";
import { callGeminiWithFallback } from "./client";
import { ExtractionSchema, safeParseJson, type ExtractionOutput } from "./schemas";

const EXTRACT_SYSTEM = `Kamu adalah modul EKSTRAKSI konten untuk sistem verifikasi fakta AntiHoax AI.
TUGASMU HANYA mengekstrak informasi objektif dari konten — JANGAN memberikan verdict hoaks/fakta.

Ekstrak dengan teliti:
1. "detected_language": kode bahasa (id|jv|su|ms|en|tl|btk)
2. "summary": ringkasan objektif isi konten dalam 2-3 kalimat
3. "ocr_text": semua teks yang terlihat di dalam gambar/frame video (caption, headline, watermark, teks overlay, tanggal, nama akun). Kosongkan jika input hanya teks.
4. "audio_transcript": transkrip ringkas atau kutipan penting dari narasi/dialog audio video. Kosongkan jika bukan video.
5. "factual_claims": daftar klaim faktual spesifik yang bisa diverifikasi (maks 5 klaim paling penting).
6. "implicit_claims": klaim tersirat dari caption/framing (misal: "foto ini seolah menunjukkan kejadian terbaru padahal tidak disebutkan tanggalnya").
7. "entities": tokoh (people), lokasi (locations), tanggal (dates), lembaga/organisasi (organizations).
8. "search_queries": 3-5 kueri pencarian Google berbahasa Indonesia/Inggris yang paling efektif untuk mengecek kebenaran klaim tersebut (sertakan kata seperti "cek fakta" jika relevan).

WAJIB respons HANYA JSON valid.`;

export async function runExtraction(params: {
  inputType: "text" | "image" | "video";
  textContent?: string;
  mediaParts?: Part[];
  extraContext?: string;
  signal?: AbortSignal;
}): Promise<ExtractionOutput> {
  const parts: Part[] = [];

  let prompt = `Ekstrak semua informasi faktual dari konten ${params.inputType} berikut.`;
  if (params.extraContext) {
    prompt += `\n\nKonteks tambahan:\n${params.extraContext}`;
  }
  if (params.textContent) {
    prompt += `\n\nTeks:\n${params.textContent}`;
  }
  parts.push({ text: prompt });

  if (params.mediaParts?.length) {
    parts.push(...params.mediaParts);
  }

  try {
    const res = await callGeminiWithFallback({
      stageName: "extract",
      contents: [{ role: "user", parts }],
      config: {
        systemInstruction: EXTRACT_SYSTEM,
        temperature: 0.1,
        maxOutputTokens: 2048,
        responseMimeType: "application/json",
      },
      signal: params.signal,
    });

    return safeParseJson(res.text, ExtractionSchema);
  } catch (err) {
    console.warn("[AntiHoax:extract] Fallback extraction used:", err);
    return ExtractionSchema.parse({
      summary: params.textContent?.slice(0, 300) || "Konten media yang diunggah",
      factual_claims: params.textContent ? [params.textContent.slice(0, 200)] : [],
      search_queries: params.textContent ? [params.textContent.slice(0, 100)] : [],
    });
  }
}
