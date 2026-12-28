"use client";

import { isValidElement, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import ReactMarkdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";

import { PRESS_TAP, REDUCED_FADE_TRANSITION, SPRING_SNAPPY } from "@/lib/motion";

function extractText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractText).join("");
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractText(node.props.children);
  }
  return "";
}

function extractLanguage(node: ReactNode): string {
  if (isValidElement<{ className?: string; children?: ReactNode }>(node)) {
    const match = /language-([a-z0-9_-]+)/i.exec(node.props.className ?? "");
    if (match?.[1]) return match[1].toLowerCase();
  }
  if (Array.isArray(node)) {
    for (const child of node) {
      const lang = extractLanguage(child);
      if (lang !== "code") return lang;
    }
  }
  return "code";
}

function CodeBlockPre({ children }: { children?: ReactNode }) {
  const reduced = useReducedMotion();
  const [copied, setCopied] = useState(false);
  const language = extractLanguage(children);

  const handleCopy = async () => {
    const codeText = extractText(children).replace(/\n$/, "");
    try {
      await navigator.clipboard.writeText(codeText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={REDUCED_FADE_TRANSITION}
      className="group relative my-3 max-w-full min-w-0 overflow-hidden rounded-2xl border bg-[#141417] text-zinc-100"
      style={{
        borderColor: "var(--border-strong)",
        boxShadow: "var(--shadow-sm)",
      }}
    >
      <div className="flex items-center justify-between border-b border-white/10 bg-white/[0.03] px-3.5 py-2">
        <span className="font-mono text-[11px] font-medium lowercase tracking-wide text-zinc-400">
          {language}
        </span>
        <motion.button
          type="button"
          whileTap={reduced ? undefined : PRESS_TAP}
          onClick={handleCopy}
          aria-label="Copy code block"
          className="inline-flex min-h-[28px] items-center gap-1.5 rounded-lg px-2 py-0.5 text-[11px] font-medium text-zinc-300 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          <AnimatePresence mode="wait" initial={false}>
            {copied ? (
              <motion.span
                key="copied"
                initial={reduced ? { opacity: 0 } : { scale: 0.7, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_SNAPPY}
                className="inline-flex items-center gap-1 text-emerald-400"
              >
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Copied</span>
              </motion.span>
            ) : (
              <motion.span
                key="copy"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={REDUCED_FADE_TRANSITION}
                className="inline-flex items-center gap-1"
              >
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Copy</span>
              </motion.span>
            )}
          </AnimatePresence>
        </motion.button>
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed">
        {children}
      </pre>
    </motion.div>
  );
}

interface MarkdownContentProps {
  content: string;
}

export function MarkdownContent({ content }: MarkdownContentProps) {
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={REDUCED_FADE_TRANSITION}
      className="prose-chat max-w-full min-w-0 break-words [overflow-wrap:anywhere] text-[15px] leading-7"
      style={{ color: "var(--text-primary)" }}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeHighlight]}
        components={{
          pre: ({ children }) => <CodeBlockPre>{children}</CodeBlockPre>,
          table: ({ children }) => (
            <div className="w-full max-w-full overflow-x-auto">
              <table>{children}</table>
            </div>
          ),
          code: ({ className, children, ...props }) => {
            const isBlock = Boolean(className && className.includes("language-"));
            if (isBlock) {
              return (
                <code className={`${className ?? ""} font-mono`} {...props}>
                  {children}
                </code>
              );
            }
            return (
              <code
                className="break-words [overflow-wrap:anywhere] rounded-md px-1.5 py-0.5 font-mono text-[13px]"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  color: "var(--text-primary)",
                }}
                {...props}
              >
                {children}
              </code>
            );
          },
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noreferrer noopener"
              className="text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-4 hover:decoration-[var(--accent)]"
            >
              {children}
            </a>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </motion.div>
  );
}
