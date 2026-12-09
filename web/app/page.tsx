"use client";

import { useCallback, useState } from "react";

import { ChatArea } from "@/components/ChatArea";
import { CitationDrawer } from "@/components/CitationDrawer";
import { Sidebar } from "@/components/Sidebar";
import { useChat } from "@/hooks/useChat";
import { useConversations } from "@/hooks/useConversations";
import { useDocuments } from "@/hooks/useDocuments";
import { useHealth } from "@/hooks/useHealth";
import { useSession } from "@/hooks/useSession";
import { useTheme } from "@/hooks/useTheme";
import type { Citation, Workspace } from "@/lib/types";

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
    clearAllConversations,
  } = useConversations();

  const {
    isSending,
    thinkingPhase,
    isColdStart,
    animatedMessageId,
    sendQuestion,
    retryLast,
  } = useChat({
    sessionId,
    activeConversation,
    selectedDocIds,
    appendMessage,
  });

  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [activeCitation, setActiveCitation] = useState<{
    citation: Citation;
    index: number;
  } | null>(null);

  const handleChangeWorkspace = useCallback(
    (workspace: Workspace) => {
      if (!activeConversation) return;
      setConversationWorkspace(activeConversation.id, workspace);
    },
    [activeConversation, setConversationWorkspace]
  );

  const handleDeleteAllData = useCallback(async () => {
    await clearAllData();
    clearAllConversations();
  }, [clearAllData, clearAllConversations]);

  const handleSelectCitation = useCallback(
    (citation: Citation, index: number) => {
      setActiveCitation({ citation, index });
    },
    []
  );

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-white text-zinc-900 dark:bg-zinc-900 dark:text-zinc-100">
      <Sidebar
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        conversations={conversations}
        activeConversationId={activeConversation?.id ?? null}
        workspace={activeConversation?.workspace ?? "uploads"}
        onNewChat={() => createConversation()}
        onSelectConversation={selectConversation}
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

      <ChatArea
        conversation={activeConversation}
        selectedDocCount={selectedDocIds.length}
        isSending={isSending}
        thinkingPhase={thinkingPhase}
        isColdStart={isColdStart}
        animatedMessageId={animatedMessageId}
        themePreference={themePreference}
        onCycleTheme={cycleTheme}
        onOpenMobileSidebar={() => setMobileSidebarOpen(true)}
        onSendQuestion={(q) => void sendQuestion(q)}
        onRetryLast={retryLast}
        onSelectCitation={handleSelectCitation}
      />

      <CitationDrawer
        citation={activeCitation?.citation ?? null}
        citationIndex={activeCitation?.index ?? null}
        onClose={() => setActiveCitation(null)}
      />
    </div>
  );
}
