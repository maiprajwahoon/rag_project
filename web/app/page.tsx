"use client";

import dynamic from "next/dynamic";
import { useCallback, useMemo, useState } from "react";
import { AnimatePresence, LayoutGroup, MotionConfig, motion, useReducedMotion } from "motion/react";

import { CosmicVideoBackdrop } from "@/components/CosmicVideoBackdrop";
import { LandingOverlay } from "@/components/LandingOverlay";
import { Sidebar } from "@/components/Sidebar";
import { useChat } from "@/hooks/useChat";
import { useConversations } from "@/hooks/useConversations";
import { useDocuments } from "@/hooks/useDocuments";
import { useHealth } from "@/hooks/useHealth";
import { useSession } from "@/hooks/useSession";
import { useTheme } from "@/hooks/useTheme";
import { REDUCED_FADE_TRANSITION, SPRING_GENTLE } from "@/lib/motion";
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

  const reduced = Boolean(useReducedMotion());
  const [enteredWorkspace, setEnteredWorkspace] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [activeCitation, setActiveCitation] = useState<{
    citation: Citation;
    index: number;
    layoutId: string;
    answerText?: string;
    autoOpenSource?: boolean;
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
    (
      citation: Citation,
      index: number,
      layoutId: string,
      answerText?: string,
      autoOpenSource = false
    ) => {
      setActiveCitation({ citation, index, layoutId, answerText, autoOpenSource });
    },
    []
  );

  const handleUploadFromLanding = useCallback(
    (files: FileList | File[]) => {
      setEnteredWorkspace(true);
      void uploadFiles(files);
    },
    [uploadFiles]
  );

  const backdropIntensity = !enteredWorkspace
    ? "hero"
    : documents.length > 0
      ? "ambient"
      : "workspace";

  return (
    <MotionConfig reducedMotion="user">
      <LayoutGroup>
        <div
          className="relative flex min-h-dvh w-full overflow-x-hidden bg-black"
          style={{
            color: "var(--text-primary)",
          }}
        >
          <CosmicVideoBackdrop
            intensity={backdropIntensity}
            paused={Boolean(activeCitation)}
          />

          <AnimatePresence mode="wait">
            {!enteredWorkspace ? (
              <LandingOverlay
                key="landing-hero"
                hasDocuments={documents.length > 0}
                documentCount={documents.length}
                healthStatus={healthStatus}
                onEnterWorkspace={() => setEnteredWorkspace(true)}
                onUploadAndEnter={handleUploadFromLanding}
              />
            ) : (
              <motion.div
                key="workspace-shell"
                initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.99 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.99 }}
                transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_GENTLE}
                className="relative z-10 flex h-dvh w-full overflow-hidden"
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
                  onShowIntro={() => setEnteredWorkspace(false)}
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
                  autoOpenSource={activeCitation?.autoOpenSource}
                  onClose={handleCloseCitation}
                />
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </LayoutGroup>
    </MotionConfig>
  );
}
