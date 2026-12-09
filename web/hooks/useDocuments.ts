"use client";

import { useCallback, useEffect, useState } from "react";

import {
  ApiError,
  deleteDocument,
  deleteSession,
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

          const note = result.deduplicated
            ? "Already indexed"
            : result.replaced
              ? "Updated"
              : "Indexed";

          setUploads((prev) =>
            prev.map((item) =>
              item.id === uploadId
                ? { ...item, progress: 100, status: "done", note }
                : item
            )
          );
          await refresh();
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
