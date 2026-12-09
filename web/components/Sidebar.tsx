"use client";

import { useState } from "react";
import {
  Check,
  FileStack,
  MessageSquare,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";

import type { HealthStatus } from "@/hooks/useHealth";
import { APP_NAME } from "@/lib/constants";
import type {
  Conversation,
  DocumentSummary,
  ThemePreference,
  UploadingFileItem,
  Workspace,
} from "@/lib/types";

import { DocumentsPanel } from "./DocumentsPanel";
import { HealthBadge } from "./HealthBadge";
import { ThemeToggle } from "./ThemeToggle";

interface SidebarProps {
  mobileOpen: boolean;
  onCloseMobile: () => void;
  conversations: Conversation[];
  activeConversationId: string | null;
  workspace: Workspace;
  onNewChat: () => void;
  onSelectConversation: (id: string) => void;
  onRenameConversation: (id: string, title: string) => void;
  onDeleteConversation: (id: string) => void;
  onChangeWorkspace: (workspace: Workspace) => void;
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

  const content = (
    <div className="flex h-full flex-col bg-zinc-50 dark:bg-zinc-950">
      <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3.5 dark:border-zinc-800">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
          <span className="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            {APP_NAME}
          </span>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close sidebar"
          className="rounded-lg p-1 text-zinc-500 hover:bg-zinc-200 lg:hidden dark:text-zinc-400 dark:hover:bg-zinc-800"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="p-3">
        <button
          type="button"
          onClick={() => {
            onNewChat();
            onCloseMobile();
          }}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-zinc-900 px-3 py-2 text-xs font-semibold text-white transition hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>New chat</span>
        </button>
      </div>

      <div className="px-3 pb-3">
        <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
          Workspace
        </p>
        <div
          role="group"
          aria-label="Workspace selector"
          className="grid grid-cols-2 gap-1 rounded-xl border border-zinc-200 bg-white p-1 dark:border-zinc-800 dark:bg-zinc-900"
        >
          <button
            type="button"
            onClick={() => onChangeWorkspace("uploads")}
            aria-pressed={workspace === "uploads"}
            className={`rounded-lg px-2 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
              workspace === "uploads"
                ? "bg-blue-600 text-white shadow-xs"
                : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
            }`}
          >
            My documents
          </button>
          <button
            type="button"
            onClick={() => onChangeWorkspace("fastapi")}
            aria-pressed={workspace === "fastapi"}
            className={`rounded-lg px-2 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
              workspace === "fastapi"
                ? "bg-blue-600 text-white shadow-xs"
                : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
            }`}
          >
            FastAPI docs (demo)
          </button>
        </div>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto px-3 pb-4">
        <section aria-label="Conversations">
          <h2 className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
            Chats
          </h2>
          <ul className="space-y-1">
            {conversations.map((conv) => {
              const isActive = conv.id === activeConversationId;
              const isEditing = editingId === conv.id;
              return (
                <li
                  key={conv.id}
                  className={`group flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs transition ${
                    isActive
                      ? "bg-zinc-200/80 font-medium text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100"
                      : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-900"
                  }`}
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
                        className="min-w-0 flex-1 rounded border border-blue-500 bg-white px-1.5 py-0.5 text-xs text-zinc-900 focus:outline-none dark:bg-zinc-900 dark:text-zinc-100"
                      />
                      <button
                        type="button"
                        onClick={() => commitRename(conv.id)}
                        aria-label="Save title"
                        className="p-0.5 text-emerald-600"
                      >
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        aria-label="Cancel rename"
                        className="p-0.5 text-zinc-400"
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
                        className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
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
                        className="rounded p-1 text-zinc-400 opacity-0 transition hover:bg-zinc-200 hover:text-zinc-700 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:hover:bg-zinc-700 dark:hover:text-zinc-200"
                      >
                        <Pencil className="h-3 w-3" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteConversation(conv.id)}
                        aria-label={`Delete ${conv.title}`}
                        className="rounded p-1 text-zinc-400 opacity-0 transition hover:bg-zinc-200 hover:text-rose-600 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:hover:bg-zinc-700 dark:hover:text-rose-400"
                      >
                        <Trash2 className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </section>

        {workspace === "uploads" ? (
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
          <div className="rounded-xl border border-zinc-200 bg-white p-3 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
            <div className="flex items-center gap-2 font-medium text-zinc-800 dark:text-zinc-100">
              <FileStack className="h-4 w-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
              <span>FastAPI docs (demo)</span>
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
              Searching the built-in FastAPI documentation index. Switch back to
              My documents anytime to upload and chat over your own files.
            </p>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between border-t border-zinc-200 px-3 py-2.5 dark:border-zinc-800">
        <HealthBadge status={healthStatus} onRefresh={onRefreshHealth} />
        <ThemeToggle preference={themePreference} onCycle={onCycleTheme} />
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden w-80 shrink-0 border-r border-zinc-200 lg:block dark:border-zinc-800">
        {content}
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/40"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Sidebar navigation"
            className="relative z-10 flex h-full w-80 max-w-[85vw] flex-col border-r border-zinc-200 shadow-xl dark:border-zinc-800"
          >
            {content}
          </aside>
        </div>
      )}
    </>
  );
}
