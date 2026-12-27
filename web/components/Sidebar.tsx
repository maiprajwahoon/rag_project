"use client";

import { useState } from "react";
import {
  Check,
  FileStack,
  FolderOpen,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

import type { HealthStatus } from "@/hooks/useHealth";
import { APP_NAME } from "@/lib/constants";
import {
  PRESS_TAP,
  REDUCED_FADE_TRANSITION,
  SPRING_GENTLE,
  SPRING_SNAPPY,
} from "@/lib/motion";
import type {
  Conversation,
  DocumentSummary,
  SidebarWorkspace,
  ThemePreference,
  UploadingFileItem,
} from "@/lib/types";

import { DocumentsPanel } from "./DocumentsPanel";
import { HealthBadge } from "./HealthBadge";
import { PixelCatLogo } from "./PixelCatLogo";
import { ThemeToggle } from "./ThemeToggle";

interface SidebarProps {
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onGoHome?: () => void;
  conversations: Conversation[];
  activeConversationId: string | null;
  workspace: SidebarWorkspace;
  onNewChat: () => void;
  onSelectConversation: (id: string) => void;
  onRenameConversation: (id: string, title: string) => void;
  onDeleteConversation: (id: string) => void;
  onChangeWorkspace: (workspace: SidebarWorkspace) => void;
  documents: DocumentSummary[];
  selectedDocIds: string[];
  uploads: UploadingFileItem[];
  docsLoading: boolean;
  docsError: string | null;
  onUploadFiles: (files: FileList | File[]) => void;
  onDismissUpload: (id: string) => void;
  onToggleDocSelection: (docId: string) => void;
  onClearDocSelection: () => void;
  onDeleteDocument: (docId: string) => void;
  onDeleteAllData: () => Promise<void>;
  healthStatus: HealthStatus;
  onRefreshHealth: () => void;
  themePreference: ThemePreference;
  onCycleTheme: () => void;
}

export function Sidebar({
  mobileOpen,
  onCloseMobile,
  onGoHome,
  conversations,
  activeConversationId,
  workspace,
  onNewChat,
  onSelectConversation,
  onRenameConversation,
  onDeleteConversation,
  onChangeWorkspace,
  documents,
  selectedDocIds,
  uploads,
  docsLoading,
  docsError,
  onUploadFiles,
  onDismissUpload,
  onToggleDocSelection,
  onClearDocSelection,
  onDeleteDocument,
  onDeleteAllData,
  healthStatus,
  onRefreshHealth,
  themePreference,
  onCycleTheme,
}: SidebarProps) {
  const reduced = useReducedMotion();
  const [collapsed, setCollapsed] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");

  const startRename = (conv: Conversation) => {
    setEditingId(conv.id);
    setDraftTitle(conv.title);
  };

  const commitRename = (id: string) => {
    onRenameConversation(id, draftTitle);
    setEditingId(null);
  };

  const renderFullSidebar = (isMobile: boolean) => (
    <div className="glass-surface flex h-full flex-col border-r">
      <div
        className="flex items-center justify-between border-b px-4 py-3.5"
        style={{ borderColor: "var(--border-hairline)" }}
      >
        <button
          type="button"
          onClick={() => {
            onGoHome?.();
            onCloseMobile();
          }}
          title="Back to Meow Doc landing"
          className="flex items-center gap-2.5 rounded-xl px-1 py-1 text-left transition hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          <span
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border shadow-xs"
            style={{
              backgroundColor: "#edefec",
              borderColor: "var(--border-hairline)",
              color: "#0e0f0e",
            }}
          >
            <PixelCatLogo className="h-4 w-4" />
          </span>
          <span
            className="font-pixel text-xs uppercase tracking-[0.05em]"
            style={{ color: "var(--text-primary)" }}
          >
            {APP_NAME}
          </span>
        </button>

        {isMobile ? (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close sidebar"
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl hover:bg-[var(--bg-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : (
          <motion.button
            type="button"
            whileTap={reduced ? undefined : PRESS_TAP}
            onClick={() => setCollapsed(true)}
            aria-label="Collapse sidebar"
            title="Collapse sidebar"
            className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-xl transition hover:bg-[var(--bg-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
          </motion.button>
        )}
      </div>

      <div className="p-3">
        <motion.button
          type="button"
          whileHover={reduced ? undefined : { y: -1 }}
          whileTap={reduced ? undefined : PRESS_TAP}
          onClick={() => {
            onNewChat();
            onCloseMobile();
          }}
          className="accent-gradient flex min-h-[44px] w-full items-center justify-center gap-2 rounded-2xl px-3.5 text-xs font-semibold text-white transition hover:brightness-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] sm:min-h-[40px]"
          style={{ boxShadow: "var(--shadow-sm)" }}
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>New chat</span>
        </motion.button>
      </div>

      <div className="px-3 pb-3">
        <p
          className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-tertiary)" }}
        >
          Workspace
        </p>
        <div
          role="group"
          aria-label="Workspace selector"
          className="grid grid-cols-2 gap-1 rounded-2xl border p-1 sm:grid-cols-4"
          style={{
            backgroundColor: "var(--bg-elevated)",
            borderColor: "var(--border-hairline)",
          }}
        >
          {(
            [
              { id: "uploads", label: "My docs" },
              { id: "study", label: "Study" },
              { id: "galaxy", label: "Galaxy" },
              { id: "fastapi", label: "FastAPI" },
            ] as const
          ).map((item) => (
            <motion.button
              key={item.id}
              type="button"
              whileTap={reduced ? undefined : PRESS_TAP}
              onClick={() => onChangeWorkspace(item.id)}
              aria-pressed={workspace === item.id}
              className="min-h-[36px] rounded-xl px-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              style={
                workspace === item.id
                  ? {
                    backgroundColor: "var(--bg-surface-solid)",
                    color: "var(--text-primary)",
                    boxShadow: "var(--shadow-sm)",
                  }
                  : { color: "var(--text-secondary)" }
              }
            >
              {item.label}
            </motion.button>
          ))}
        </div>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto px-3 pb-4">
        <section aria-label="Conversations">
          <h2
            className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider"
            style={{ color: "var(--text-tertiary)" }}
          >
            Chats
          </h2>
          <ul className="space-y-1">
            <AnimatePresence initial={false}>
              {conversations.map((conv) => {
                const isActive = conv.id === activeConversationId;
                const isEditing = editingId === conv.id;
                return (
                  <motion.li
                    key={conv.id}
                    layout={!reduced}
                    initial={reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
                    transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_SNAPPY}
                    className="group flex min-h-[40px] items-center gap-1 overflow-hidden rounded-xl px-2 py-1 text-xs transition"
                    style={{
                      backgroundColor: isActive
                        ? "var(--bg-surface-solid)"
                        : "transparent",
                      color: isActive
                        ? "var(--text-primary)"
                        : "var(--text-secondary)",
                      boxShadow: isActive ? "var(--shadow-sm)" : undefined,
                      fontWeight: isActive ? 500 : 400,
                    }}
                  >
                    {isEditing ? (
                      <div className="flex flex-1 items-center gap-1">
                        <input
                          type="text"
                          value={draftTitle}
                          onChange={(e) => setDraftTitle(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") commitRename(conv.id);
                            if (e.key === "Escape") setEditingId(null);
                          }}
                          aria-label="Conversation title"
                          autoFocus
                          className="min-w-0 flex-1 rounded-lg border px-2 py-1 text-xs focus:outline-none"
                          style={{
                            borderColor: "var(--accent)",
                            backgroundColor: "var(--bg-surface-solid)",
                            color: "var(--text-primary)",
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => commitRename(conv.id)}
                          aria-label="Save title"
                          className="p-1 text-emerald-500"
                        >
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          aria-label="Cancel rename"
                          className="p-1"
                          style={{ color: "var(--text-tertiary)" }}
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            onSelectConversation(conv.id);
                            onCloseMobile();
                          }}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        >
                          <MessageSquare
                            className="h-3.5 w-3.5 shrink-0 opacity-60"
                            aria-hidden="true"
                          />
                          <span className="truncate">{conv.title}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => startRename(conv)}
                          aria-label={`Rename ${conv.title}`}
                          className="rounded-lg p-1 opacity-0 transition hover:bg-[var(--bg-elevated)] group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                          style={{ color: "var(--text-tertiary)" }}
                        >
                          <Pencil className="h-3 w-3" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteConversation(conv.id)}
                          aria-label={`Delete ${conv.title}`}
                          className="rounded-lg p-1 opacity-0 transition hover:bg-rose-500/10 hover:text-rose-500 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                          style={{ color: "var(--text-tertiary)" }}
                        >
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </>
                    )}
                  </motion.li>
                );
              })}
            </AnimatePresence>
          </ul>
        </section>

        {workspace === "uploads" || workspace === "study" ? (
          <DocumentsPanel
            documents={documents}
            selectedDocIds={selectedDocIds}
            uploads={uploads}
            loading={docsLoading}
            error={docsError}
            onUploadFiles={onUploadFiles}
            onDismissUpload={onDismissUpload}
            onToggleSelect={onToggleDocSelection}
            onClearSelection={onClearDocSelection}
            onDeleteDocument={onDeleteDocument}
            onDeleteAllData={onDeleteAllData}
          />
        ) : (
          <div
            className="rounded-2xl border p-3.5 text-xs"
            style={{
              backgroundColor: "var(--bg-surface-solid)",
              borderColor: "var(--border-hairline)",
              color: "var(--text-secondary)",
            }}
          >
            <div
              className="flex items-center gap-2 font-medium"
              style={{ color: "var(--text-primary)" }}
            >
              <FileStack className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
              <span>FastAPI docs (demo)</span>
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed">
              Searching the built-in FastAPI documentation index. Switch back to
              My documents anytime to upload and chat over your own files.
            </p>
          </div>
        )}
      </div>

      <div
        className="flex items-center justify-between border-t px-3 py-2.5"
        style={{ borderColor: "var(--border-hairline)" }}
      >
        <HealthBadge status={healthStatus} onRefresh={onRefreshHealth} />
        <ThemeToggle preference={themePreference} onCycle={onCycleTheme} />
      </div>
    </div>
  );

  const renderCollapsedRail = () => (
    <div className="glass-surface flex h-full flex-col items-center justify-between border-r py-3.5">
      <div className="flex flex-col items-center gap-3">
        <motion.button
          type="button"
          whileTap={reduced ? undefined : PRESS_TAP}
          onClick={() => setCollapsed(false)}
          aria-label="Expand sidebar"
          title="Expand sidebar"
          className="inline-flex h-10 w-10 items-center justify-center rounded-xl transition hover:bg-[var(--bg-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          style={{ color: "var(--text-secondary)" }}
        >
          <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
        </motion.button>

        <motion.button
          type="button"
          whileTap={reduced ? undefined : PRESS_TAP}
          onClick={onNewChat}
          aria-label="New chat"
          title="New chat"
          className="accent-gradient inline-flex h-10 w-10 items-center justify-center rounded-xl text-white transition hover:brightness-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          style={{ boxShadow: "var(--shadow-sm)" }}
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
        </motion.button>

        <motion.button
          type="button"
          whileTap={reduced ? undefined : PRESS_TAP}
          onClick={() => setCollapsed(false)}
          aria-label={`Documents (${documents.length})`}
          title={`Documents (${documents.length})`}
          className="relative inline-flex h-10 w-10 items-center justify-center rounded-xl transition hover:bg-[var(--bg-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          style={{ color: "var(--text-secondary)" }}
        >
          <FolderOpen className="h-4 w-4" aria-hidden="true" />
          {documents.length > 0 && (
            <span className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--accent)] px-1 text-[9px] font-bold text-white">
              {documents.length}
            </span>
          )}
        </motion.button>
      </div>

      <div className="flex flex-col items-center gap-2">
        <HealthBadge
          status={healthStatus}
          onRefresh={onRefreshHealth}
          compact
        />
        <ThemeToggle
          preference={themePreference}
          onCycle={onCycleTheme}
          compact
        />
      </div>
    </div>
  );

  return (
    <>
      <motion.aside
        initial={false}
        animate={{ width: collapsed ? 72 : 304 }}
        transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_GENTLE}
        className="hidden shrink-0 overflow-hidden lg:block"
      >
        {collapsed ? renderCollapsedRail() : renderFullSidebar(false)}
      </motion.aside>

      <AnimatePresence>
        {mobileOpen && (
          <div className="fixed inset-0 z-40 flex lg:hidden">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={REDUCED_FADE_TRANSITION}
              className="fixed inset-0 bg-black/35 backdrop-blur-xs"
              onClick={onCloseMobile}
              aria-hidden="true"
            />
            <motion.aside
              role="dialog"
              aria-modal="true"
              aria-label="Sidebar navigation"
              initial={reduced ? { opacity: 0 } : { x: "-100%" }}
              animate={reduced ? { opacity: 1 } : { x: 0 }}
              exit={reduced ? { opacity: 0 } : { x: "-100%" }}
              transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_GENTLE}
              drag={reduced ? false : "x"}
              dragConstraints={{ left: -320, right: 0 }}
              dragElastic={0.1}
              onDragEnd={(_, info) => {
                if (info.offset.x < -80 || info.velocity.x < -300) {
                  onCloseMobile();
                }
              }}
              className="relative z-10 flex h-full w-80 max-w-[85vw] flex-col shadow-2xl"
            >
              {renderFullSidebar(true)}
            </motion.aside>
          </div>
        )}
      </AnimatePresence>
    </>
  );
}
