"use client";

interface PixelCatLogoProps {
  className?: string;
}

export function PixelCatLogo({ className = "h-5 w-5" }: PixelCatLogoProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      {/* Left & right pixel ears */}
      <rect x="3" y="3" width="4" height="4" fill="currentColor" />
      <rect x="17" y="3" width="4" height="4" fill="currentColor" />
      <rect x="3" y="7" width="6" height="3" fill="currentColor" />
      <rect x="15" y="7" width="6" height="3" fill="currentColor" />
      {/* Pixel face block with cutouts for eyes & nose */}
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M3 10H21V19H18V21H6V19H3V10ZM7 13H10V16H7V13ZM14 13H17V16H14V13ZM11 16H13V18H11V16Z"
        fill="currentColor"
      />
    </svg>
  );
}
