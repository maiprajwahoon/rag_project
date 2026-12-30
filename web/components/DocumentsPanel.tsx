"use client";

import { useRef, useState } from "react";
import { AlertCircle, Check, FileText, Trash2, UploadCloud, X } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

import { ACCEPTED_MIME_STRING, DEFAULT_MAX_UPLOAD_MB } from "@/lib/constants";
import { REDUCED_FADE_TRANSITION, SPRING_SNAPPY } from "@/lib/motion";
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
        stroke="var(--border-hairline)"
        strokeWidth="2"
      />
      <circle
        cx="10"
        cy="10"
        r={radius}
        fill="none"
        stroke="var(--accent)"
        strokeWidth="2"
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
    <section aria-label="Uploaded documents" className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <h2
          className="font-heading text-[16px] font-medium"
          style={{ color: "var(--text-primary)" }}
        >
          Documents ({documents.length})
        </h2>
        <AnimatePresence>
          {selectedDocIds.length > 0 && (
            <motion.button
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_SNAPPY}
              type="button"
              onClick={onClearSelection}
              className="text-[14px] font-medium text-[var(--accent)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            >
              Clear ({selectedDocIds.length})
            </motion.button>
          )}
        </AnimatePresence>
      </div>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className="rounded-[8px] border border-dashed p-4 text-center transition-colors"
        style={{
          backgroundColor: dragging ? "var(--bg-elevated)" : "var(--bg-surface)",
          borderColor: dragging ? "var(--accent)" : "var(--border-hairline)",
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
          strokeWidth={1.75}
          style={{ color: dragging ? "var(--accent)" : "var(--text-secondary)" }}
          aria-hidden="true"
        />
        <p className="mt-2 text-[14px]" style={{ color: "var(--text-secondary)" }}>
          Drop files or{" "}
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className="font-medium text-[var(--accent)] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          >
            browse
          </button>
        </p>
        <p className="mt-1 text-[14px]" style={{ color: "var(--text-secondary)" }}>
          PDF, DOCX, TXT, MD · {DEFAULT_MAX_UPLOAD_MB} MB
        </p>
      </div>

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
                  className="overflow-hidden rounded-[8px] border p-2 text-[14px]"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    borderColor: isError ? "var(--accent)" : "var(--border-hairline)",
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      {item.status === "uploading" && (
                        <ProgressRing progress={item.progress} />
                      )}
                      {item.status === "done" && (
                        <Check
                          className="h-4 w-4 shrink-0"
                          strokeWidth={1.75}
                          style={{ color: "var(--accent)" }}
                          aria-hidden="true"
                        />
                      )}
                      {item.status === "error" && (
                        <AlertCircle
                          className="h-4 w-4 shrink-0"
                          strokeWidth={1.75}
                          style={{ color: "var(--accent)" }}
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
                      className="rounded-[8px] p-1 transition hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  </div>
                  {item.status === "done" && item.note && (
                    <p className="mt-1 pl-6 text-[14px]" style={{ color: "var(--text-secondary)" }}>
                      {item.note}
                    </p>
                  )}
                  {item.status === "error" && item.error && (
                    <p className="mt-1 pl-6 text-[14px]" style={{ color: "var(--accent)" }}>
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
          className="rounded-[8px] border px-3 py-2 text-[14px]"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--accent)",
            color: "var(--accent)",
          }}
        >
          {error}
        </p>
      )}

      {loading && documents.length === 0 ? (
        <div className="space-y-2" aria-label="Loading documents">
          <div className="skeleton-shimmer h-10 rounded-[8px]" />
          <div className="skeleton-shimmer h-10 rounded-[8px]" />
          <div className="skeleton-shimmer h-10 rounded-[8px]" />
        </div>
      ) : documents.length === 0 ? (
        <p className="text-[14px]" style={{ color: "var(--text-secondary)" }}>
          No documents uploaded yet.
        </p>
      ) : (
        <ul className="max-h-64 space-y-2 overflow-y-auto">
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
                  className="group flex min-h-[40px] items-center justify-between gap-2 rounded-[8px] px-2 py-1 text-[14px] transition-colors hover:bg-[var(--bg-surface)]"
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
                      className="h-4 w-4 rounded-[4px] accent-[var(--accent)] focus:ring-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-40"
                    />
                    {isProcessing ? (
                      <ProgressRing progress={doc.progress ?? 15} />
                    ) : isFailed ? (
                      <AlertCircle
                        className="h-4 w-4 shrink-0 text-[var(--accent)]"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                    ) : (
                      <FileText
                        className="h-4 w-4 shrink-0"
                        strokeWidth={1.75}
                        style={{ color: "var(--text-secondary)" }}
                        aria-hidden="true"
                      />
                    )}
                    <span
                      className="truncate font-normal"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {doc.filename}
                    </span>
                  </label>
                  <button
                    type="button"
                    onClick={() => onDeleteDocument(doc.doc_id)}
                    aria-label={`Delete ${doc.filename}`}
                    className="inline-flex min-h-[32px] min-w-[32px] items-center justify-center rounded-[8px] opacity-65 transition hover:text-[var(--accent)] group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <Trash2 className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </motion.li>
              );
            })}
          </AnimatePresence>
        </ul>
      )}

      <div
        className="border-t pt-4"
        style={{ borderColor: "var(--border-hairline)" }}
      >
        <AnimatePresence mode="wait" initial={false}>
          {!confirmClearAll ? (
            <button
              key="clear-trigger"
              type="button"
              onClick={() => setConfirmClearAll(true)}
              className="ed-btn-secondary w-full"
            >
              <Trash2 className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              <span>Delete all my data</span>
            </button>
          ) : (
            <motion.div
              key="clear-confirm"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={REDUCED_FADE_TRANSITION}
              className="ed-card p-4 text-[14px]"
            >
              <p style={{ color: "var(--text-primary)" }}>
                Delete all uploaded documents and chat history?
              </p>
              <div className="mt-4 flex gap-2">
                <button
                  type="button"
                  disabled={clearingAll}
                  onClick={handleConfirmClearAll}
                  className="ed-btn-primary flex-1"
                >
                  {clearingAll ? "Deleting..." : "Confirm"}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearAll(false)}
                  className="ed-btn-secondary"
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
