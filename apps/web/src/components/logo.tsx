import logo from "@/assets/logo.png";
import { cn } from "@/lib/utils";

// White backing keeps the navy lettering readable in dark mode.
export function Logo({ className }: { className?: string }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={logo.src} alt="HPG" className={cn("h-8 w-auto rounded-md bg-white p-1", className)} />;
}
