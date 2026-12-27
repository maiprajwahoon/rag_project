"use client";

import { useEffect, useRef } from "react";
import { useReducedMotion } from "motion/react";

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
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
      style={{ backgroundColor: "#edefec" }}
    >
      <div
        className={`relative h-full w-full transition-[transform,opacity] duration-700 ease-out md:[mask-image:linear-gradient(to_right,transparent_0%,black_18%,black_100%)] ${
          dimmed ? "scale-[1.03] opacity-90" : "scale-100 opacity-100"
        }`}
      >
        <video
          ref={videoRef}
          src="/videos/meow-cat-loop.mp4"
          poster="/videos/meow-cat-poster.png"
          autoPlay={!prefersReduced}
          loop
          muted
          playsInline
          preload="auto"
          className="h-full w-full object-contain object-bottom md:object-right"
        />
      </div>
      {/* Subtle bottom-left scrim on narrow mobile screens for crisp readability */}
      <div
        className="absolute inset-0 md:hidden"
        style={{
          background:
            "linear-gradient(to top, rgba(237, 239, 236, 0.92) 14%, rgba(237, 239, 236, 0.52) 52%, rgba(237, 239, 236, 0.25) 100%)",
        }}
      />
    </div>
  );
}
