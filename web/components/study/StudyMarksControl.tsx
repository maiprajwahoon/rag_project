"use client";

import { motion, useReducedMotion } from "motion/react";

import { PRESS_TAP, REDUCED_FADE_TRANSITION, SPRING_SNAPPY } from "@/lib/motion";
import type { StudyMarks } from "@/lib/types";

const MARKS_OPTIONS: StudyMarks[] = [3, 5, 10];

interface StudyMarksControlProps {
  value: StudyMarks;
  onChange: (marks: StudyMarks) => void;
  layoutId?: string;
}

export function StudyMarksControl({
  value,
  onChange,
  layoutId = "study-marks-pill",
}: StudyMarksControlProps) {
  const reduced = useReducedMotion();

  return (
    <div
      role="group"
      aria-label="Exam marks weight"
      className="inline-flex items-center rounded-xl border p-1"
      style={{
        backgroundColor: "var(--bg-elevated)",
        borderColor: "var(--border-hairline)",
      }}
    >
      {MARKS_OPTIONS.map((marks) => {
        const active = value === marks;
        return (
          <motion.button
            key={marks}
            type="button"
            whileTap={reduced ? undefined : PRESS_TAP}
            onClick={() => onChange(marks)}
            aria-pressed={active}
            className="relative min-h-[34px] rounded-lg px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            style={{
              color: active ? "var(--text-primary)" : "var(--text-secondary)",
            }}
          >
            {active && (
              <motion.span
                layoutId={layoutId}
                transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_SNAPPY}
                className="absolute inset-0 rounded-lg"
                style={{
                  backgroundColor: "var(--bg-surface-solid)",
                  boxShadow: "var(--shadow-sm)",
                }}
              />
            )}
            <span className="relative z-10">{marks} marks</span>
          </motion.button>
        );
      })}
    </div>
  );
}
