"use client";

import { useCallback, useEffect, useState } from "react";

import {
  ApiError,
  deleteDocument,
  deleteSession,
  getDocumentStatus,
  listDocuments,
  uploadDocument,
} from "@/lib/api";
import type { DocumentSummary, UploadingFileItem } from "@/lib/types";

export function useDocuments(sessionId: string | null) {
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [uploads, setUploads] = useState<UploadingFileItem[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!sessionId) return;
    setLoading(true);
    setError(null);
    try {
      const docs = await listDocuments(sessionId);
      setDocuments(docs);
      setSelectedDocIds((prev) =>
        prev.filter((id) => docs.some((d) => d.doc_id === id))
      );
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Could not load your uploaded documents."
      );
    } finally {
      setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId) return;
    let active = true;
    void Promise.resolve().then(async () => {
      if (!active) return;
      setLoading(true);
      setError(null);
      try {
        const docs = await listDocuments(sessionId);
        if (!active) return;
        setDocuments(docs);
        setSelectedDocIds((prev) =>
          prev.filter((id) => docs.some((d) => d.doc_id === id))
        );
      } catch (err) {
        if (!active) return;
        setError(
          err instanceof ApiError
            ? err.message
            : "Could not load your uploaded documents."
        );
      } finally {
        if (active) setLoading(false);
      }
    });
    return () => {
      active = false;
    };
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId) return;
    const processingDocs = documents.filter(
      (doc) => (doc.status ?? "ready") === "processing"
    );
    if (processingDocs.length === 0) return;

    let cancelled = false;
    const poll = async () => {
      for (const doc of processingDocs) {
        if (cancelled) return;
        try {
          const status = await getDocumentStatus(sessionId, doc.doc_id);
          if (cancelled) return;
          setDocuments((prev) =>
            prev.map((item) =>
              item.doc_id === doc.doc_id
                ? {
                    ...item,
                    status: status.status,
                    progress: status.progress,
                    chunks: status.chunks || item.chunks,
                    error: status.error,
                  }
                : item
            )
          );
          if (status.status === "ready" || status.status === "failed") {
            setUploads((prev) =>
              prev.map((item) =>
                item.docId === doc.doc_id
                  ? {
                      ...item,
                      progress: 100,
                      status: status.status === "failed" ? "error" : "done",
                      note: status.status === "ready" ? "Indexed" : undefined,
                      error:
                        status.status === "failed"
                          ? (status.error ?? "Document indexing failed.")
                          : undefined,
                    }
                  : item
              )
            );
          }
          if (status.status === "ready") {
            void refresh();
          }
        } catch {
          // Keep existing progress state on transient poll failures
        }
      }
    };

    const timer = window.setInterval(() => {
      void poll();
    }, 750);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [sessionId, documents, refresh]);

  const toggleDocSelection = useCallback((docId: string) => {
    setSelectedDocIds((prev) =>
      prev.includes(docId) ? prev.filter((id) => id !== docId) : [...prev, docId]
    );
  }, []);

  const clearSelection = useCallback(() => {
    setSelectedDocIds([]);
  }, []);

  const dismissUpload = useCallback((id: string) => {
    setUploads((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const uploadFiles = useCallback(
    async (files: FileList | File[]) => {
      if (!sessionId) return;
      const list = Array.from(files);
      if (list.length === 0) return;

      for (const file of list) {
        const uploadId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        setUploads((prev) => [
          {
            id: uploadId,
            filename: file.name,
            progress: 5,
            status: "uploading",
          },
          ...prev,
        ]);

        try {
          const result = await uploadDocument(sessionId, file, {
            onProgress: (percent) => {
              setUploads((prev) =>
                prev.map((item) =>
                  item.id === uploadId ? { ...item, progress: percent } : item
                )
              );
            },
          });

          const isProcessing = result.status === "processing";
          const note = isProcessing
            ? "Indexing in background..."
            : result.deduplicated
              ? "Already indexed"
              : result.replaced
                ? "Updated"
                : "Indexed";

          setUploads((prev) =>
            prev.map((item) =>
              item.id === uploadId
                ? {
                    ...item,
                    docId: result.doc_id,
                    progress: 100,
                    status: "done",
                    note,
                  }
                : item
            )
          );

          if (isProcessing) {
            setDocuments((prev) => {
              const filtered = prev.filter((d) => d.doc_id !== result.doc_id);
              return [
                ...filtered,
                {
                  doc_id: result.doc_id,
                  filename: result.filename,
                  chunks: result.chunks,
                  uploaded_at: new Date().toISOString(),
                  status: "processing",
                  progress: 15,
                },
              ];
            });
          } else {
            await refresh();
          }
        } catch (err) {
          const message =
            err instanceof ApiError
              ? err.message
              : "Upload failed. Please try again.";
          setUploads((prev) =>
            prev.map((item) =>
              item.id === uploadId
                ? { ...item, status: "error", error: message }
                : item
            )
          );
        }
      }
    },
    [sessionId, refresh]
  );

  const removeDocument = useCallback(
    async (docId: string) => {
      if (!sessionId) return;
      setError(null);
      try {
        await deleteDocument(sessionId, docId);
        setDocuments((prev) => prev.filter((d) => d.doc_id !== docId));
        setSelectedDocIds((prev) => prev.filter((id) => id !== docId));
      } catch (err) {
        setError(
          err instanceof ApiError ? err.message : "Failed to delete document."
        );
      }
    },
    [sessionId]
  );

  const clearAllData = useCallback(async () => {
    if (!sessionId) return;
    setError(null);
    try {
      await deleteSession(sessionId);
      setDocuments([]);
      setSelectedDocIds([]);
      setUploads([]);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to delete session data."
      );
      throw err;
    }
  }, [sessionId]);

  return {
    documents,
    selectedDocIds,
    uploads,
    loading,
    error,
    refresh,
    uploadFiles,
    dismissUpload,
    toggleDocSelection,
    clearSelection,
    removeDocument,
    clearAllData,
  };
}
