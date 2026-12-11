"use client";

import { useRef, useState } from "react";
import { AlertCircle, Check, FileText, Trash2, UploadCloud, X } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

import { ACCEPTED_MIME_STRING, DEFAULT_MAX_UPLOAD_MB } from "@/lib/constants";
import { PRESS_TAP, REDUCED_FADE_TRANSITION, SPRING_SNAPPY } from "@/lib/motion";
import type { DocumentSummary, UploadingFileItem } from "@/lib/types";

interface DocumentsPanelProps {
  documents: DocumentSummary[];
  selectedDocIds: string[];
  uploads: UploadingFileItem[];
  loading: boolean;
  error: string | null;
  onUploadFiles: (files: FileList | File[]) => void;
  onDismissUpload: (id: string) => void;
  onToggleSelect: (docId: string) => void;
  onClearSelection: () => void;
  onDeleteDocument: (docId: string) => void;
  onDeleteAllData: () => Promise<void>;
}

function ProgressRing({ progress }: { progress: number }) {
  const radius = 8;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, progress));
  const offset = circumference - (clamped / 100) * circumference;

  return (
    <svg className="h-5 w-5 -rotate-90" viewBox="0 0 20 20" aria-hidden="true">
      <circle
        cx="10"
        cy="10"
        r={radius}
        fill="none"
        stroke="var(--border-strong)"
        strokeWidth="2.2"
      />
      <circle
        cx="10"
        cy="10"
        r={radius}
        fill="none"
        stroke="var(--accent)"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={offset}
        style={{ transition: "stroke-dashoffset 160ms ease" }}
      />
    </svg>
  );
}

