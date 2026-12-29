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
import { APP_NAME } from "@/lib/constants";
import {
  PRESS_TAP,
  REDUCED_FADE_TRANSITION,
  SPRING_GENTLE,
} from "@/lib/motion";
import type {
  DocumentSummary,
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
  themePreference,
  onCycleTheme,
  onShowIntro,
}: SidebarProps) {
  const reduced = useReducedMotion();
  const [collapsed, setCollapsed] = useState(false);

  const renderFullSidebar = (isMobile: boolean) => (
    <div className="glass-surface flex h-full flex-col border-r">
      <div
        className="flex items-center justify-between border-b px-4 py-3.5"
        style={{ borderColor: "var(--border-hairline)" }}
      >
        <button
          type="button"
          onClick={onShowIntro}
          disabled={!onShowIntro}
          title={onShowIntro ? "View cosmic landing" : undefined}
          className="flex items-center gap-2.5 rounded-xl px-1 py-0.5 text-left transition hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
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
            className="font-mono text-xs font-semibold uppercase tracking-[0.12em]"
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

      <div className="flex-1 overflow-y-auto px-3 py-4">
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
        animate={{ width: collapsed ? 72 : 300 }}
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
