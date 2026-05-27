"use client";

import { useState, useRef, useCallback, useEffect } from "react";
import { motion } from "framer-motion";
import { Search, ImageIcon, Newspaper, AlertCircle, RotateCcw } from "lucide-react";
import toast from "react-hot-toast";
import Header from "@/components/layout/Header";
import Footer from "@/components/layout/Footer";
import StatsBar from "@/components/ui/StatsBar";
import InputTabs from "@/components/ui/InputTabs";
import ExampleCases from "@/components/ui/ExampleCases";
import VerdictCard from "@/components/ui/VerdictCard";
import VerdictReveal from "@/components/ui/VerdictReveal";
import BadgeNotification from "@/components/ui/BadgeNotification";
import { recordCheck, getUserProfile, type Badge } from "@/lib/gamification";
import { Map, Trophy, MessageCircle, ChevronRight, Zap, Users, BarChart2, Network, Brain, Dna, Chrome, Globe, Newspaper as NewspaperIcon } from "lucide-react";
import Link from "next/link";
import type { FactCheckResult } from "@/types";

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<"text" | "image" | "video">("text");
  const [inputText, setInputText] = useState("");
  const [uploadedImage, setUploadedImage] = useState<{
    file: File;
    base64: string;
    preview: string;
  } | null>(null);
  const [videoData, setVideoData] = useState<{
    type: "url" | "file";
    url?: string;
    file?: File;
    base64?: string;
    mimeType?: string;
    preview?: string;
  } | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [result, setResult] = useState<FactCheckResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newBadge, setNewBadge] = useState<Badge | null>(null);

  const resultRef = useRef<HTMLDivElement>(null);

  /** Sync user profile to leaderboard after a check */
  const syncToLeaderboard = useCallback(async () => {
    try {
      const profile = getUserProfile();
      await fetch("/api/leaderboard", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          anonymousId: profile.anonymousId,
          displayName: profile.displayName,
          totalChecks: profile.totalChecks,
          currentStreak: profile.currentStreak,
          longestStreak: profile.longestStreak,
          badges: profile.badges,
        }),
      });
    } catch {
      // Non-critical — don't block UX
    }
  }, []);

  useEffect(() => {
    // Handle extension query param ?q=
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
    // Validate
    if (activeTab === "text" && inputText.trim().length === 0) {
      toast.error("Masukkan teks untuk diverifikasi");
      return;
    }
    if (activeTab === "image" && !uploadedImage) {
      toast.error("Upload gambar untuk diverifikasi");
      return;
    }
    if (activeTab === "video" && !videoData) {
      toast.error("Masukkan link atau upload video untuk diverifikasi");
      return;
    }

    setIsLoading(true);
    setResult(null);
    setError(null);

    try {
      const body =
        activeTab === "text"
          ? { inputType: "text", content: inputText.trim() }
          : activeTab === "image"
          ? {
              inputType: "image",
              imageBase64: uploadedImage!.base64,
              imageMimeType: uploadedImage!.file.type,
            }
          : videoData?.type === "url"
          ? { inputType: "video", videoUrl: videoData.url }
          : {
              inputType: "video",
              videoBase64: videoData!.base64,
              videoMimeType: videoData!.mimeType,
            };

      const response = await fetch("/api/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Terjadi kesalahan saat memverifikasi.");
      }

      setResult(data as FactCheckResult);

      // Track gamification
      try {
        const { newBadges } = recordCheck();
        if (newBadges.length > 0) {
          // Show the first new badge (queue if multiple)
          setNewBadge(newBadges[0]);
        }
        // Sync to leaderboard in background
        syncToLeaderboard();
      } catch {
        // Gamification is non-critical
      }

      // Scroll to reveal after a short delay (animation plays first)
      setTimeout(() => {
        resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 400);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Terjadi kesalahan yang tidak terduga.";
      setError(message);
      toast.error(message);
    } finally {
      setIsLoading(false);
    }
  };

  const handleReset = () => {
    setResult(null);
    setError(null);
    setInputText("");
    setUploadedImage(null);
    setVideoData(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  return (
    <>
      {/* Badge unlock celebration */}
      <BadgeNotification badge={newBadge} onClose={() => setNewBadge(null)} />
      <Header />

      <main className="flex-1">
        {/* Hero Section */}
        <section className="relative overflow-hidden min-h-[90vh] flex flex-col justify-center w-full">
          {/* Enhanced Background Effects */}
          <div className="absolute inset-0 noise-bg opacity-40 mix-blend-overlay" />
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-accent/10 via-background to-background" />

          <div className="absolute top-[-10%] left-1/2 -translate-x-1/2 w-[800px] h-[800px] rounded-full
                         bg-gradient-to-b from-accent/20 to-transparent blur-[120px] pointer-events-none" />
          <div className="absolute top-[20%] right-[-10%] w-[500px] h-[500px] rounded-full
                         bg-blue-600/10 blur-[120px] animate-pulse-slow pointer-events-none" />
          <div className="absolute top-[40%] left-[-10%] w-[400px] h-[400px] rounded-full
                         bg-purple-600/10 blur-[120px] animate-pulse-slow pointer-events-none"
            style={{ animationDelay: "2s" }} />

          <div className="relative w-full max-w-4xl mx-auto px-5 pt-32 sm:pt-40 pb-12 z-10 overflow-hidden">
            {/* Premium Powered by badge */}
            <motion.div
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.5, ease: "easeOut" }}
              className="flex justify-center mb-8"
            >
              <div className="relative group cursor-default">
                <div className="absolute inset-0 bg-gradient-to-r from-accent via-blue-500 to-purple-500 rounded-full blur-md opacity-30 group-hover:opacity-60 transition-opacity duration-500"></div>
                <div className="relative flex items-center gap-2 px-4 py-2 rounded-full
                               bg-black/40 backdrop-blur-md border border-white/10 shadow-2xl">
                  <span className="text-sm">🤖</span>
                  <span className="text-xs font-semibold text-white/90 tracking-wide">
                    Powered by <span className="text-transparent bg-clip-text bg-gradient-to-r from-blue-400 to-purple-400">Gemini 2.0 Flash</span>
                  </span>
                  <span className="hidden sm:inline-flex items-center gap-1 text-xs font-bold text-accent border-l border-white/20 pl-2 ml-1">
                    <Zap className="w-3 h-3" /> Ultra-Fast
                  </span>
                </div>
              </div>
            </motion.div>

            {/* H1 - Massive & Bold */}
            <motion.h1
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.1, duration: 0.6, ease: "easeOut" }}
              className="text-center font-jakarta font-black text-[2.25rem] sm:text-6xl md:text-7xl
                         leading-[1.15] tracking-tight text-white mb-6 drop-shadow-xl"
            >
              Jangan Biarkan Hoaks{" "}
              <span className="relative mt-1 sm:mt-2 inline-block">
                <span className="absolute -inset-2 bg-gradient-to-r from-accent via-blue-500 to-purple-500 blur-2xl opacity-20"></span>
                <span className="relative bg-gradient-to-r from-accent via-blue-400 to-purple-400 bg-clip-text text-transparent">
                  Menipu Anda.
                </span>
              </span>
            </motion.h1>

            {/* Sub-heading */}
            <motion.p
              initial={{ opacity: 0, y: 15 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.2, duration: 0.6, ease: "easeOut" }}
              className="text-center text-base sm:text-xl text-text-muted leading-relaxed max-w-2xl mx-auto mb-10 px-2"
            >
              Unggah teks atau gambar dari WhatsApp, lalu biarkan AI menganalisis dan memeriksa kebenarannya secara real-time.
              <span className="block mt-2 text-white/80 font-medium">Instan • Akurat • Gratis</span>
            </motion.p>

            {/* Stats */}
            <motion.div
              initial={{ opacity: 0, y: 15 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.3, duration: 0.6, ease: "easeOut" }}
              className="mb-12 max-w-3xl mx-auto"
            >
              <StatsBar />
            </motion.div>

            {/* Main Card - Premium Glassmorphism */}
            <motion.div
              initial={{ opacity: 0, y: 30 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.4, duration: 0.7, ease: "easeOut" }}
              className="relative group mx-auto max-w-3xl"
            >
              <div className="absolute -inset-0.5 bg-gradient-to-b from-white/15 to-white/5 rounded-[2rem] blur-sm opacity-50 group-hover:opacity-100 transition duration-500"></div>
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
                  onImageChange={setUploadedImage}
                  videoData={videoData}
                  onVideoChange={setVideoData}
                  isLoading={isLoading}
                  onSubmit={handleSubmit}
                />

                <div className="pt-2">
                  <ExampleCases onSelect={handleExampleSelect} />
                </div>
              </div>
            </motion.div>
          </div>

          {/* Decorative scroll indicator */}
          {!isLoading && !result && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ delay: 1, duration: 1 }}
              className="absolute bottom-6 left-1/2 -translate-x-1/2 flex flex-col items-center gap-2 text-text-muted/50"
            >
              <span className="text-[10px] uppercase tracking-widest font-bold">Scroll</span>
              <div className="w-px h-8 bg-gradient-to-b from-text-muted/50 to-transparent"></div>
            </motion.div>
          )}
        </section>

        {/* ── VerdictReveal: handles loading scanner + dramatic reveal ── */}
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



        {/* Error Display */}
        {error && !isLoading && (
          <section className="max-w-2xl mx-auto px-4 pb-8">
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              className="rounded-2xl p-5 verdict-hoaks space-y-3"
            >
              <div className="flex items-center gap-3">
                <AlertCircle className="w-5 h-5 text-hoaks" />
                <p className="text-sm font-medium text-hoaks">Terjadi Kesalahan</p>
              </div>
              <p className="text-sm text-text-muted">{error}</p>
              <button
                onClick={handleSubmit}
                className="text-sm text-accent hover:underline underline-offset-2"
              >
                Coba lagi →
              </button>
            </motion.div>
          </section>
        )}

        {/* Removed duplicate Features Section, since we have Eksplorasi AntiHoax */}
      </main>

      <Footer />
    </>
  );
}
