import type { Transition } from "motion/react";

export const HOVER_TRANSITION: Transition = {
  duration: 0.15,
  ease: "easeOut",
};

export const PANEL_TRANSITION: Transition = {
  duration: 0.2,
  ease: "easeOut",
};

export const SPRING_SNAPPY: Transition = HOVER_TRANSITION;

export const SPRING_GENTLE: Transition = PANEL_TRANSITION;

export const REDUCED_FADE_TRANSITION: Transition = {
  duration: 0.15,
  ease: "easeOut",
};

export const PRESS_TAP = { scale: 0.98 };

export function getMessageMotionProps(
  reducedMotion: boolean | null,
  delaySeconds = 0
) {
  if (reducedMotion) {
    return {
      initial: { opacity: 0 },
      animate: { opacity: 1 },
      exit: { opacity: 0 },
      transition: { ...REDUCED_FADE_TRANSITION, delay: delaySeconds },
    };
  }
  return {
    initial: { opacity: 0, y: 8 },
    animate: { opacity: 1, y: 0 },
    exit: { opacity: 0, y: -4 },
    transition: { ...PANEL_TRANSITION, delay: delaySeconds },
  };
}
