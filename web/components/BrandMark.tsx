"use client";

import { APP_NAME } from "@/lib/constants";

import { PixelCatLogo } from "./PixelCatLogo";

interface BrandMarkProps {
  onClick?: () => void;
  title?: string;
}

export function BrandMark({ onClick, title }: BrandMarkProps) {
  const inner = (
    <>
      <span
        className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] border"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-hairline)",
          color: "var(--text-primary)",
        }}
      >
        <PixelCatLogo className="h-4 w-4" />
      </span>
      <span
        className="font-heading text-[20px] font-medium tracking-[-0.01em]"
        style={{ color: "var(--text-primary)" }}
      >
        {APP_NAME}
      </span>
    </>
  );

  if (!onClick) {
    return <span className="inline-flex items-center gap-2">{inner}</span>;
  }

  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className="inline-flex items-center gap-2 rounded-[8px] text-left transition-opacity hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
    >
      {inner}
    </button>
  );
}
