"use client";

import { useEffect, useRef } from "react";
import { ChevronRight } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";

import { APP_NAME } from "@/lib/constants";
import { PRESS_TAP, REDUCED_FADE_TRANSITION, SPRING_GENTLE } from "@/lib/motion";
import type { SidebarWorkspace, ThemePreference } from "@/lib/types";

import { PixelCatLogo } from "./PixelCatLogo";
import { ThemeToggle } from "./ThemeToggle";

interface LandingHeroProps {
  onEnterWorkspace: (workspace?: SidebarWorkspace) => void;
  themePreference: ThemePreference;
  onCycleTheme: () => void;
}

export function LandingHero({
  onEnterWorkspace,
  themePreference,
  onCycleTheme,
}: LandingHeroProps) {
  const motionReduced = useReducedMotion();
  const prefersReduced =
    Boolean(motionReduced) ||
    (typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      Boolean(window.matchMedia("(prefers-reduced-motion: reduce)").matches));
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    if (prefersReduced) {
      vid.pause();
      return;
    }
    const playPromise = vid.play();
    if (playPromise && typeof playPromise.catch === "function") {
      playPromise.catch(() => {
        // Browser autoplay policy fallback; poster remains visible.
      });
    }
  }, [prefersReduced]);

  return (
    <div
      className="relative flex min-h-dvh w-full flex-col justify-between overflow-hidden"
      style={{
        backgroundColor: "var(--bg-video-paper)",
        color: "var(--text-primary)",
      }}
    >
      {/* Looping scanline cat background */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 overflow-hidden"
      >
        <div className="relative h-full w-full md:[mask-image:linear-gradient(to_right,transparent_0%,black_22%,black_100%)]">
          <video
            ref={videoRef}
            src="/videos/meow-cat-loop.mp4"
            poster="/videos/meow-cat-poster.png"
            autoPlay={!prefersReduced}
            loop
            muted
            playsInline
            preload="auto"
            className="h-full w-full object-cover object-[78%_55%] transition-[filter] duration-300 md:object-[86%_center] dark:invert-[0.925] dark:contrast-[1.06]"
          />
        </div>
        {/* Subtle scrim on mobile viewports so foreground copy stays readable */}
        <div
          className="absolute inset-0 md:hidden"
          style={{
            background:
              "linear-gradient(to top, color-mix(in srgb, var(--bg-video-paper) 92%, transparent) 12%, color-mix(in srgb, var(--bg-video-paper) 58%, transparent) 52%, color-mix(in srgb, var(--bg-video-paper) 34%, transparent) 100%)",
          }}
        />
      </div>

      {/* Minimal top bar */}
      <header className="relative z-10 mx-auto flex w-full max-w-[1360px] items-center justify-between px-6 py-5 sm:px-10 sm:py-7">
        <div className="flex items-center gap-3">
          <PixelCatLogo className="h-6 w-6" />
          <span className="font-pixel text-sm font-bold uppercase tracking-wider sm:text-base">
            {APP_NAME}
          </span>
        </div>

        <nav
          aria-label="Primary navigation"
          className="flex items-center gap-2 font-mono text-xs sm:gap-6 sm:text-[13px]"
        >
          <button
            type="button"
            onClick={() => onEnterWorkspace("uploads")}
            className="min-h-[44px] rounded-md px-2 opacity-75 transition hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--text-primary)]"
          >
            Workspace
          </button>
          <button
            type="button"
            onClick={() => onEnterWorkspace("study")}
            className="min-h-[44px] rounded-md px-2 opacity-75 transition hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--text-primary)]"
          >
            Study
          </button>
          <button
            type="button"
            onClick={() => onEnterWorkspace("fastapi")}
            className="hidden min-h-[44px] rounded-md px-2 opacity-75 transition hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--text-primary)] sm:inline-flex sm:items-center"
          >
            Demo
          </button>
          <ThemeToggle preference={themePreference} onCycle={onCycleTheme} compact />
        </nav>
      </header>

      {/* Main foreground editorial block */}
      <main className="relative z-10 mx-auto flex w-full max-w-[1360px] flex-1 items-end px-6 pb-14 pt-8 sm:items-center sm:px-10 sm:py-16">
        <motion.div
          initial={prefersReduced ? { opacity: 0 } : { opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={prefersReduced ? REDUCED_FADE_TRANSITION : SPRING_GENTLE}
          className="max-w-xl"
        >
          <h1 className="font-pixel text-[clamp(3.15rem,7.2vw,5.6rem)] font-bold uppercase leading-[0.94] tracking-[-0.02em]">
            <span className="block">MEOW</span>
            <span className="block">DOC</span>
          </h1>

          <p
            className="mt-7 max-w-[40ch] font-mono text-[13.5px] leading-[1.7] sm:text-[15px]"
            style={{ color: "var(--text-secondary)" }}
          >
            Upload your docs and notes. Ask anything and trace every sentence back
            to its source.
          </p>

          <div className="mt-9 flex flex-wrap items-center gap-5 font-mono text-[13px] font-medium">
            <motion.button
              type="button"
              whileHover={prefersReduced ? undefined : { y: -1 }}
              whileTap={prefersReduced ? undefined : PRESS_TAP}
              onClick={() => onEnterWorkspace("uploads")}
              className="inline-flex min-h-[46px] items-center justify-center rounded-[5px] bg-[#0e0f0e] px-6 text-[#edefec] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 dark:bg-[#edefec] dark:text-[#0e0f0e]"
            >
              Get Started
            </motion.button>

            <motion.button
              type="button"
              whileTap={prefersReduced ? undefined : PRESS_TAP}
              onClick={() => onEnterWorkspace("study")}
              className="group inline-flex min-h-[46px] items-center gap-1.5 rounded-md px-2 opacity-80 transition hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--text-primary)]"
            >
              <span>Open Study Mode</span>
              <ChevronRight
                className="h-4 w-4 transition-transform duration-200 group-hover:translate-x-0.5"
                aria-hidden="true"
              />
            </motion.button>
          </div>
        </motion.div>
      </main>

      {/* Bottom spacer for clean editorial balance */}
      <div className="relative z-10 h-4 sm:h-8" aria-hidden="true" />
    </div>
  );
}
