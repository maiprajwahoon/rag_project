"use client";

interface StarLogoProps {
  className?: string;
}

/** Simple, slightly hand-drawn four-point star mark for Starcite. */
export function StarLogo({ className = "h-5 w-5" }: StarLogoProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M12.2 2.4C12.7 7.9 15.8 11 21.5 11.8C15.9 12.7 12.8 15.8 11.9 21.6C11.1 15.9 8 12.8 2.5 12.1C8.1 11.1 11.2 8 12.2 2.4Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="currentColor"
        fillOpacity="0.14"
      />
    </svg>
  );
}

export const PixelCatLogo = StarLogo;
