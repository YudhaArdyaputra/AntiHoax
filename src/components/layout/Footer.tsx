import Image from "next/image";

export default function Footer() {
  return (
    <footer className="mt-20 sm:mt-32 border-t border-white/[0.06] bg-bg relative overflow-hidden">
      {/* Decorative top gradient line */}
      <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[80%] max-w-2xl h-px bg-gradient-to-r from-transparent via-accent/40 to-transparent"></div>
      
      <div className="max-w-3xl mx-auto px-6 py-10 sm:py-16 flex flex-col items-center text-center">
        
        {/* Brand */}
        <div className="flex items-center justify-center gap-3 mb-6">
          <div className="w-10 h-10 flex items-center justify-center">
            <Image src="/logo.svg" alt="AntiHoax Logo" width={40} height={40} className="object-contain" />
          </div>
          <span className="font-jakarta font-bold text-2xl text-text-primary tracking-tight">
            Anti<span className="text-accent">Hoax</span>
          </span>
        </div>
        
        <p className="text-base text-text-muted leading-relaxed max-w-lg mb-8">
          Platform modern dan profesional untuk menganalisis misinformasi dan berita palsu di ruang digital secara real-time.
        </p>

        {/* Tech Stack */}
        <div className="flex flex-wrap justify-center gap-3 mb-10">
          {[
            "Gemini 2.0 Flash",
            "Next.js 14",
            "Tailwind CSS",
            "Supabase",
          ].map((tech) => (
            <span
              key={tech}
              className="inline-flex items-center px-4 py-2 rounded-full text-xs font-semibold tracking-wide
                         bg-surface text-text-muted border border-border-subtle shadow-sm"
            >
              {tech}
            </span>
          ))}
        </div>

        {/* Bottom */}
        <div className="w-full flex flex-col items-center gap-4 pt-6 border-t border-white/[0.04]">
          <p className="text-xs text-text-muted/60 max-w-2xl leading-relaxed">
            Sistem ini menggunakan kecerdasan buatan. Kami menganjurkan Anda untuk selalu memverifikasi informasi krusial dengan sumber berita yang kredibel.
          </p>
          <p className="text-sm font-medium text-text-muted/80">
            © {new Date().getFullYear()} AntiHoax. All rights reserved.
          </p>
          <p className="text-xs font-medium text-text-muted/60 mt-[-8px]">
            Dibuat oleh <span className="text-accent/80 font-semibold">Gede Yudha Ardyaputra</span>
          </p>
        </div>
      </div>
    </footer>
  );
}
