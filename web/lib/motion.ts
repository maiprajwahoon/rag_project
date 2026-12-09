import type { Transition } from "motion/react";

export const SPRING_SNAPPY: Transition = {
  type: "spring",
  stiffness: 380,
  damping: 32,
  mass: 0.9,
};

export const SPRING_GENTLE: Transition = {
  type: "spring",
  stiffness: 260,
  damping: 28,
  mass: 1,
};

export const REDUCED_FADE_TRANSITION: Transition = {
  duration: 0.16,
};

export const PRESS_TAP = { scale: 0.97 };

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
    initial: { opacity: 0, y: 8, filter: "blur(4px)" },
    animate: { opacity: 1, y: 0, filter: "blur(0px)" },
    exit: { opacity: 0, y: -4, filter: "blur(2px)" },
    transition: { ...SPRING_SNAPPY, delay: delaySeconds },
  };
}
