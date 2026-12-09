"use client";

import { useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  FileText,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react";

import { ACCEPTED_MIME_STRING, DEFAULT_MAX_UPLOAD_MB } from "@/lib/constants";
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
    } finally {
      setClearingAll(false);
    }
  };

  return (
    <section aria-label="Uploaded documents" className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
          Documents ({documents.length})
        </h2>
        {selectedDocIds.length > 0 && (
          <button
            type="button"
            onClick={onClearSelection}
            className="text-[11px] font-medium text-blue-600 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-blue-400"
          >
            Clear filter ({selectedDocIds.length})
          </button>
        )}
      </div>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={`rounded-xl border-2 border-dashed p-3 text-center transition ${
          dragging
            ? "border-blue-500 bg-blue-50/70 dark:bg-blue-950/30"
            : "border-zinc-300 bg-zinc-50/60 hover:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-900/50 dark:hover:border-zinc-600"
        }`}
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
          className="mx-auto h-5 w-5 text-zinc-400 dark:text-zinc-500"
          aria-hidden="true"
        />
        <p className="mt-1.5 text-xs text-zinc-600 dark:text-zinc-300">
          Drop files here or{" "}
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className="font-semibold text-blue-600 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-blue-400"
          >
            browse
          </button>
        </p>
        <p className="mt-0.5 text-[11px] text-zinc-400 dark:text-zinc-500">
          PDF, DOCX, TXT, MD · Max {DEFAULT_MAX_UPLOAD_MB} MB
        </p>
      </div>

      {uploads.length > 0 && (
        <ul className="space-y-1.5" aria-label="Upload progress">
          {uploads.map((item) => (
            <li
              key={item.id}
              className="rounded-lg border border-zinc-200 bg-white px-2.5 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-900"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-medium text-zinc-700 dark:text-zinc-200">
                  {item.filename}
                </span>
                <button
                  type="button"
                  onClick={() => onDismissUpload(item.id)}
                  aria-label={`Dismiss upload status for ${item.filename}`}
                  className="text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
              {item.status === "uploading" && (
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                  <div
                    className="h-full bg-blue-600 transition-all"
                    style={{ width: `${item.progress}%` }}
                  />
                </div>
              )}
              {item.status === "done" && (
                <p className="mt-1 flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                  <span>Indexed</span>
                </p>
              )}
              {item.status === "error" && (
                <p className="mt-1 flex items-start gap-1 text-[11px] text-rose-600 dark:text-rose-400">
                  <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                  <span>{item.error}</span>
                </p>
              )}
            </li>
          ))}
        </ul>
      )}

      {error && (
        <p
          role="alert"
          className="rounded-lg bg-rose-50 px-2.5 py-2 text-xs text-rose-700 dark:bg-rose-950/40 dark:text-rose-300"
        >
          {error}
        </p>
      )}

      {loading && documents.length === 0 ? (
        <p className="text-xs text-zinc-400">Loading documents...</p>
      ) : documents.length === 0 ? (
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          No documents uploaded yet.
        </p>
      ) : (
        <ul className="max-h-48 space-y-1 overflow-y-auto pr-0.5">
          {documents.map((doc) => {
            const checked = selectedDocIds.includes(doc.doc_id);
            return (
              <li
                key={doc.doc_id}
                className="group flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs transition hover:bg-zinc-100 dark:hover:bg-zinc-800/70"
              >
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => onToggleSelect(doc.doc_id)}
                    aria-label={`Scope questions to ${doc.filename}`}
                    className="h-3.5 w-3.5 rounded border-zinc-300 text-blue-600 focus:ring-blue-500 dark:border-zinc-600"
                  />
                  <FileText
                    className="h-3.5 w-3.5 shrink-0 text-zinc-400"
                    aria-hidden="true"
                  />
                  <span className="truncate font-medium text-zinc-700 dark:text-zinc-200">
                    {doc.filename}
                  </span>
                  <span className="shrink-0 text-[10px] text-zinc-400">
                    {doc.chunks}c
                  </span>
                </label>
                <button
                  type="button"
                  onClick={() => onDeleteDocument(doc.doc_id)}
                  aria-label={`Delete ${doc.filename}`}
                  className="rounded p-1 text-zinc-400 opacity-70 transition hover:bg-zinc-200 hover:text-rose-600 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:hover:bg-zinc-700 dark:hover:text-rose-400"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <div className="border-t border-zinc-200 pt-2 dark:border-zinc-800">
        {!confirmClearAll ? (
          <button
            type="button"
            onClick={() => setConfirmClearAll(true)}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-rose-200 px-2.5 py-1.5 text-xs font-medium text-rose-700 transition hover:bg-rose-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 dark:border-rose-900/60 dark:text-rose-400 dark:hover:bg-rose-950/40"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Delete all my data</span>
          </button>
        ) : (
          <div className="rounded-lg border border-rose-300 bg-rose-50 p-2.5 text-xs dark:border-rose-900 dark:bg-rose-950/40">
            <p className="font-medium text-rose-800 dark:text-rose-200">
              Delete all uploaded documents and chat history?
            </p>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                disabled={clearingAll}
                onClick={handleConfirmClearAll}
                className="flex-1 rounded-md bg-rose-600 px-2 py-1 font-medium text-white transition hover:bg-rose-700 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
              >
                {clearingAll ? "Deleting..." : "Confirm delete"}
              </button>
              <button
                type="button"
                onClick={() => setConfirmClearAll(false)}
                className="rounded-md border border-zinc-300 bg-white px-2 py-1 font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
