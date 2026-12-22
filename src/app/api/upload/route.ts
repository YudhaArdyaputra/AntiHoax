import { NextRequest } from "next/server";
import { uploadVideoToGeminiFiles } from "@/lib/pipeline/files";
import { isValidVideoType } from "@/lib/utils";

const MAX_VIDEO_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB

/**
 * Upload a video file via multipart/form-data to Gemini Files API.
 * Returns the file URI and metadata for use in /api/check.
 */
export async function POST(request: NextRequest) {
  try {
    const formData = await request.formData();
    const file = formData.get("file");

    if (!file || !(file instanceof File)) {
      return Response.json(
        { error: "File video tidak ditemukan." },
        { status: 400 }
      );
    }

    if (!isValidVideoType(file.type)) {
      return Response.json(
        { error: "Format video tidak didukung. Gunakan MP4, WEBM, MOV, AVI, atau MPEG." },
        { status: 400 }
      );
    }

    if (file.size > MAX_VIDEO_UPLOAD_BYTES) {
      return Response.json(
        { error: "Ukuran file video maksimal 50MB." },
        { status: 400 }
      );
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const uploaded = await uploadVideoToGeminiFiles(buffer, file.type, file.name);

    return Response.json(
      {
        fileUri: uploaded.uri,
        mimeType: uploaded.mimeType,
        fileName: uploaded.name,
        originalName: file.name,
        size: file.size,
      },
      { status: 200 }
    );
  } catch (error: unknown) {
    console.error("[Upload API] Error:", error);
    const message =
      error instanceof Error ? error.message : "Gagal mengunggah video ke server AI.";
    return Response.json({ error: message }, { status: 500 });
  }
}
