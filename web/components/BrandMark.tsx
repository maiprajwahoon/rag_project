"use client";

import { APP_NAME } from "@/lib/constants";

import { StarLogo } from "./PixelCatLogo";

interface BrandMarkProps {
  onClick?: () => void;
  title?: string;
}

export function BrandMark({ onClick, title }: BrandMarkProps) {
  const inner = (
    <>
      <span
        className="inline-flex h-8 w-8 items-center justify-center rounded-[10px] border"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-hairline)",
          color: "var(--text-primary)",
        }}
      >
        <StarLogo className="h-5 w-5" />
      </span>
      <span
        className="text-[20px] font-medium tracking-[-0.02em]"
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
      className="inline-flex items-center gap-2 rounded-[10px] text-left transition-[opacity,transform] duration-150 ease-out hover:opacity-85 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text-primary)]"
    >
      {inner}
    </button>
  );
}
