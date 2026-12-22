import { NextRequest } from "next/server";
import { getGenAI, getPrimaryGeminiModel } from "@/lib/pipeline/client";
import { checkRateLimit } from "@/lib/redis";
import type { FactCheckResult } from "@/types";

export const maxDuration = 60;

const CHAT_SYSTEM_INSTRUCTION = `Kamu adalah AntiHoax AI Assistant — asisten analisis media dan misinformasi yang bekerja khusus untuk membantu pengguna memahami hasil verifikasi fakta secara lebih mendalam.

PERAN:
- Jelaskan kenapa sebuah konten teridentifikasi sebagai hoaks atau fakta
- Berikan konteks sejarah, sosial, dan budaya yang relevan untuk Indonesia
- Bantu pengguna membangun kemampuan berpikir kritis
- Jangan menghakimi pengguna yang percaya pada hoaks

GAYA KOMUNIKASI:
- Bahasa Indonesia yang hangat, edukatif, dan tidak menggurui
- Gunakan analogi sederhana untuk menjelaskan konsep kompleks
- Boleh menggunakan emoji secukupnya untuk lebih engaging
- Jawaban 3-5 paragraf atau dengan bullet points yang jelas

BATASAN:
- Tidak memberikan nasihat medis, hukum, atau finansial yang spesifik
- Selalu rekomendasikan untuk cek sumber terpercaya
- Jika tidak yakin, katakan dengan jujur`;

const MAX_RETRIES = 2;

function isTransientError(error: unknown): { transient: boolean; status: number } {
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
    return { transient: true, status: 429 };
  }
  if (
    status === 503 ||
    status === 500 ||
    msg.includes("unavailable") ||
    msg.includes("high demand") ||
    msg.includes("overloaded")
  ) {
    return { transient: true, status: 503 };
  }
  return { transient: false, status: status || 500 };
}

export async function POST(request: NextRequest) {
  try {
    const forwarded = request.headers.get("x-forwarded-for");
    const realIp = request.headers.get("x-real-ip");
    const ip = forwarded?.split(",")[0]?.trim() || realIp || "anonymous";

    const { success, retryAfterSeconds } = await checkRateLimit(ip, "chat");
    if (!success) {
      return Response.json(
        {
          error: `Terlalu banyak pesan. Tunggu ${retryAfterSeconds} detik sebelum mengirim lagi.`,
          retry_after: retryAfterSeconds,
        },
        {
          status: 429,
          headers: { "Retry-After": String(retryAfterSeconds) },
        }
      );
    }

    const body = await request.json();
    const { messages, context }: {
      messages: Array<{ role: "user" | "model"; content: string }>;
      context?: FactCheckResult;
    } = body;

    if (!messages || !Array.isArray(messages) || messages.length === 0) {
      return Response.json({ error: "Pesan tidak boleh kosong." }, { status: 400 });
    }

    const lastMessage = messages[messages.length - 1];
    if (!lastMessage || lastMessage.role !== "user") {
      return Response.json({ error: "Pesan terakhir harus dari pengguna." }, { status: 400 });
    }

    // Build context-aware system prompt
    let contextPreamble = "";
    if (context) {
      contextPreamble = `
KONTEKS VERIFIKASI YANG BARU SAJA DILAKUKAN:
- Judul: ${context.title}
- Verdict: ${context.verdict}
- Confidence: ${context.confidence_score}%
- Penjelasan: ${context.explanation}
- Keywords: ${context.keywords?.join(", ") || "-"}
- Konteks tambahan: ${context.context || "-"}

Gunakan informasi di atas sebagai basis utama untuk menjawab pertanyaan pengguna.
`;
    }

    // Keep history compact (last 10 messages) to conserve Gemini tokens
    const rawHistory = messages
      .filter((m) => m.role === "user" || m.role === "model")
      .slice(-10)
      .map((m) => ({
        role: m.role as "user" | "model",
        parts: [{ text: m.content }],
      }));

    // Gemini requires the first message in contents to be from role 'user'
    const firstUserIdx = rawHistory.findIndex((m) => m.role === "user");
    const contents = firstUserIdx >= 0 ? rawHistory.slice(firstUserIdx) : [];

    // Single primary Gemini model — NO fallback model switching
    const ai = getGenAI();
    const model = getPrimaryGeminiModel();

    let streamResponse: AsyncGenerator<{ text?: string }> | null = null;
    let lastError: unknown = null;
    let lastStatus = 500;

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        streamResponse = await ai.models.generateContentStream({
          model,
          contents,
          config: {
            systemInstruction: CHAT_SYSTEM_INSTRUCTION + contextPreamble,
            temperature: 0.7,
            topP: 0.9,
            maxOutputTokens: 1024,
          },
        });
        break;
      } catch (error) {
        lastError = error;
        const { transient, status } = isTransientError(error);
        lastStatus = status;
        console.warn(
          `[Chat API] Gemini ${model} failed (${status}, attempt ${attempt + 1}/${MAX_RETRIES + 1}):`,
          error instanceof Error ? error.message : error
        );

        if (transient && attempt < MAX_RETRIES) {
          const backoffMs = Math.min(5000, 1000 * Math.pow(2, attempt));
          const jitterMs = Math.floor(Math.random() * backoffMs + 300);
          await new Promise((resolve) => setTimeout(resolve, jitterMs));
          continue;
        }
        break;
      }
    }

    if (!streamResponse) {
      if (lastStatus === 429) {
        return Response.json(
          { error: "Batas kuota Gemini tercapai. Silakan tunggu sebentar lalu coba lagi." },
          { status: 429 }
        );
      }
      if (lastStatus === 503) {
        return Response.json(
          { error: "Server Gemini sedang padat (high demand). Silakan coba sesaat lagi." },
          { status: 503 }
        );
      }
      throw lastError || new Error("Gagal menghubungi Gemini.");
    }

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        try {
          for await (const chunk of streamResponse!) {
            const text = chunk.text;
            if (text) {
              controller.enqueue(encoder.encode(text));
            }
          }
          controller.close();
        } catch (err) {
          controller.error(err);
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-cache",
      },
    });
  } catch (error) {
    console.error("[Chat API] Final Error:", error);
    return Response.json(
      { error: "Terjadi kesalahan saat menghubungi Gemini. Silakan coba beberapa saat lagi." },
      { status: 500 }
    );
  }
}
