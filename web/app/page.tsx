"use client";

import dynamic from "next/dynamic";
import { useCallback, useMemo, useState } from "react";
import { LayoutGroup, MotionConfig } from "motion/react";

import { Sidebar } from "@/components/Sidebar";
import { useChat } from "@/hooks/useChat";
import { useConversations } from "@/hooks/useConversations";
import { useDocuments } from "@/hooks/useDocuments";
import { useHealth } from "@/hooks/useHealth";
import { useSession } from "@/hooks/useSession";
import { useTheme } from "@/hooks/useTheme";
import type { Citation } from "@/lib/types";

const CitationDrawer = dynamic(
  () =>
    import("@/components/CitationDrawer").then((mod) => mod.CitationDrawer),
  { ssr: false }
);

const GalaxyWorkspace = dynamic(
  () =>
    import("@/components/galaxy/GalaxyWorkspace").then(
      (mod) => mod.GalaxyWorkspace
    ),
  { ssr: false }
);

export default function HomePage() {
  const { sessionId } = useSession();
  const { preference: themePreference, cycleTheme } = useTheme();
  const { status: healthStatus, refresh: refreshHealth } = useHealth();

  const {
    documents,
    selectedDocIds,
    uploads,
    loading: docsLoading,
    error: docsError,
    uploadFiles,
    dismissUpload,
    toggleDocSelection,
    clearSelection,
    removeDocument,
    clearAllData,
  } = useDocuments(sessionId);

  const {
    activeConversation,
    appendMessage,
    updateMessage,
    clearAllConversations,
  } = useConversations();

  const {
    searchMode,
    setSearchMode,
    isSending,
    thinkingPhase,
    isColdStart,
    sendQuestion,
    stopStreaming,
    retryLast,
  } = useChat({
    sessionId,
    activeConversation,
    selectedDocIds,
    appendMessage,
    updateMessage,
  });

  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [activeCitation, setActiveCitation] = useState<{
    citation: Citation;
    index: number;
    layoutId: string;
    answerText?: string;
  } | null>(null);

  const documentsKey = useMemo(
    () =>
      documents
        .map((d) => `${d.doc_id}:${d.chunks}:${d.status ?? "ready"}`)
        .join(","),
    [documents]
  );

  const handleDeleteAllData = useCallback(async () => {
    await clearAllData();
    clearAllConversations();
    setActiveCitation(null);
  }, [clearAllData, clearAllConversations]);

  const handleOpenMobileSidebar = useCallback(() => {
    setMobileSidebarOpen(true);
  }, []);

  const handleCloseCitation = useCallback(() => {
    setActiveCitation(null);
  }, []);

  const handleSendQuestion = useCallback(
    (q: string) => {
      void sendQuestion(q);
    },
    [sendQuestion]
  );

  const handleSelectCitation = useCallback(
    (citation: Citation, index: number, layoutId: string, answerText?: string) => {
      setActiveCitation({ citation, index, layoutId, answerText });
    },
    []
  );

  return (
    <MotionConfig reducedMotion="user">
      <LayoutGroup>
        <div
          className="relative flex h-dvh w-full overflow-hidden"
          style={{
            backgroundColor: "var(--bg-canvas)",
            color: "var(--text-primary)",
          }}
        >
          <Sidebar
            mobileOpen={mobileSidebarOpen}
            onCloseMobile={() => setMobileSidebarOpen(false)}
            documents={documents}
            selectedDocIds={selectedDocIds}
            uploads={uploads}
            docsLoading={docsLoading}
            docsError={docsError}
            onUploadFiles={uploadFiles}
            onDismissUpload={dismissUpload}
            onToggleDocSelection={toggleDocSelection}
            onClearDocSelection={clearSelection}
            onDeleteDocument={removeDocument}
            onDeleteAllData={handleDeleteAllData}
            healthStatus={healthStatus}
            onRefreshHealth={refreshHealth}
            themePreference={themePreference}
            onCycleTheme={cycleTheme}
          />

          <GalaxyWorkspace
            sessionId={sessionId}
            hasDocuments={documents.length > 0}
            documentsKey={documentsKey}
            selectedDocIds={selectedDocIds}
            activeConversation={activeConversation}
            searchMode={searchMode}
            onChangeSearchMode={setSearchMode}
            isSending={isSending}
            thinkingPhase={thinkingPhase}
            isColdStart={isColdStart}
            activeCitationLayoutId={activeCitation?.layoutId ?? null}
            paused={Boolean(activeCitation)}
            onOpenMobileSidebar={handleOpenMobileSidebar}
            onSendQuestion={handleSendQuestion}
            onStopStreaming={stopStreaming}
            onRetryLast={retryLast}
            onClearAnswer={clearAllConversations}
            onSelectCitation={handleSelectCitation}
          />

          <CitationDrawer
            citation={activeCitation?.citation ?? null}
            citationIndex={activeCitation?.index ?? null}
            answerText={activeCitation?.answerText}
            layoutId={activeCitation?.layoutId}
            sessionId={sessionId}
            onClose={handleCloseCitation}
          />
        </div>
      </LayoutGroup>
    </MotionConfig>
  );
}
