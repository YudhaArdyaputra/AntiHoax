"use client";

import { motion } from "framer-motion";
import { AlertTriangle, RotateCcw, X } from "lucide-react";

export interface AiErrorAlertProps {
  title?: string;
  message: string;
  status?: number;
  retryAfter?: number;
  onRetry?: () => void;
  onDismiss?: () => void;
  compact?: boolean;
}

export default function AiErrorAlert({
  title = "Gagal Menjalankan Model AI",
  message,
  status,
  retryAfter,
  onRetry,
  onDismiss,
  compact = false,
}: AiErrorAlertProps) {
  return (
    <motion.div
      role="alert"
      aria-live="assertive"
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      transition={{ duration: 0.2 }}
      className={`rounded-2xl verdict-hoaks border border-hoaks/40 shadow-lg ${
        compact ? "p-3.5" : "p-4 sm:p-5"
      }`}
    >
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl bg-hoaks/15 text-hoaks">
          <AlertTriangle className="h-4 w-4" />
        </div>

        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <p className={`${compact ? "text-xs" : "text-sm"} font-semibold text-hoaks`}>
              {title}
            </p>
            {status ? (
              <span className="rounded-md bg-hoaks/15 px-1.5 py-0.5 text-[10px] font-mono font-medium text-hoaks/90">
                HTTP {status}
              </span>
            ) : null}
          </div>

          <p className={`${compact ? "text-xs" : "text-sm"} leading-relaxed text-text-primary/85`}>
            {message}
          </p>

          {retryAfter && retryAfter > 0 ? (
            <p className="text-[11px] text-text-muted">
              Disarankan menunggu sekitar {retryAfter} detik sebelum mencoba lagi.
            </p>
          ) : null}

          {onRetry ? (
            <div className="pt-1.5">
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex items-center gap-1.5 rounded-lg border border-hoaks/30 bg-hoaks/15 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-hoaks/25"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Coba Lagi
              </button>
            </div>
          ) : null}
        </div>

        {onDismiss ? (
          <button
            type="button"
            onClick={onDismiss}
            className="flex-shrink-0 rounded-lg p-1 text-text-muted transition-colors hover:bg-white/[0.06] hover:text-text-primary"
            aria-label="Tutup peringatan"
          >
            <X className="h-4 w-4" />
          </button>
        ) : null}
      </div>
    </motion.div>
  );
}
