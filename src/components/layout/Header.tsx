"use client";

import { useState, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Activity, Users, Newspaper, Menu, X, Home } from "lucide-react";
import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { formatNumber } from "@/lib/utils";

const navLinks = [
  { href: "/", label: "Home", icon: Home, mobileOnly: false },
  { href: "/komunitas", label: "Komunitas", icon: Users, mobileOnly: true },
  { href: "/daily", label: "Daily", icon: Newspaper, mobileOnly: true },
  { href: "/history", label: "Riwayat", icon: Activity, mobileOnly: false },
];

export default function Header() {
  const [todayCount, setTodayCount] = useState<number | null>(null);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    fetch("/api/stats")
      .then((r) => r.json())
      .then((data) => setTodayCount(data.total_checks || 0))
      .catch(() => setTodayCount(0));
  }, []);

  // Close mobile menu on route change
  useEffect(() => {
    setIsMobileMenuOpen(false);
  }, [pathname]);

  return (
    <div className="fixed top-6 left-0 right-0 z-50 flex justify-center px-4 sm:px-6 pointer-events-none">
      <motion.header
        initial={{ y: -20, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ duration: 0.5 }}
        className={`pointer-events-auto w-full max-w-5xl border border-white/[0.08] shadow-2xl flex flex-col transition-all duration-300 ${
          isMobileMenuOpen ? "rounded-2xl" : "rounded-2xl md:rounded-full"
        }`}
        style={{
          background: "rgba(30, 41, 59, 0.7)",
          backdropFilter: "blur(20px)",
          WebkitBackdropFilter: "blur(20px)",
        }}
      >
        <div className="px-6 sm:px-8 h-20 flex items-center justify-between">
          {/* Logo */}
          <Link href="/" className="flex items-center gap-2.5 group">
            <div className="relative">
              <div className="absolute inset-0 bg-accent/20 rounded-lg blur-md group-hover:bg-accent/30 transition-colors" />
              <div className="relative w-12 h-12 flex items-center justify-center">
                <Image src="/logo.svg" alt="AntiHoax Logo" width={48} height={48} className="object-contain" />
              </div>
            </div>
            <span className="font-jakarta font-bold text-xl sm:text-2xl text-text-primary tracking-tight">
              Anti<span className="text-accent">Hoax</span>
            </span>
          </Link>

          {/* Desktop Nav */}
          <div className="hidden md:flex items-center gap-1">
            {navLinks
              .filter((link) => !link.mobileOnly)
              .map((link) => {
                const isActive = pathname === link.href;
                return (
                  <Link
                    key={link.href}
                    href={link.href}
                    className={`flex items-center gap-2 px-4 py-2 rounded-xl text-base font-medium transition-all
                      ${
                        isActive
                          ? "text-accent bg-accent/10"
                          : "text-text-muted hover:text-text-primary hover:bg-white/[0.03]"
                      }`}
                  >
                    <link.icon className="w-5 h-5" />
                    {link.label}
                  </Link>
                );
              })}

            {todayCount !== null && (
              <motion.div
                initial={{ scale: 0.8, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ delay: 0.3 }}
                className="flex items-center gap-2 px-4 py-2 rounded-full text-sm font-semibold
                           bg-accent/10 text-accent border border-accent/20 ml-3"
              >
                <span className="relative flex h-1.5 w-1.5">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-accent opacity-75" />
                  <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-accent" />
                </span>
                {formatNumber(todayCount)} dicek
              </motion.div>
            )}
          </div>

          {/* Mobile: Stats + Menu Button */}
          <div className="flex md:hidden items-center gap-2">
            {todayCount !== null && (
              <motion.div
                initial={{ scale: 0.8, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ delay: 0.3 }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold
                           bg-accent/10 text-accent border border-accent/20"
              >
                <span className="relative flex h-1.5 w-1.5">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-accent opacity-75" />
                  <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-accent" />
                </span>
                {formatNumber(todayCount)}
              </motion.div>
            )}

            <button
              onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
              className="p-2.5 rounded-xl text-text-muted hover:text-text-primary hover:bg-white/[0.05] transition-all"
              aria-label="Toggle menu"
            >
              {isMobileMenuOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
            </button>
          </div>
        </div>

        {/* Mobile Menu */}
        <AnimatePresence>
          {isMobileMenuOpen && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="md:hidden overflow-hidden border-t border-white/[0.06] rounded-b-2xl"
              style={{ background: "rgba(30, 41, 59, 0.95)" }}
            >
              <nav className="px-4 py-3 space-y-1">
                {navLinks.map((link) => {
                  const isActive = pathname === link.href;
                  return (
                    <Link
                      key={link.href}
                      href={link.href}
                      className={`flex items-center gap-3 px-4 py-3.5 rounded-xl text-base font-medium transition-all
                        ${
                          isActive
                            ? "text-accent bg-accent/10"
                            : "text-text-muted hover:text-text-primary hover:bg-white/[0.03]"
                        }`}
                    >
                      <link.icon className="w-5 h-5" />
                      {link.label}
                    </Link>
                  );
                })}
              </nav>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.header>
    </div>
  );
}
