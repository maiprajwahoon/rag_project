"use client";

import dynamic from "next/dynamic";
import { useCallback, useState } from "react";
import { AnimatePresence, LayoutGroup, MotionConfig, motion } from "motion/react";

import { CatVideoBackdrop } from "@/components/CatVideoBackdrop";
import { ChatArea } from "@/components/ChatArea";
import { LandingHero } from "@/components/LandingHero";
import { Sidebar } from "@/components/Sidebar";
import { SPRING_GENTLE } from "@/lib/motion";
import { useChat } from "@/hooks/useChat";
import { useConversations } from "@/hooks/useConversations";
import { useDocuments } from "@/hooks/useDocuments";
import { useHealth } from "@/hooks/useHealth";
import { useSession } from "@/hooks/useSession";
import { useTheme } from "@/hooks/useTheme";
import type { Citation, SidebarWorkspace } from "@/lib/types";

const CitationDrawer = dynamic(
  () =>
    import("@/components/CitationDrawer").then((mod) => mod.CitationDrawer),
  { ssr: false }
);

const StudyWorkspace = dynamic(
  () =>
    import("@/components/study/StudyWorkspace").then(
      (mod) => mod.StudyWorkspace
    ),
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
    conversations,
    activeConversation,
    createConversation,
    selectConversation,
    renameConversation,
    deleteConversation,
    setConversationWorkspace,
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
    animatedMessageId,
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

  const [showLanding, setShowLanding] = useState(true);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [studyMode, setStudyMode] = useState(false);
  const [galaxyMode, setGalaxyMode] = useState(false);
  const [activeCitation, setActiveCitation] = useState<{
    citation: Citation;
    index: number;
    layoutId: string;
    answerText?: string;
  } | null>(null);

  const sidebarWorkspace: SidebarWorkspace = galaxyMode
    ? "galaxy"
    : studyMode
      ? "study"
      : activeConversation?.workspace ?? "uploads";

  const handleChangeWorkspace = useCallback(
    (workspace: SidebarWorkspace) => {
      if (workspace === "galaxy") {
        setGalaxyMode(true);
        setStudyMode(false);
        return;
      }
      if (workspace === "study") {
        setStudyMode(true);
        setGalaxyMode(false);
        return;
      }
      setStudyMode(false);
      setGalaxyMode(false);
      if (!activeConversation) return;
      setConversationWorkspace(activeConversation.id, workspace);
    },
    [activeConversation, setConversationWorkspace]
  );

  const handleAskAnyway = useCallback(
    (question: string) => {
      setStudyMode(false);
      setGalaxyMode(false);
      if (activeConversation && activeConversation.workspace !== "uploads") {
        setConversationWorkspace(activeConversation.id, "uploads");
      }
      void sendQuestion(question, { workspaceOverride: "uploads" });
    },
    [activeConversation, setConversationWorkspace, sendQuestion]
  );

  const handleDeleteAllData = useCallback(async () => {
    await clearAllData();
    clearAllConversations();
  }, [clearAllData, clearAllConversations]);

  const handleEnterWorkspace = useCallback(
    (target?: SidebarWorkspace) => {
      if (target) {
        handleChangeWorkspace(target);
      }
      setShowLanding(false);
    },
    [handleChangeWorkspace]
  );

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

  const handleReturnFromGalaxy = useCallback(() => {
    setGalaxyMode(false);
  }, []);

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
          className="relative min-h-dvh w-full overflow-hidden"
          style={{ backgroundColor: "#edefec", color: "var(--text-primary)" }}
        >
          {/* Persistent live looping cat background across hero and mirror workspace */}
          <CatVideoBackdrop dimmed={!showLanding} />

          <AnimatePresence mode="wait" initial={false}>
            {showLanding ? (
              <motion.div
                key="landing-view"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, scale: 0.985 }}
                transition={SPRING_GENTLE}
                className="relative z-10 w-full"
              >
                <LandingHero
                  withBackground={false}
                  onEnterWorkspace={handleEnterWorkspace}
                  themePreference={themePreference}
                  onCycleTheme={cycleTheme}
                />
              </motion.div>
            ) : (
              <motion.div
                key="workspace-view"
                initial={{ opacity: 0, scale: 0.98, y: 10 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.98, y: 10 }}
                transition={SPRING_GENTLE}
                className="relative z-10 flex h-dvh w-full p-0 sm:p-3 lg:p-4"
              >
                <div
                  className="mirror-glass flex h-full w-full overflow-hidden sm:rounded-2xl sm:border"
                  style={{ borderColor: "var(--border-hairline)" }}
                >
                  <Sidebar
                    mobileOpen={mobileSidebarOpen}
                    onCloseMobile={() => setMobileSidebarOpen(false)}
                    onGoHome={() => setShowLanding(true)}
                    conversations={conversations}
                    activeConversationId={activeConversation?.id ?? null}
                    workspace={sidebarWorkspace}
                    onNewChat={() => {
                      setStudyMode(false);
                      setGalaxyMode(false);
                      createConversation();
                    }}
                    onSelectConversation={(id) => {
                      setStudyMode(false);
                      setGalaxyMode(false);
                      selectConversation(id);
                    }}
                    onRenameConversation={renameConversation}
                    onDeleteConversation={deleteConversation}
                    onChangeWorkspace={handleChangeWorkspace}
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

                  {galaxyMode ? (
                    <GalaxyWorkspace
                      sessionId={sessionId}
                      hasDocuments={documents.length > 0}
                      selectedDocIds={selectedDocIds}
                      activeConversation={activeConversation}
                      paused={Boolean(activeCitation)}
                      themePreference={themePreference}
                      onCycleTheme={cycleTheme}
                      onOpenMobileSidebar={handleOpenMobileSidebar}
                      onSelectCitation={handleSelectCitation}
                      onReturnToChat={handleReturnFromGalaxy}
                    />
                  ) : studyMode ? (
                    <StudyWorkspace
                      sessionId={sessionId}
                      hasDocuments={documents.length > 0}
                      selectedDocIds={selectedDocIds}
                      themePreference={themePreference}
                      onCycleTheme={cycleTheme}
                      onOpenMobileSidebar={handleOpenMobileSidebar}
                      onSelectCitation={handleSelectCitation}
                      onAskAnyway={handleAskAnyway}
                    />
                  ) : (
                    <ChatArea
                      sessionId={sessionId}
                      conversation={activeConversation}
                      selectedDocCount={selectedDocIds.length}
                      searchMode={searchMode}
                      onChangeSearchMode={setSearchMode}
                      isSending={isSending}
                      thinkingPhase={thinkingPhase}
                      isColdStart={isColdStart}
                      animatedMessageId={animatedMessageId}
                      activeCitationLayoutId={activeCitation?.layoutId ?? null}
                      themePreference={themePreference}
                      onCycleTheme={cycleTheme}
                      onOpenMobileSidebar={handleOpenMobileSidebar}
                      onUploadFiles={uploadFiles}
                      onSendQuestion={handleSendQuestion}
                      onStopStreaming={stopStreaming}
                      onRetryLast={retryLast}
                      onSelectCitation={handleSelectCitation}
                    />
                  )}

                  <CitationDrawer
                    citation={activeCitation?.citation ?? null}
                    citationIndex={activeCitation?.index ?? null}
                    answerText={activeCitation?.answerText}
                    layoutId={activeCitation?.layoutId}
                    sessionId={sessionId}
                    onClose={handleCloseCitation}
                  />
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </LayoutGroup>
    </MotionConfig>
  );
}
