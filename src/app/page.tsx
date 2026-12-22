"use client";

import { useState, useRef, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { RotateCcw, Zap } from "lucide-react";
import toast from "react-hot-toast";
import Header from "@/components/layout/Header";
import Footer from "@/components/layout/Footer";
import StatsBar from "@/components/ui/StatsBar";
import InputTabs from "@/components/ui/InputTabs";
import AiErrorAlert from "@/components/ui/AiErrorAlert";
import type { SelectedImage } from "@/components/ui/UploadZone";
import ExampleCases from "@/components/ui/ExampleCases";
import VerdictCard from "@/components/ui/VerdictCard";
import VerdictReveal from "@/components/ui/VerdictReveal";
import BadgeNotification from "@/components/ui/BadgeNotification";
import { recordCheck, type Badge } from "@/lib/gamification";
import type { FactCheckResult, InputType } from "@/types";

interface AiErrorState {
  title: string;
  message: string;
  status?: number;
  retryAfter?: number;
}

class RequestError extends Error {
  title: string;
  status?: number;
  retryAfter?: number;

  constructor(title: string, message: string, status?: number, retryAfter?: number) {
    super(message);
    this.name = "RequestError";
    this.title = title;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

async function parseJsonSafe(response: Response): Promise<Record<string, unknown>> {
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    try {
      return (await response.json()) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return {};
}

function getAiErrorTitle(status?: number): string {
  if (status === 429) return "Batas Kuota Model AI Tercapai";
  if (status === 504) return "Waktu Proses Model AI Habis";
  if (status === 503) return "Server Model AI Sedang Sibuk";
  if (status === 400) return "Input Tidak Dapat Diproses";
  return "Gagal Cek & Menjalankan Model AI";
}

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<InputType>("text");
  const [inputText, setInputText] = useState("");
  const [uploadedImage, setUploadedImage] = useState<SelectedImage | null>(null);
  const [videoUrl, setVideoUrl] = useState("");
  const [uploadedVideo, setUploadedVideo] = useState<File | null>(null);
  const [mediaCaption, setMediaCaption] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [loadingStage, setLoadingStage] = useState("");
  const [result, setResult] = useState<FactCheckResult | null>(null);
  const [error, setError] = useState<AiErrorState | null>(null);
  const [newBadge, setNewBadge] = useState<Badge | null>(null);

  const resultRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const query = params.get("q");
      if (query) {
        setInputText(query);
      }
    }
  }, []);

  const handleExampleSelect = (text: string) => {
    setActiveTab("text");
    setInputText(text);
    setResult(null);
    setError(null);
  };

  const handleSubmit = async () => {
    if (activeTab === "text" && inputText.trim().length === 0) {
      toast.error("Masukkan teks untuk diverifikasi");
      return;
    }
    if (activeTab === "image" && !uploadedImage) {
      toast.error("Pilih atau paste gambar terlebih dahulu");
      return;
    }
    if (activeTab === "video" && !videoUrl.trim() && !uploadedVideo) {
      toast.error("Masukkan link video atau upload file video");
      return;
    }

    setIsLoading(true);
    setLoadingStage(
      activeTab === "video"
        ? uploadedVideo
          ? "Mengunggah video ke server AI"
          : "Mengambil metadata video"
        : activeTab === "image"
        ? "Mengekstrak teks & menganalisis keaslian"
        : "Memverifikasi klaim dengan pencarian fakta"
    );
    setResult(null);
    setError(null);

    try {
      let body: Record<string, unknown>;

      if (activeTab === "text") {
        body = { inputType: "text", content: inputText.trim() };
      } else if (activeTab === "image" && uploadedImage) {
        body = {
          inputType: "image",
          imageBase64: uploadedImage.base64,
          imageMimeType: uploadedImage.file.type,
          caption: mediaCaption.trim() || undefined,
        };
      } else if (activeTab === "video" && uploadedVideo) {
        // Upload large video first via multipart /api/upload -> Gemini Files API
        const formData = new FormData();
        formData.append("file", uploadedVideo);
        const uploadRes = await fetch("/api/upload", {
          method: "POST",
          body: formData,
        });
        const uploadData = await parseJsonSafe(uploadRes);
        if (!uploadRes.ok) {
          throw new RequestError(
            "Gagal Mengunggah Video ke Model AI",
            typeof uploadData.error === "string"
              ? uploadData.error
              : "Gagal mengunggah video ke server AI. Pastikan koneksi stabil dan ukuran file maks 50MB.",
            uploadRes.status
          );
        }
        setLoadingStage("Menganalisis visual, audio & klaim video");
        body = {
          inputType: "video",
          geminiFileUri: uploadData.fileUri,
          geminiFileMimeType: uploadData.mimeType,
          geminiFileName: uploadData.fileName,
          caption: mediaCaption.trim() || undefined,
        };
      } else {
        body = {
          inputType: "video",
          videoUrl: videoUrl.trim(),
          caption: mediaCaption.trim() || undefined,
        };
      }

      const response = await fetch("/api/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      const data = await parseJsonSafe(response);

      if (!response.ok) {
        const retryAfter =
          typeof data.retry_after === "number"
            ? data.retry_after
            : Number(response.headers.get("Retry-After")) || undefined;
        const message =
          typeof data.error === "string"
            ? data.error
            : response.status === 504
            ? "Proses verifikasi AI melebihi batas waktu. Coba lagi dengan konten yang lebih singkat."
            : "Terjadi kesalahan saat menjalankan model AI. Silakan coba lagi.";
        throw new RequestError(
          getAiErrorTitle(response.status),
          message,
          response.status,
          retryAfter
        );
      }

      if (!data.verdict) {
        throw new RequestError(
          "Respons Model AI Tidak Valid",
          "Model AI tidak mengembalikan hasil verifikasi yang lengkap. Silakan coba lagi.",
          502
        );
      }

      setResult(data as unknown as FactCheckResult);

      try {
        const { newBadges } = recordCheck();
        if (newBadges.length > 0) {
          setNewBadge(newBadges[0]);
        }
      } catch {
        // non-critical
      }

      setTimeout(() => {
        resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 400);
    } catch (err) {
      const nextError: AiErrorState =
        err instanceof RequestError
          ? {
              title: err.title,
              message: err.message,
              status: err.status,
              retryAfter: err.retryAfter,
            }
          : {
              title: "Gagal Cek & Menjalankan Model AI",
              message:
                err instanceof Error && err.message
                  ? err.message
                  : "Tidak dapat terhubung ke server AI. Periksa koneksi internet Anda lalu coba lagi.",
            };

      setError(nextError);
      toast.error(`${nextError.title}: ${nextError.message}`, {
        duration: 6000,
      });
      setTimeout(() => {
        errorRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 150);
    } finally {
      setIsLoading(false);
      setLoadingStage("");
    }
  };

  const handleReset = () => {
    setResult(null);
    setError(null);
    setInputText("");
    setUploadedImage(null);
    setVideoUrl("");
    setUploadedVideo(null);
    setMediaCaption("");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  return (
    <>
      <BadgeNotification badge={newBadge} onClose={() => setNewBadge(null)} />
      <Header />

      <main className="flex-1">
        <section className="relative overflow-hidden min-h-[90vh] flex flex-col justify-center w-full">
          <div className="absolute inset-0 noise-bg opacity-40 mix-blend-overlay" />
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-accent/10 via-background to-background" />

          <div
            className="absolute top-[-10%] left-1/2 -translate-x-1/2 w-[800px] h-[800px] rounded-full
                       bg-gradient-to-b from-accent/20 to-transparent blur-[120px] pointer-events-none"
          />
          <div
            className="absolute top-[20%] right-[-10%] w-[500px] h-[500px] rounded-full
                       bg-blue-600/10 blur-[120px] animate-pulse-slow pointer-events-none"
          />
          <div
            className="absolute top-[40%] left-[-10%] w-[400px] h-[400px] rounded-full
                       bg-purple-600/10 blur-[120px] animate-pulse-slow pointer-events-none"
            style={{ animationDelay: "2s" }}
          />

          <div className="relative w-full max-w-4xl mx-auto px-5 pt-32 sm:pt-40 pb-12 z-10 overflow-hidden">
            <motion.div
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.5, ease: "easeOut" }}
              className="flex justify-center mb-8"
            >
              <div className="relative group cursor-default">
                <div className="absolute inset-0 bg-gradient-to-r from-accent via-blue-500 to-purple-500 rounded-full blur-md opacity-30 group-hover:opacity-60 transition-opacity duration-500" />
                <div
                  className="relative flex items-center gap-2 px-4 py-2 rounded-full
                             bg-black/40 backdrop-blur-md border border-white/10 shadow-2xl"
                >
                  <span className="text-sm">🤖</span>
                  <span className="text-xs font-semibold text-white/90 tracking-wide">
                    Didukung oleh{" "}
                    <span className="text-transparent bg-clip-text bg-gradient-to-r from-blue-400 to-purple-400">
                      Gemini 3.5 Flash Lite
                    </span>
                  </span>
                  <span className="hidden sm:inline-flex items-center gap-1 text-xs font-bold text-accent border-l border-white/20 pl-2 ml-1">
                    <Zap className="w-3 h-3" /> Teks, Gambar & Video
                  </span>
                </div>
              </div>
            </motion.div>

            <motion.h1
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.1, duration: 0.6, ease: "easeOut" }}
              className="text-center font-jakarta font-black text-[2.25rem] sm:text-6xl md:text-7xl
                         leading-[1.15] tracking-tight text-white mb-6 drop-shadow-xl"
            >
              Jangan Biarkan Hoaks{" "}
              <span className="relative mt-1 sm:mt-2 inline-block">
                <span className="absolute -inset-2 bg-gradient-to-r from-accent via-blue-500 to-purple-500 blur-2xl opacity-20" />
                <span className="relative bg-gradient-to-r from-accent via-blue-400 to-purple-400 bg-clip-text text-transparent">
                  Menipu Anda.
                </span>
              </span>
            </motion.h1>

            <motion.p
              initial={{ opacity: 0, y: 15 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.2, duration: 0.6, ease: "easeOut" }}
              className="text-center text-base sm:text-xl text-text-muted leading-relaxed max-w-2xl mx-auto mb-10 px-2"
            >
              Periksa teks WhatsApp, screenshot gambar, atau video (YouTube, TikTok, IG, FB, X, maupun upload langsung) dengan verifikasi multi-tahap & pencarian fakta real-time.
              <span className="block mt-2 text-white/80 font-medium">Multi-Tahap • Grounded • Gratis</span>
            </motion.p>

            <motion.div
              initial={{ opacity: 0, y: 15 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.3, duration: 0.6, ease: "easeOut" }}
              className="mb-12 max-w-3xl mx-auto"
            >
              <StatsBar />
            </motion.div>

            <motion.div
              initial={{ opacity: 0, y: 30 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.4, duration: 0.7, ease: "easeOut" }}
              className="relative group mx-auto max-w-3xl"
            >
              <div className="absolute -inset-0.5 bg-gradient-to-b from-white/15 to-white/5 rounded-[2rem] blur-sm opacity-50 group-hover:opacity-100 transition duration-500" />
              <div className="relative bg-background/60 backdrop-blur-2xl rounded-[2rem] p-6 sm:p-8 border border-white/[0.08] shadow-[0_0_40px_rgba(0,0,0,0.5)] space-y-6">
                <InputTabs
                  activeTab={activeTab}
                  onTabChange={(tab) => {
                    setActiveTab(tab);
                    setError(null);
                  }}
                  inputText={inputText}
                  onTextChange={setInputText}
                  uploadedImage={uploadedImage}
                  onImageSelect={setUploadedImage}
                  videoUrl={videoUrl}
                  onVideoUrlChange={setVideoUrl}
                  uploadedVideo={uploadedVideo}
                  onVideoFileSelect={setUploadedVideo}
                  mediaCaption={mediaCaption}
                  onMediaCaptionChange={setMediaCaption}
                  isLoading={isLoading}
                  loadingStage={loadingStage}
                  onSubmit={handleSubmit}
                />

                <div ref={errorRef}>
                  <AnimatePresence>
                    {error && !isLoading && (
                      <AiErrorAlert
                        title={error.title}
                        message={error.message}
                        status={error.status}
                        retryAfter={error.retryAfter}
                        onRetry={handleSubmit}
                        onDismiss={() => setError(null)}
                      />
                    )}
                  </AnimatePresence>
                </div>

                {activeTab === "text" && (
                  <div className="pt-2">
                    <ExampleCases onSelect={handleExampleSelect} />
                  </div>
                )}
              </div>
            </motion.div>
          </div>

          {!isLoading && !result && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ delay: 1, duration: 1 }}
              className="absolute bottom-6 left-1/2 -translate-x-1/2 flex flex-col items-center gap-2 text-text-muted/50"
            >
              <span className="text-[10px] uppercase tracking-widest font-bold">Scroll</span>
              <div className="w-px h-8 bg-gradient-to-b from-text-muted/50 to-transparent" />
            </motion.div>
          )}
        </section>

        <div ref={resultRef} className="scroll-mt-20">
          <VerdictReveal isLoading={isLoading} result={result}>
            <div className="space-y-6">
              {result && <VerdictCard result={result} />}
              <div className="flex justify-center">
                <button
                  onClick={handleReset}
                  className="flex items-center gap-2 px-6 py-3 rounded-xl glass-strong
                             text-text-muted hover:text-text-primary transition-all group"
                >
                  <RotateCcw className="w-4 h-4 group-hover:rotate-[-45deg] transition-transform" />
                  Cek Konten Lain
                </button>
              </div>
            </div>
          </VerdictReveal>
        </div>
      </main>

      <Footer />
    </>
  );
}
