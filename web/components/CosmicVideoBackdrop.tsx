"use client";

import { useEffect, useRef, useState } from "react";
import { useReducedMotion } from "motion/react";

export type CosmicBackdropIntensity = "hero" | "workspace" | "ambient";

interface CosmicVideoBackdropProps {
  intensity?: CosmicBackdropIntensity;
  paused?: boolean;
}

const VIDEO_SRC = "/videos/cosmic-flare.mp4";
/** Time (s) where the initial star ignition has blossomed into the full solar flare. */
const STEADY_LOOP_START_SEC = 5.0;
/** Lead time (s) before duration end to begin cross-dissolving to the standby video. */
const CROSSFADE_LEAD_SEC = 1.6;

export function CosmicVideoBackdrop({
  intensity = "hero",
  paused = false,
}: CosmicVideoBackdropProps) {
  const reduced = Boolean(useReducedMotion());
  const videoARef = useRef<HTMLVideoElement | null>(null);
  const videoBRef = useRef<HTMLVideoElement | null>(null);
  const activeSlotRef = useRef<0 | 1>(0);
  const handoffInFlightRef = useRef(false);
  const [activeSlot, setActiveSlot] = useState<0 | 1>(0);

  useEffect(() => {
    const videos = [videoARef.current, videoBRef.current];
    const active = videos[activeSlotRef.current];
    if (!active) return;

    if (reduced || paused) {
      for (const v of videos) {
        if (!v) continue;
        v.pause();
        if (reduced && Number.isFinite(v.duration) && v.duration > 8) {
          v.currentTime = 8.0;
        }
      }
      return;
    }

    const onVisibilityChange = () => {
      const current = videos[activeSlotRef.current];
      if (!current) return;
      if (document.hidden) {
        current.pause();
      } else if (!paused) {
        void current.play().catch(() => {});
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    if (!document.hidden) {
      void active.play().catch(() => {});
    }

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [reduced, paused]);

  useEffect(() => {
    if (reduced || paused) return;

    const triggerCrossfade = () => {
      if (handoffInFlightRef.current) return;
      const currentIdx = activeSlotRef.current;
      const nextIdx: 0 | 1 = currentIdx === 0 ? 1 : 0;
      const standby = nextIdx === 0 ? videoARef.current : videoBRef.current;
      if (!standby) return;

      handoffInFlightRef.current = true;
      const duration = Number.isFinite(standby.duration) ? standby.duration : 30;
      const targetTime = duration > STEADY_LOOP_START_SEC + 2 ? STEADY_LOOP_START_SEC : 0;
      standby.currentTime = targetTime;
      void standby.play().catch(() => {});

      activeSlotRef.current = nextIdx;
      setActiveSlot(nextIdx);

      window.setTimeout(() => {
        const prev = currentIdx === 0 ? videoARef.current : videoBRef.current;
        if (prev && activeSlotRef.current !== currentIdx) {
          prev.pause();
        }
        handoffInFlightRef.current = false;
      }, 1500);
    };

    const handleTimeUpdate = (slot: 0 | 1) => {
      if (slot !== activeSlotRef.current || handoffInFlightRef.current) return;
      const el = slot === 0 ? videoARef.current : videoBRef.current;
      if (!el || !Number.isFinite(el.duration) || el.duration <= 4) return;
      if (el.currentTime >= el.duration - CROSSFADE_LEAD_SEC) {
        triggerCrossfade();
      }
    };

    const a = videoARef.current;
    const b = videoBRef.current;
    const onTimeA = () => handleTimeUpdate(0);
    const onTimeB = () => handleTimeUpdate(1);
    const onEndedA = () => {
      if (activeSlotRef.current === 0) triggerCrossfade();
    };
    const onEndedB = () => {
      if (activeSlotRef.current === 1) triggerCrossfade();
    };

    a?.addEventListener("timeupdate", onTimeA);
    b?.addEventListener("timeupdate", onTimeB);
    a?.addEventListener("ended", onEndedA);
    b?.addEventListener("ended", onEndedB);

    return () => {
      a?.removeEventListener("timeupdate", onTimeA);
      b?.removeEventListener("timeupdate", onTimeB);
      a?.removeEventListener("ended", onEndedA);
      b?.removeEventListener("ended", onEndedB);
    };
  }, [reduced, paused]);

  const wrapperOpacity =
    intensity === "hero" ? 1 : intensity === "workspace" ? 0.56 : 0.3;

  return (
    <div
      aria-hidden="true"
      data-testid="cosmic-video-backdrop"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-black select-none"
    >
      {/* Pure native 1920x1028 video layer — zero CSS color filters or tinting */}
      <div
        className="absolute inset-0 transition-opacity duration-700 ease-out"
        style={{ opacity: wrapperOpacity }}
      >
        <video
          ref={videoARef}
          src={VIDEO_SRC}
          muted
          playsInline
          autoPlay={!reduced && !paused}
          preload="auto"
          className="absolute inset-0 h-full w-full object-cover transition-opacity duration-[1400ms] ease-out"
          style={{ opacity: activeSlot === 0 ? 1 : 0 }}
        />
        <video
          ref={videoBRef}
          src={VIDEO_SRC}
          muted
          playsInline
          preload="auto"
          className="absolute inset-0 h-full w-full object-cover transition-opacity duration-[1400ms] ease-out"
          style={{ opacity: activeSlot === 1 ? 1 : 0 }}
        />
      </div>

      {/* Subtle corner edge vignette only — keeps central solar flare color untouched */}
      <div
        className="absolute inset-0"
        style={{
          background:
            intensity === "hero"
              ? "radial-gradient(circle at 50% 42%, rgba(0,0,0,0) 24%, rgba(0,0,0,0.42) 72%, rgba(0,0,0,0.82) 100%)"
              : "radial-gradient(circle at 50% 46%, rgba(2,4,10,0.18) 0%, rgba(2,4,10,0.62) 75%, rgba(2,4,10,0.88) 100%)",
        }}
      />
    </div>
  );
}
