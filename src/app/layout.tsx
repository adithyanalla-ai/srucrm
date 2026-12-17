import type { Metadata, Viewport } from "next";
import "./globals.css";
import { PRODUCT } from "@/lib/brand";
import { Providers } from "@/components/providers";

export const metadata: Metadata = {
  title: { default: PRODUCT.name, template: `%s · ${PRODUCT.name}` },
  description: PRODUCT.description,
  robots: { index: false, follow: false },
  icons: { icon: PRODUCT.favicon, apple: PRODUCT.favicon },
};
export const viewport: Viewport = { themeColor: PRODUCT.colors.yellow, width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en"><body><Providers>{children}</Providers></body></html>
  );
}