export function DocumentsPanel({
  documents,
  selectedDocIds,
  uploads,
  loading,
  error,
  onUploadFiles,
  onDismissUpload,
  onToggleSelect,
  onClearSelection,
  onDeleteDocument,
  onDeleteAllData,
}: DocumentsPanelProps) {
  const reduced = useReducedMotion();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    if (event.dataTransfer.files.length > 0) {
      onUploadFiles(event.dataTransfer.files);
    }
  };

  const handleConfirmClearAll = async () => {
    setClearingAll(true);
    try {
      await onDeleteAllData();
      setConfirmClearAll(false);
    } catch {
      // Error banner is displayed via hook error state
    } finally {
      setClearingAll(false);
    }
  };

  return (
    <section aria-label="Uploaded documents" className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <h2
          className="text-[11px] font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-tertiary)" }}
        >
          Documents ({documents.length})
        </h2>
        <AnimatePresence>
          {selectedDocIds.length > 0 && (
            <motion.button
              initial={{ opacity: 0, scale: reduced ? 1 : 0.92 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: reduced ? 1 : 0.92 }}
              transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_SNAPPY}
              type="button"
              onClick={onClearSelection}
              className="text-[11px] font-medium text-[var(--accent)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            >
              Clear filter ({selectedDocIds.length})
            </motion.button>
          )}
        </AnimatePresence>
      </div>

      <motion.div
        animate={reduced ? undefined : { scale: dragging ? 1.02 : 1 }}
        transition={SPRING_SNAPPY}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className="relative rounded-2xl p-[1.5px] transition"
        style={{
          background: dragging
            ? "linear-gradient(135deg, var(--accent), var(--accent-secondary))"
            : "transparent",
          boxShadow: dragging ? "0 0 24px var(--accent-soft)" : undefined,
        }}
      >
        <div
          className="rounded-[15px] border border-dashed p-3.5 text-center transition"
          style={{
            backgroundColor: dragging
              ? "var(--bg-surface-solid)"
              : "var(--bg-elevated)",
            borderColor: dragging
              ? "transparent"
              : "var(--border-strong)",
          }}
        >
          <input
            ref={inputRef}
            type="file"
            multiple
            accept={ACCEPTED_MIME_STRING}
            aria-label="Upload documents"
            className="sr-only"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                onUploadFiles(e.target.files);
                e.target.value = "";
              }
            }}
          />
          <UploadCloud
            className="mx-auto h-5 w-5"
            style={{ color: dragging ? "var(--accent)" : "var(--text-tertiary)" }}
            aria-hidden="true"
          />
          <p className="mt-1.5 text-xs" style={{ color: "var(--text-secondary)" }}>
            Drop files here or{" "}
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              className="font-semibold text-[var(--accent)] underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            >
              browse
            </button>
          </p>
          <p className="mt-0.5 text-[11px]" style={{ color: "var(--text-tertiary)" }}>
            PDF, DOCX, TXT, MD · Max {DEFAULT_MAX_UPLOAD_MB} MB
          </p>
        </div>
      </motion.div>

      <AnimatePresence initial={false}>
        {uploads.length > 0 && (
          <ul className="space-y-1.5" aria-label="Upload progress">
            {uploads.map((item) => {
              const isError = item.status === "error";
              return (
                <motion.li
                  key={item.id}
                  layout={!reduced}
                  initial={
                    reduced
                      ? { opacity: 0 }
                      : { opacity: 0, y: 6, x: 0 }
                  }
                  animate={
                    isError && !reduced
                      ? { opacity: 1, y: 0, x: [0, -6, 6, -3, 3, 0] }
                      : { opacity: 1, y: 0, x: 0 }
                  }
                  exit={{ opacity: 0, height: 0 }}
                  transition={
                    isError && !reduced
                      ? { duration: 0.36 }
                      : reduced
                        ? REDUCED_FADE_TRANSITION
                        : SPRING_SNAPPY
                  }
                  className="overflow-hidden rounded-xl border px-2.5 py-2 text-xs"
                  style={{
                    backgroundColor: isError
                      ? "rgba(244, 63, 94, 0.08)"
                      : "var(--bg-surface-solid)",
                    borderColor: isError
                      ? "rgba(244, 63, 94, 0.35)"
                      : "var(--border-hairline)",
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      {item.status === "uploading" && (
                        <ProgressRing progress={item.progress} />
                      )}
                      {item.status === "done" && (
                        <motion.span
                          initial={reduced ? { opacity: 0 } : { scale: 0.4, opacity: 0 }}
                          animate={{ scale: 1, opacity: 1 }}
                          transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_SNAPPY}
                          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-500"
                        >
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        </motion.span>
                      )}
                      {item.status === "error" && (
                        <AlertCircle
                          className="h-4 w-4 shrink-0 text-rose-500"
                          aria-hidden="true"
                        />
                      )}
                      <span
                        className="truncate font-medium"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {item.filename}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => onDismissUpload(item.id)}
                      aria-label={`Dismiss upload status for ${item.filename}`}
                      className="rounded p-1 transition hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      style={{ color: "var(--text-tertiary)" }}
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                  {item.status === "done" && item.note && (
                    <p className="mt-1 pl-6 text-[11px] text-emerald-600 dark:text-emerald-400">
                      {item.note}
                    </p>
                  )}
                  {item.status === "error" && item.error && (
                    <p className="mt-1 pl-6 text-[11px] text-rose-600 dark:text-rose-400">
                      {item.error}
                    </p>
                  )}
                </motion.li>
              );
            })}
          </ul>
        )}
      </AnimatePresence>

      {error && (
        <p
          role="alert"
          className="rounded-xl bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-400"
        >
          {error}
        </p>
      )}

      {loading && documents.length === 0 ? (
        <div className="space-y-2" aria-label="Loading documents">
          <div className="skeleton-shimmer h-8 rounded-xl" />
          <div className="skeleton-shimmer h-8 rounded-xl" />
          <div className="skeleton-shimmer h-8 rounded-xl" />
        </div>
      ) : documents.length === 0 ? (
        <p className="text-xs" style={{ color: "var(--text-tertiary)" }}>
          No documents uploaded yet.
        </p>
      ) : (
        <ul className="max-h-48 space-y-1 overflow-y-auto pr-0.5">
          <AnimatePresence initial={false}>
            {documents.map((doc) => {
              const docStatus = doc.status ?? "ready";
              const isProcessing = docStatus === "processing";
              const isFailed = docStatus === "failed";
              const checked = !isProcessing && !isFailed && selectedDocIds.includes(doc.doc_id);
              return (
                <motion.li
                  key={doc.doc_id}
                  layout={!reduced}
                  initial={reduced ? { opacity: 0 } : { opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
                  transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_SNAPPY}
                  title={isFailed && doc.error ? doc.error : undefined}
                  className="group flex min-h-[40px] items-center justify-between gap-2 rounded-xl px-2 py-1 text-xs transition hover:bg-[var(--bg-elevated)]"
                >
                  <label
                    className={`flex min-w-0 flex-1 items-center gap-2 ${
                      isProcessing || isFailed ? "cursor-default" : "cursor-pointer"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={isProcessing || isFailed}
                      onChange={() => onToggleSelect(doc.doc_id)}
                      aria-label={`Scope questions to ${doc.filename}`}
                      className="h-3.5 w-3.5 rounded accent-[var(--accent)] focus:ring-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-40"
                    />
                    {isProcessing ? (
                      <ProgressRing progress={doc.progress ?? 15} />
                    ) : isFailed ? (
                      <AlertCircle
                        className="h-3.5 w-3.5 shrink-0 text-rose-500"
                        aria-hidden="true"
                      />
                    ) : (
                      <FileText
                        className="h-3.5 w-3.5 shrink-0"
                        style={{ color: "var(--text-tertiary)" }}
                        aria-hidden="true"
                      />
                    )}
                    <span
                      className="truncate font-medium"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {doc.filename}
                    </span>
                    <span
                      className={`shrink-0 text-[10px] ${
                        isFailed
                          ? "text-rose-500"
                          : isProcessing
                            ? "text-[var(--accent)]"
                            : ""
                      }`}
                      style={
                        isFailed || isProcessing
                          ? undefined
                          : { color: "var(--text-tertiary)" }
                      }
                    >
                      {isProcessing
                        ? `${doc.progress ?? 15}%`
                        : isFailed
                          ? "Failed"
                          : `${doc.chunks}c`}
                    </span>
                  </label>
                  <motion.button
                    type="button"
                    whileTap={reduced ? undefined : PRESS_TAP}
                    onClick={() => onDeleteDocument(doc.doc_id)}
                    aria-label={`Delete ${doc.filename}`}
                    className="inline-flex min-h-[32px] min-w-[32px] items-center justify-center rounded-lg opacity-70 transition hover:bg-rose-500/10 hover:text-rose-500 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    style={{ color: "var(--text-tertiary)" }}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </motion.button>
                </motion.li>
              );
            })}
          </AnimatePresence>
        </ul>
      )}

      <div
        className="border-t pt-2.5"
        style={{ borderColor: "var(--border-hairline)" }}
      >
        <AnimatePresence mode="wait" initial={false}>
          {!confirmClearAll ? (
            <motion.button
              key="clear-trigger"
              type="button"
              whileTap={reduced ? undefined : PRESS_TAP}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={REDUCED_FADE_TRANSITION}
              onClick={() => setConfirmClearAll(true)}
              className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-medium text-rose-600 transition hover:bg-rose-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 dark:text-rose-400"
              style={{ borderColor: "rgba(244, 63, 94, 0.25)" }}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Delete all my data</span>
            </motion.button>
          ) : (
            <motion.div
              key="clear-confirm"
              initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.97 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0 }}
              transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_SNAPPY}
              className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs"
            >
              <p className="font-medium text-rose-700 dark:text-rose-200">
                Delete all uploaded documents and chat history?
              </p>
              <div className="mt-2 flex gap-2">
                <motion.button
                  type="button"
                  whileTap={reduced ? undefined : PRESS_TAP}
                  disabled={clearingAll}
                  onClick={handleConfirmClearAll}
                  className="min-h-[36px] flex-1 rounded-lg bg-rose-600 px-2.5 font-medium text-white transition hover:bg-rose-700 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
                >
                  {clearingAll ? "Deleting..." : "Confirm delete"}
                </motion.button>
                <button
                  type="button"
                  onClick={() => setConfirmClearAll(false)}
                  className="min-h-[36px] rounded-lg border px-2.5 font-medium transition hover:opacity-80"
                  style={{
                    backgroundColor: "var(--bg-surface-solid)",
                    borderColor: "var(--border-hairline)",
                    color: "var(--text-primary)",
                  }}
                >
                  Cancel
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </section>
  );
}
