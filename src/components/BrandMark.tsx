import { IconFish } from "@/components/icons";
import { logoTileText } from "@/lib/logo";
import type { Facility } from "@/types";

// The facility brand tile: uploaded logo image → monogram from `logoText` →
// app fish glyph. Shared by the top bar, the home hero and the settings
// preview so all three always show the exact same thing.

const SIZES = {
  sm: "h-9 w-9 rounded-xl text-[11px]",
  md: "h-12 w-12 rounded-2xl text-sm",
  lg: "h-16 w-16 rounded-2xl text-lg",
} as const;

export default function BrandMark({
  facility, size = "sm", className = "",
}: { facility: Facility | null | undefined; size?: keyof typeof SIZES; className?: string }) {
  const logo = facility?.logoDataUrl;
  const mono = logoTileText(facility?.logoText, facility?.name);

  if (logo) {
    return (
      <span
        className={`flex shrink-0 items-center justify-center overflow-hidden bg-white ring-1 ring-slate-200/70 dark:bg-slate-900 dark:ring-slate-700/60 ${SIZES[size]} ${className}`}
      >
        {/* Data URL stored locally in IndexedDB — no network, works offline. */}
        <img src={logo} alt={facility?.name ?? ""} className="h-full w-full object-contain" draggable={false} />
      </span>
    );
  }

  if (mono) {
    return (
      <span
        aria-hidden
        className={`flex shrink-0 items-center justify-center bg-gradient-to-br from-teal-500 to-teal-700 font-bold text-white shadow-sm shadow-teal-900/30 ${SIZES[size]} ${className}`}
      >
        {mono}
      </span>
    );
  }

  return (
    <span
      aria-hidden
      className={`flex shrink-0 items-center justify-center bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm shadow-teal-900/30 ${SIZES[size]} ${className}`}
    >
      <IconFish size={size === "sm" ? 20 : size === "md" ? 24 : 30} />
    </span>
  );
}
