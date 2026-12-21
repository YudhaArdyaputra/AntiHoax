"use client";

import { useRef, useEffect } from "react";
import { motion } from "framer-motion";
import { Search, Loader2, X } from "lucide-react";

interface InputTabsProps {
  inputText: string;
  onTextChange: (text: string) => void;
  isLoading: boolean;
  onSubmit: () => void;
}

export default function InputTabs({
  inputText,
  onTextChange,
  isLoading,
  onSubmit,
}: InputTabsProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const maxChars = 2000;

  // Auto-resize textarea
  useEffect(() => {
    const textarea = textareaRef.current;
    if (textarea) {
      textarea.style.height = "auto";
      textarea.style.height = Math.max(140, textarea.scrollHeight) + "px";
    }
  }, [inputText]);

  const isSubmitDisabled = isLoading || inputText.trim().length === 0;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !isSubmitDisabled) {
      e.preventDefault();
      onSubmit();
    }
  };

  return (
    <div className="space-y-4">
      {/* Text input */}
      <div className="min-h-[160px] relative">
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
      </div>

      {/* Submit button */}
      <motion.button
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
            <span>Sedang menganalisis konten</span>
            <span className="animate-pulse">...</span>
          </>
        ) : (
          <>
            <Search className="w-4 h-4" />
            Cek Sekarang
          </>
        )}
      </motion.button>

      {!isLoading && (
        <p className="text-center text-[10px] text-text-muted/40">
          Tekan Ctrl+Enter untuk cek cepat
        </p>
      )}
    </div>
  );
}
