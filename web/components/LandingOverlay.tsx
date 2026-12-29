"use client";

import { useRef } from "react";
import { ArrowRight, Sparkles, Upload } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";

import type { HealthStatus } from "@/hooks/useHealth";
import { ACCEPTED_MIME_STRING, APP_NAME } from "@/lib/constants";
import {
  PRESS_TAP,
  REDUCED_FADE_TRANSITION,
  SPRING_GENTLE,
} from "@/lib/motion";

import { PixelCatLogo } from "./PixelCatLogo";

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
  healthStatus,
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
      initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 1.01 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.985 }}
      transition={transition}
      className="relative z-20 flex h-dvh w-full flex-col justify-between overflow-y-auto overflow-x-hidden px-5 py-4 text-white sm:px-8 sm:py-6 lg:px-12"
    >
      {/* Top minimal glass header */}
      <header className="mx-auto flex w-full max-w-6xl shrink-0 items-center justify-between gap-4">
        <div className="inline-flex items-center gap-2.5 rounded-full border border-white/14 bg-black/60 px-3 py-1.5 backdrop-blur-md">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-[#f5f3ef] text-[#0b0c0e]">
            <PixelCatLogo className="h-3.5 w-3.5" />
          </span>
          <span className="font-mono text-xs font-semibold uppercase tracking-[0.14em] text-zinc-100">
            {APP_NAME}
          </span>
        </div>

        <div className="flex items-center gap-2.5">
          <div className="hidden items-center gap-2 rounded-full border border-white/14 bg-black/60 px-3 py-1.5 text-[11px] font-medium text-zinc-300 backdrop-blur-md sm:inline-flex">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                healthStatus === "online"
                  ? "bg-emerald-400"
                  : healthStatus === "checking"
                    ? "bg-amber-400"
                    : "bg-rose-400"
              }`}
            />
            <span>
              {healthStatus === "online"
                ? "Engine online"
                : healthStatus === "checking"
                  ? "Connecting"
                  : "Offline"}
            </span>
          </div>

          <motion.button
            type="button"
            whileTap={reduced ? undefined : PRESS_TAP}
            onClick={onEnterWorkspace}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-white/20 bg-black/65 px-4 py-1.5 text-xs font-medium text-zinc-100 backdrop-blur-md transition hover:border-white/40 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
          >
            <span>{hasDocuments ? `Resume (${documentCount})` : "Open Galaxy"}</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </motion.button>
        </div>
      </header>

      {/* Open sky window so the central golden flare shines unobstructed */}
      <div className="pointer-events-none flex-1 min-h-[140px] sm:min-h-[260px]" />

      {/* Crisp high-contrast bottom cosmic focal stage */}
      <main className="mx-auto flex w-full max-w-4xl shrink-0 flex-col items-center pb-1 text-center">
        <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-amber-200/30 bg-black/80 px-3.5 py-1 text-[11px] font-medium tracking-[0.1em] text-amber-100 uppercase backdrop-blur-md">
          <Sparkles className="h-3 w-3 text-amber-300" aria-hidden="true" />
          <span>Spatial RAG · Private Document Galaxy</span>
        </div>

        <h1 className="max-w-3xl text-3xl font-semibold tracking-[-0.04em] sm:text-5xl lg:text-[3.4rem] lg:leading-[1.05]">
          <span
            className="text-white"
            style={{
              textShadow: "0 4px 28px rgba(0, 0, 0, 0.95)",
            }}
          >
            Every document chunk,{" "}
          </span>
          <span
            className="text-[#FDE68A]"
            style={{
              textShadow: "0 4px 28px rgba(0, 0, 0, 0.95)",
            }}
          >
            lit at its exact source.
          </span>
        </h1>

        <p
          className="mt-3 max-w-xl text-sm leading-relaxed text-zinc-200 sm:text-[15px]"
          style={{
            textShadow: "0 2px 20px rgba(0, 0, 0, 0.95)",
          }}
        >
          Upload PDF, DOCX, TXT, or Markdown. Ask in natural language, fly directly to
          the supporting stars in 3D space, and verify claims on highlighted original
          pages.
        </p>

        <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
          <motion.button
            type="button"
            data-testid="enter-galaxy-cta"
            whileTap={reduced ? undefined : PRESS_TAP}
            onClick={onEnterWorkspace}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-full bg-white px-6 py-2 text-sm font-semibold text-zinc-950 shadow-[0_0_40px_rgba(253,186,116,0.3)] transition hover:bg-amber-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 focus-visible:ring-offset-2 focus-visible:ring-offset-black"
          >
            <span>{hasDocuments ? "Enter Idea Galaxy" : "Launch Idea Galaxy"}</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </motion.button>

          <motion.button
            type="button"
            whileTap={reduced ? undefined : PRESS_TAP}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-full border border-white/25 bg-black/75 px-5 py-2 text-sm font-medium text-white backdrop-blur-md transition hover:border-white/45 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
          >
            <Upload className="h-4 w-4 text-amber-200" aria-hidden="true" />
            <span>Upload documents</span>
          </motion.button>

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

        {/* Clean architectural bottom specs bar */}
        <div className="mt-6 grid w-full max-w-3xl grid-cols-1 divide-y divide-white/10 rounded-2xl border border-white/14 bg-black/72 text-left backdrop-blur-md sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          <div className="px-4 py-2.5">
            <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-amber-300">
              01 · Pure PCA Space
            </p>
            <p className="mt-0.5 text-xs font-medium text-zinc-100">
              1 chunk = 1 star anchored by real embedding coordinates
            </p>
          </div>
          <div className="px-4 py-2.5">
            <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-amber-300">
              02 · Grounded RAG
            </p>
            <p className="mt-0.5 text-xs font-medium text-zinc-100">
              Hybrid Vector + BM25 RRF with zero ungrounded lighting
            </p>
          </div>
          <div className="px-4 py-2.5">
            <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-amber-300">
              03 · One-Click Source
            </p>
            <p className="mt-0.5 text-xs font-medium text-zinc-100">
              Instant PDF page jump with exact sentence highlights
            </p>
          </div>
        </div>
      </main>
    </motion.div>
  );
}
