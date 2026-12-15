import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Providers } from "@/components/providers";

export const metadata: Metadata = {
  title: { default: "SRU Admissions CRM", template: "%s · SRU Admissions CRM" },
  description: "Internal admissions lead management for Shri Rawatpura Sarkar University, Raipur — Admissions 2027.",
  robots: { index: false, follow: false },
  icons: { icon: "/brand/sru-logo.webp" },
};
export const viewport: Viewport = { themeColor: "#F58220", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en"><body><Providers>{children}</Providers></body></html>
  );
}
