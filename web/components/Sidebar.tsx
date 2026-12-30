"use client";

import { useState } from "react";
import {
  FolderOpen,
  PanelLeftClose,
  PanelLeftOpen,
  X,
} from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

import type { HealthStatus } from "@/hooks/useHealth";
import { PANEL_TRANSITION, REDUCED_FADE_TRANSITION } from "@/lib/motion";
import type {
  DocumentSummary,
  ThemePreference,
  UploadingFileItem,
} from "@/lib/types";

import { BrandMark } from "./BrandMark";
import { DocumentsPanel } from "./DocumentsPanel";
import { HealthBadge } from "./HealthBadge";

interface SidebarProps {
  mobileOpen: boolean;
  onCloseMobile: () => void;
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
  themePreference?: ThemePreference;
  onCycleTheme?: () => void;
  onShowIntro?: () => void;
}

export function Sidebar({
  mobileOpen,
  onCloseMobile,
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
  onShowIntro,
}: SidebarProps) {
  const reduced = useReducedMotion();
  const [collapsed, setCollapsed] = useState(false);

  const renderFullSidebar = (isMobile: boolean) => (
    <div
      className="flex h-full flex-col border-r"
      style={{
        backgroundColor: "var(--bg-canvas)",
        borderColor: "var(--border-hairline)",
      }}
    >
      <div
        className="flex h-16 shrink-0 items-center justify-between border-b px-4"
        style={{ borderColor: "var(--border-hairline)" }}
      >
        <BrandMark
          onClick={onShowIntro}
          title={onShowIntro ? "Back to overview" : undefined}
        />

        {isMobile ? (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close sidebar"
            className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-[10px] transition-[background-color,color,transform] duration-150 ease-out hover:bg-[var(--bg-surface)] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text-primary)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setCollapsed(true)}
            aria-label="Collapse sidebar"
            title="Collapse sidebar"
            className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-[10px] transition-[background-color,color,transform] duration-150 ease-out hover:bg-[var(--bg-surface)] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text-primary)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <PanelLeftClose className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-4">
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
      </div>

      <div
        className="flex h-[72px] shrink-0 items-center justify-between border-t p-4"
        style={{ borderColor: "var(--border-hairline)" }}
      >
        <HealthBadge status={healthStatus} onRefresh={onRefreshHealth} />
      </div>
    </div>
  );

  const renderCollapsedRail = () => (
    <div
      className="flex h-full flex-col items-center justify-between border-r py-4"
      style={{
        backgroundColor: "var(--bg-canvas)",
        borderColor: "var(--border-hairline)",
      }}
    >
      <div className="flex flex-col items-center gap-4">
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          aria-label="Expand sidebar"
          title="Expand sidebar"
          className="inline-flex h-10 w-10 items-center justify-center rounded-[10px] transition-[background-color,color,transform] duration-150 ease-out hover:bg-[var(--bg-surface)] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text-primary)]"
          style={{ color: "var(--text-secondary)" }}
        >
          <PanelLeftOpen className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={() => setCollapsed(false)}
          aria-label={`Documents (${documents.length})`}
          title={`Documents (${documents.length})`}
          className="relative inline-flex h-10 w-10 items-center justify-center rounded-[10px] transition-[background-color,color,transform] duration-150 ease-out hover:bg-[var(--bg-surface)] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text-primary)]"
          style={{ color: "var(--text-secondary)" }}
        >
          <FolderOpen className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          {documents.length > 0 && (
            <span
              className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-[4px] px-1 text-[13px] font-medium"
              style={{
                backgroundColor: "var(--btn-primary-bg)",
                color: "var(--btn-primary-fg)",
              }}
            >
              {documents.length}
            </span>
          )}
        </button>
      </div>

      <HealthBadge
        status={healthStatus}
        onRefresh={onRefreshHealth}
        compact
      />
    </div>
  );

  return (
    <>
      <aside
        className={`hidden shrink-0 overflow-hidden lg:block ${
          collapsed ? "w-16" : "w-60"
        }`}
      >
        {collapsed ? renderCollapsedRail() : renderFullSidebar(false)}
      </aside>

      <AnimatePresence>
        {mobileOpen && (
          <div className="fixed inset-0 z-40 flex lg:hidden">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={REDUCED_FADE_TRANSITION}
              className="fixed inset-0 bg-black/60"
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
              transition={reduced ? REDUCED_FADE_TRANSITION : PANEL_TRANSITION}
              drag={reduced ? false : "x"}
              dragConstraints={{ left: -280, right: 0 }}
              dragElastic={0.1}
              onDragEnd={(_, info) => {
                if (info.offset.x < -80 || info.velocity.x < -300) {
                  onCloseMobile();
                }
              }}
              className="relative z-10 flex h-full w-64 max-w-[85vw] flex-col"
            >
              {renderFullSidebar(true)}
            </motion.aside>
          </div>
        )}
      </AnimatePresence>
    </>
  );
}
