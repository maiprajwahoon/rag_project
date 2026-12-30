"use client";

interface StarLogoProps {
  className?: string;
}

/** Canonical solid four-point star mark matching web/app/icon.svg. */
export function StarLogo({ className = "h-5 w-5" }: StarLogoProps) {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M32.4 10.5C33.4 22.8 40.6 29.9 53.5 31.6C40.9 33.4 33.8 40.4 31.8 53.5C30.1 40.6 23.1 33.6 10.5 32.1C23.1 29.8 30.2 22.9 32.4 10.5Z"
        fill="currentColor"
      />
    </svg>
  );
}

export const PixelCatLogo = StarLogo;
