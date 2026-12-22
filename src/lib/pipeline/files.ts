import { getGenAI } from "./client";

/**
 * Upload a video buffer to Gemini Files API and wait until it becomes ACTIVE.
 * Supports large videos without hitting inline JSON limits.
 */
export async function uploadVideoToGeminiFiles(
  buffer: Buffer,
  mimeType: string,
  displayName?: string
): Promise<{ uri: string; mimeType: string; name: string }> {
  const ai = getGenAI();
  const blob = new Blob([new Uint8Array(buffer)], { type: mimeType });

  const uploaded = await ai.files.upload({
    file: blob,
    config: {
      mimeType,
      displayName: displayName || `antihoax-video-${Date.now()}`,
    },
  });

  if (!uploaded.name || !uploaded.uri) {
    throw new Error("Upload video ke Gemini Files API gagal.");
  }

  // Poll until file state is ACTIVE (max ~90s)
  let current = uploaded;
  const startTime = Date.now();
  while (current.state === "PROCESSING") {
    if (Date.now() - startTime > 90_000) {
      throw new Error("Pemrosesan video di server AI melebihi batas waktu.");
    }
    await new Promise((r) => setTimeout(r, 2500));
    current = await ai.files.get({ name: uploaded.name });
  }

  if (current.state === "FAILED") {
    throw new Error("Gemini gagal memproses file video tersebut.");
  }

  return {
    uri: current.uri || uploaded.uri,
    mimeType: current.mimeType || mimeType,
    name: current.name || uploaded.name,
  };
}

/** Best-effort cleanup of uploaded Gemini file after analysis */
export async function deleteGeminiFile(fileName: string): Promise<void> {
  try {
    const ai = getGenAI();
    await ai.files.delete({ name: fileName });
  } catch {
    // Non-critical cleanup
  }
}
