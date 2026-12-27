"use client";

import { useEffect, useRef, useState } from "react";
import { useReducedMotion } from "motion/react";

const VIDEO_PATH = "/videos/meow-cat-loop.mp4";

interface CatVideoBackdropProps {
  dimmed?: boolean;
}

export function CatVideoBackdrop({ dimmed = false }: CatVideoBackdropProps) {
  const motionReduced = useReducedMotion();
  const prefersReduced =
    Boolean(motionReduced) ||
    (typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      Boolean(window.matchMedia("(prefers-reduced-motion: reduce)").matches));
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [blobSrc, setBlobSrc] = useState<string | null>(null);

  // Cache the loop video in RAM as an Object URL so replays never hitch on HTTP range seeks.
  useEffect(() => {
    if (prefersReduced || typeof fetch !== "function" || typeof URL.createObjectURL !== "function") {
      return;
    }
    let active = true;
    let createdUrl: string | null = null;
    const controller = new AbortController();

    fetch(VIDEO_PATH, { signal: controller.signal })
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (!active || !blob) return;
        createdUrl = URL.createObjectURL(blob);
        setBlobSrc(createdUrl);
      })
      .catch(() => {
        // Keep streaming direct URL cleanly if prefetch is aborted or unavailable.
      });

    return () => {
      active = false;
      controller.abort();
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [prefersReduced]);

  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    if (prefersReduced) {
      vid.pause();
      return;
    }
    const targetSrc = blobSrc ?? VIDEO_PATH;
    if (vid.getAttribute("data-active-src") !== targetSrc) {
      const resumeAt = Number.isFinite(vid.currentTime) ? vid.currentTime : 0;
      vid.setAttribute("data-active-src", targetSrc);
      vid.src = targetSrc;
      if (resumeAt > 0.05) {
        const restore = () => {
          vid.currentTime = resumeAt;
          vid.removeEventListener("loadedmetadata", restore);
        };
        vid.addEventListener("loadedmetadata", restore);
      }
    }
    const playPromise = vid.play();
    if (playPromise && typeof playPromise.catch === "function") {
      playPromise.catch(() => {
        // Browser autoplay policy fallback; poster remains visible.
      });
    }
  }, [prefersReduced, blobSrc]);

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
      style={{ backgroundColor: "#edefec" }}
    >
      <div
        className={`relative h-full w-full transition-[transform,filter,opacity] duration-700 ease-out md:[mask-image:linear-gradient(to_right,transparent_0%,black_18%,black_100%)] ${
          dimmed ? "scale-[1.04] blur-[22px]" : "scale-100 blur-0"
        }`}
      >
        <video
          ref={videoRef}
          src={VIDEO_PATH}
          poster="/videos/meow-cat-poster.png"
          autoPlay={!prefersReduced}
          loop
          muted
          playsInline
          preload="auto"
          className="h-full w-full object-contain object-bottom md:object-right"
        />
      </div>

      {/* Frosted diffusion veil when workspace is open so moving light/shadow never clashes with text */}
      <div
        className={`absolute inset-0 transition-opacity duration-500 ${
          dimmed
            ? "bg-[#edefec]/68 opacity-100 dark:bg-[#0d0e12]/88"
            : "pointer-events-none opacity-0"
        }`}
      />

      {/* Subtle bottom-left scrim on narrow mobile screens for crisp readability on hero */}
      {!dimmed && (
        <div
          className="absolute inset-0 md:hidden"
          style={{
            background:
              "linear-gradient(to top, rgba(237, 239, 236, 0.92) 14%, rgba(237, 239, 236, 0.52) 52%, rgba(237, 239, 236, 0.25) 100%)",
          }}
        />
      )}
    </div>
  );
}
