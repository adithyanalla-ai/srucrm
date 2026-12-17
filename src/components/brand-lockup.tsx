import Image from "next/image";
import { PRODUCT } from "@/lib/brand";
import { cn } from "@/lib/utils";

/** Compact horizontal product lockup: "CRM  by  [Eject Solutions logo]" — all three vertically centred. */
export function BrandLockup({ size = "md", className }: { size?: "sm" | "md"; className?: string }) {
  const sm = size === "sm";
  return (
    <span role="img" aria-label={`${PRODUCT.name} ${PRODUCT.attribution}`} className={cn("inline-flex items-center", sm ? "gap-1.5" : "gap-2", className)}>
      <span aria-hidden className={cn("font-bold leading-none tracking-tight text-brand-charcoal", sm ? "text-[17px]" : "text-2xl")}>{PRODUCT.name}</span>
      <span aria-hidden className={cn("font-normal leading-none text-app-muted", sm ? "text-[11px]" : "text-sm")}>by</span>
      <Image src={PRODUCT.logo.src} alt="" aria-hidden width={PRODUCT.logo.width} height={PRODUCT.logo.height} className={cn("h-auto", sm ? "w-[62px]" : "w-[88px]")} priority />
    </span>
  );
}
