import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        // Eject CRM product palette (src/lib/brand.ts). "accent" is a darker golden for TEXT on white (yellow itself is for fills).
        brand: { yellow: "#FFC914", "yellow-deep": "#E6B000", accent: "#8A6400", cream: "#FFF5D6", ivory: "#FAF9F6", charcoal: "#171717" },
        // University workspace palette — used only for university-branded content, never for the CRM chrome.
        uni: { orange: "#F58220", red: "#C92026", gold: "#FFB52E", ivory: "#FFFBF5", charcoal: "#171D2B" },
        app: { bg: "#FAF9F6", muted: "#667085", border: "#E7E5DF" },
        ok: "#16A34A",
        warn: "#D97706",
        info: "#2563EB",
        danger: "#DC2626",
      },
      fontFamily: { sans: ["Poppins", "ui-sans-serif", "system-ui", "sans-serif"], uni: ["Montserrat Variable", "Montserrat", "sans-serif"] },
      backgroundImage: { "brand-gradient": "linear-gradient(#FFC914, #FFC914)" },
      boxShadow: { card: "0 1px 2px rgba(16,24,40,.04), 0 1px 3px rgba(16,24,40,.06)" },
      keyframes: {
        shimmer: { "100%": { transform: "translateX(100%)" } },
        slidein: { from: { transform: "translateX(100%)" }, to: { transform: "translateX(0)" } },
        fadein: { from: { opacity: "0" }, to: { opacity: "1" } },
        slideinleft: { from: { transform: "translateX(-100%)" }, to: { transform: "translateX(0)" } },
      },
      animation: { slidein: "slidein .2s ease-out", "slidein-left": "slideinleft .2s ease-out", fadein: ".15s ease-out" },
    },
  },
  plugins: [],
};
export default config;
