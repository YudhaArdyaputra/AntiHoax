import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Komunitas — AntiHoax",
  description: "Laporkan hoaks, vote verdict AI, dan jadilah kontributor AntiHoax.",
};

export default function KomunitasLayout({ children }: { children: React.ReactNode }) {
  return children;
}
