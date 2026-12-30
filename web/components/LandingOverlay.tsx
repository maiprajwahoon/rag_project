"use client";

import Image from "next/image";
import { useRef } from "react";
import { ArrowRight } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";

import type { HealthStatus } from "@/hooks/useHealth";
import { ACCEPTED_MIME_STRING } from "@/lib/constants";
import { REDUCED_FADE_TRANSITION, SPRING_GENTLE } from "@/lib/motion";

import { BrandMark } from "./BrandMark";

interface LandingOverlayProps {
  hasDocuments: boolean;
  documentCount: number;
  healthStatus: HealthStatus;
  onEnterWorkspace: () => void;
  onUploadAndEnter: (files: FileList | File[]) => void;
}

export function LandingOverlay({
  hasDocuments,
  documentCount,
  onEnterWorkspace,
  onUploadAndEnter,
}: LandingOverlayProps) {
  const reduced = Boolean(useReducedMotion());
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const transition = reduced ? REDUCED_FADE_TRANSITION : SPRING_GENTLE;

  return (
    <motion.div
      key="landing-overlay"
      data-testid="landing-overlay"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={transition}
      className="relative z-20 flex min-h-dvh w-full flex-col lg:h-dvh lg:overflow-hidden"
      style={{
        backgroundColor: "var(--bg-canvas)",
        color: "var(--text-primary)",
      }}
    >
      {/* Shared minimal editorial header */}
      <header className="ed-header shrink-0 px-4 py-2 lg:px-8">
        <div className="mx-auto flex h-12 w-full max-w-[1280px] items-center justify-between gap-4">
          <BrandMark />
          <button
            type="button"
            onClick={onEnterWorkspace}
            className="ed-btn-secondary"
          >
            <span>Open app</span>
          </button>
        </div>
      </header>

      {/* Main split fitting cleanly on a 1366x768 laptop screen */}
      <main className="mx-auto flex w-full max-w-[1280px] flex-1 items-center px-4 py-6 lg:px-8 lg:py-8">
        <div className="grid w-full grid-cols-1 items-center gap-8 lg:grid-cols-12 lg:gap-12">
          <div className="flex flex-col items-start text-left lg:col-span-5">
            <h1
              className="font-heading text-[32px] font-normal leading-[1.08] tracking-[-0.02em] lg:text-[56px]"
              style={{ color: "var(--text-primary)" }}
            >
              Ask your documents. See the source.
            </h1>

            <p
              className="mt-4 max-w-[460px] text-[16px] leading-[1.6]"
              style={{ color: "var(--text-secondary)" }}
            >
              Upload PDF, Word, Markdown, or text files, get cited answers, and inspect
              each supporting passage inside the 3D document map.
            </p>

            <div className="mt-6 flex flex-wrap items-center gap-6">
              <button
                type="button"
                data-testid="enter-galaxy-cta"
                onClick={onEnterWorkspace}
                className="ed-btn-primary"
              >
                <span>
                  {hasDocuments ? `Open app (${documentCount})` : "Open app"}
                </span>
                <ArrowRight className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[40px] px-2 text-[14px] font-medium underline underline-offset-4 transition-colors hover:text-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                style={{ color: "var(--text-primary)" }}
              >
                Upload documents
              </button>

              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept={ACCEPTED_MIME_STRING}
                className="sr-only"
                aria-label="Upload documents from landing page"
                onChange={(e) => {
                  if (e.target.files && e.target.files.length > 0) {
                    onUploadAndEnter(e.target.files);
                    e.target.value = "";
                  }
                }}
              />
            </div>
          </div>

          <div className="lg:col-span-7">
            <div className="ed-card overflow-hidden p-2">
              <Image
                src="/images/workspace-preview.png"
                alt="Meow Doc workspace with document list, 3D source map, and cited answer panel"
                width={1366}
                height={768}
                priority
                className="block h-auto w-full rounded-[8px] object-cover"
                style={{ border: "1px solid var(--border-hairline)" }}
              />
            </div>
          </div>
        </div>
      </main>
    </motion.div>
  );
}
