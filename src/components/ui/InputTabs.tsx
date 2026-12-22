"use client";

import { useRef, useEffect, useCallback, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { useDropzone } from "react-dropzone";
import {
  Search,
  Loader2,
  X,
  FileText,
  Image as ImageIcon,
  Video,
  Link2,
  Upload,
  AlertCircle,
} from "lucide-react";
import type { InputType } from "@/types";
import { detectVideoPlatform, isValidVideoType } from "@/lib/utils";
import UploadZone, { type SelectedImage } from "./UploadZone";

interface InputTabsProps {
  activeTab: InputType;
  onTabChange: (tab: InputType) => void;
  inputText: string;
  onTextChange: (text: string) => void;
  uploadedImage: SelectedImage | null;
  onImageSelect: (img: SelectedImage | null) => void;
  videoUrl: string;
  onVideoUrlChange: (url: string) => void;
  uploadedVideo: File | null;
  onVideoFileSelect: (file: File | null) => void;
  mediaCaption: string;
  onMediaCaptionChange: (caption: string) => void;
  isLoading: boolean;
  loadingStage?: string;
  onSubmit: () => void;
}

const TABS: Array<{ id: InputType; label: string; icon: typeof FileText }> = [
  { id: "text", label: "Teks", icon: FileText },
  { id: "image", label: "Gambar", icon: ImageIcon },
  { id: "video", label: "Video", icon: Video },
];

export default function InputTabs({
  activeTab,
  onTabChange,
  inputText,
  onTextChange,
  uploadedImage,
  onImageSelect,
  videoUrl,
  onVideoUrlChange,
  uploadedVideo,
  onVideoFileSelect,
  mediaCaption,
  onMediaCaptionChange,
  isLoading,
  loadingStage,
  onSubmit,
}: InputTabsProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [videoError, setVideoError] = useState<string | null>(null);
  const maxChars = 3000;

  useEffect(() => {
    const textarea = textareaRef.current;
    if (textarea) {
      textarea.style.height = "auto";
      textarea.style.height = Math.max(140, textarea.scrollHeight) + "px";
    }
  }, [inputText, activeTab]);

  const onVideoDrop = useCallback(
    (acceptedFiles: File[], rejectedFiles: unknown[]) => {
      setVideoError(null);
      if (rejectedFiles && (rejectedFiles as Array<unknown>).length > 0) {
        setVideoError("Format video tidak didukung atau ukuran melebihi 50MB.");
        return;
      }
      const file = acceptedFiles[0];
      if (!file) return;
      if (!isValidVideoType(file.type)) {
        setVideoError("Gunakan MP4, WEBM, MOV, AVI, atau MPEG.");
        return;
      }
      if (file.size > 50 * 1024 * 1024) {
        setVideoError("Ukuran video maksimal 50MB.");
        return;
      }
      onVideoUrlChange("");
      onVideoFileSelect(file);
    },
    [onVideoFileSelect, onVideoUrlChange]
  );

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop: onVideoDrop,
    accept: {
      "video/mp4": [],
      "video/webm": [],
      "video/quicktime": [],
      "video/x-msvideo": [],
      "video/mpeg": [],
    },
    maxSize: 50 * 1024 * 1024,
    multiple: false,
  });

  const detectedPlatform = videoUrl.trim() ? detectVideoPlatform(videoUrl.trim()) : null;

  const isSubmitDisabled =
    isLoading ||
    (activeTab === "text" && inputText.trim().length === 0) ||
    (activeTab === "image" && !uploadedImage) ||
    (activeTab === "video" && !videoUrl.trim() && !uploadedVideo);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !isSubmitDisabled) {
      e.preventDefault();
      onSubmit();
    }
  };

  return (
    <div className="space-y-4">
      {/* Tabs */}
      <div className="flex p-1 rounded-xl bg-surface/80 border border-border-subtle gap-1">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onTabChange(tab.id)}
              disabled={isLoading}
              className={`flex-1 flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg
                         text-xs sm:text-sm font-semibold transition-all
                         ${
                           active
                             ? "bg-accent text-white shadow-glow-sm"
                             : "text-text-muted hover:text-text-primary hover:bg-surface-2/60"
                         }`}
            >
              <Icon className="w-4 h-4" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      <AnimatePresence mode="wait">
        {activeTab === "text" && (
          <motion.div
            key="text"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.18 }}
            className="min-h-[160px] relative"
          >
            <textarea
              ref={textareaRef}
              value={inputText}
              onChange={(e) => {
                if (e.target.value.length <= maxChars) {
                  onTextChange(e.target.value);
                }
              }}
              onKeyDown={handleKeyDown}
              placeholder="Paste teks dari WhatsApp, forward-an, berita, atau status media sosial di sini..."
              className="w-full min-h-[140px] sm:min-h-[180px] p-4 pr-10 rounded-xl
                         bg-surface/80 border border-border-subtle text-text-primary text-base sm:text-lg
                         placeholder:text-text-muted/50 resize-none leading-relaxed
                         focus:outline-none focus:ring-2 focus:ring-accent/40 focus:border-accent/30
                         transition-all"
              id="input-text"
            />
            {inputText.length > 0 && (
              <button
                type="button"
                onClick={() => onTextChange("")}
                className="absolute top-3 right-3 p-1 rounded-md hover:bg-surface-2
                           text-text-muted hover:text-text-primary transition-all"
                aria-label="Hapus teks"
              >
                <X className="w-4 h-4" />
              </button>
            )}
            <div className="absolute bottom-3 right-3 text-[10px] text-text-muted/50">
              {inputText.length}/{maxChars}
            </div>
          </motion.div>
        )}

        {activeTab === "image" && (
          <motion.div
            key="image"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.18 }}
            className="space-y-3"
          >
            <UploadZone uploadedImage={uploadedImage} onImageSelect={onImageSelect} />
            <input
              type="text"
              value={mediaCaption}
              onChange={(e) => onMediaCaptionChange(e.target.value)}
              placeholder="Caption / konteks tambahan (opsional, meningkatkan akurasi)..."
              className="w-full px-4 py-2.5 rounded-xl bg-surface/80 border border-border-subtle
                         text-sm text-text-primary placeholder:text-text-muted/50
                         focus:outline-none focus:ring-2 focus:ring-accent/40"
            />
          </motion.div>
        )}

        {activeTab === "video" && (
          <motion.div
            key="video"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.18 }}
            className="space-y-3"
          >
            {/* Video URL input */}
            <div className="relative">
              <Link2 className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-text-muted" />
              <input
                type="url"
                value={videoUrl}
                onChange={(e) => {
                  onVideoUrlChange(e.target.value);
                  if (e.target.value.trim()) onVideoFileSelect(null);
                  setVideoError(null);
                }}
                placeholder="Paste link YouTube, TikTok, Instagram, Facebook, atau X..."
                className="w-full pl-10 pr-10 py-3 rounded-xl bg-surface/80 border border-border-subtle
                           text-sm text-text-primary placeholder:text-text-muted/50
                           focus:outline-none focus:ring-2 focus:ring-accent/40"
              />
              {videoUrl && (
                <button
                  type="button"
                  onClick={() => onVideoUrlChange("")}
                  className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded-md hover:bg-surface-2 text-text-muted"
                  aria-label="Hapus URL"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {detectedPlatform && (
              <p className="text-[11px] text-text-muted px-1">
                Platform terdeteksi:{" "}
                <span className="font-semibold text-accent uppercase">{detectedPlatform}</span>
                {detectedPlatform === "youtube"
                  ? " — video dapat dianalisis langsung secara visual & audio."
                  : " — metadata & thumbnail dianalisis otomatis (untuk akurasi penuh, upload file videonya di bawah)."}
              </p>
            )}

            <div className="flex items-center gap-3 text-[10px] text-text-muted/50 uppercase tracking-wider">
              <div className="flex-1 h-px bg-border-subtle" />
              <span>atau upload file video</span>
              <div className="flex-1 h-px bg-border-subtle" />
            </div>

            {/* Video upload dropzone */}
            {uploadedVideo ? (
              <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl border-2 border-fakta/30 bg-fakta/[0.04]">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Video className="w-4 h-4 text-fakta flex-shrink-0" />
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-text-primary truncate">
                      {uploadedVideo.name}
                    </p>
                    <p className="text-[11px] text-text-muted">
                      {(uploadedVideo.size / (1024 * 1024)).toFixed(1)} MB
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onVideoFileSelect(null)}
                  className="p-1.5 rounded-full hover:bg-hoaks/20 text-text-muted hover:text-hoaks transition-all"
                  aria-label="Hapus video"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <div
                {...getRootProps()}
                className={`rounded-2xl border-2 border-dashed p-6 flex flex-col items-center justify-center gap-2 cursor-pointer transition-all
                            ${
                              isDragActive
                                ? "border-accent bg-accent/[0.05]"
                                : "border-border-subtle bg-surface/50 hover:border-accent/50 hover:bg-surface-2/30"
                            }`}
              >
                <input {...getInputProps()} />
                <Upload className="w-5 h-5 text-text-muted" />
                <p className="text-xs sm:text-sm font-medium text-text-primary text-center">
                  Drag & drop video di sini atau klik untuk pilih
                </p>
                <p className="text-[11px] text-text-muted text-center">
                  MP4, WEBM, MOV — maks 50MB (via Gemini Files API)
                </p>
              </div>
            )}

            {videoError && (
              <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-hoaks/[0.06] border border-hoaks/20">
                <AlertCircle className="w-4 h-4 text-hoaks flex-shrink-0" />
                <p className="text-xs text-hoaks">{videoError}</p>
              </div>
            )}

            <input
              type="text"
              value={mediaCaption}
              onChange={(e) => onMediaCaptionChange(e.target.value)}
              placeholder="Caption / konteks tambahan video (opsional)..."
              className="w-full px-4 py-2.5 rounded-xl bg-surface/80 border border-border-subtle
                         text-sm text-text-primary placeholder:text-text-muted/50
                         focus:outline-none focus:ring-2 focus:ring-accent/40"
            />
          </motion.div>
        )}
      </AnimatePresence>

      {/* Submit button */}
      <motion.button
        type="button"
        onClick={onSubmit}
        disabled={isSubmitDisabled}
        whileHover={isSubmitDisabled ? {} : { scale: 1.01 }}
        whileTap={isSubmitDisabled ? {} : { scale: 0.98 }}
        className={`w-full flex items-center justify-center gap-2.5 py-4 px-6 rounded-xl
                   text-base sm:text-lg font-jakarta font-bold transition-all
                   ${
                     isSubmitDisabled
                       ? "bg-surface-2 text-text-muted/40 cursor-not-allowed border border-border-subtle"
                       : "bg-gradient-to-r from-accent to-blue-600 text-white shadow-glow-md hover:shadow-glow-lg border border-accent/30"
                   }`}
        id="submit-button"
      >
        {isLoading ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>{loadingStage || "Menganalisis konten (multi-tahap)"}</span>
            <span className="animate-pulse">...</span>
          </>
        ) : (
          <>
            <Search className="w-4 h-4" />
            {activeTab === "image"
              ? "Verifikasi Gambar"
              : activeTab === "video"
              ? "Verifikasi Video"
              : "Cek Sekarang"}
          </>
        )}
      </motion.button>

      {!isLoading && activeTab === "text" && (
        <p className="text-center text-[10px] text-text-muted/40">
          Tekan Ctrl+Enter untuk cek cepat
        </p>
      )}
    </div>
  );
}
