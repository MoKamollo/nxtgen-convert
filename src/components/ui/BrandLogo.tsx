"use client";
import Image from "next/image";
import { useSession } from "@/hooks/useSession";
import { cn } from "@/lib/utils";

/** One place for the logo files. Settings can point to other files for another brand. */
export const LOGO = {
  dark: { src: "/brand/logo-on-dark.png", width: 980, height: 235 },
  light: { src: "/brand/logo-on-light.png", width: 980, height: 231 },
  mark: { src: "/brand/mark.png", width: 256, height: 256 },
} as const;

/** The variant names the background the logo sits on. */
export function BrandLogo({ variant = "dark", src, alt, className }: { variant?: keyof typeof LOGO; src?: string; alt?: string; className?: string }) {
  const file = LOGO[variant];
  return <Image src={src || file.src} alt={alt || "NxtGen Convergence"} width={file.width} height={file.height} className={cn("object-contain", className)} priority />;
}

/** The logo for signed-in pages, read from settings. */
export function AppLogo({ variant = "dark", className }: { variant?: keyof typeof LOGO; className?: string }) {
  const { session } = useSession();
  const src = variant === "dark" ? session?.app?.logoOnDark : variant === "light" ? session?.app?.logoOnLight : undefined;
  return <BrandLogo variant={variant} src={src} alt={session?.app?.brandName} className={className} />;
}
