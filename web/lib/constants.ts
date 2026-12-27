import type { Workspace } from "./types";

export const APP_NAME = "Meow Doc";

export const SESSION_STORAGE_KEY = "docchat.session_id";
export const CONVERSATIONS_STORAGE_KEY = "docchat.conversations";
export const THEME_STORAGE_KEY = "docchat.theme";

export const MAX_HISTORY_MESSAGES = 6;
export const DEFAULT_MAX_UPLOAD_MB = 10;
export const COLD_START_NOTICE_MS = 5000;

export const ACCEPTED_EXTENSIONS = [".pdf", ".docx", ".txt", ".md"] as const;
export const ACCEPTED_MIME_STRING =
  ".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown";

export const EXAMPLE_QUESTIONS: Record<Workspace, readonly [string, string, string]> = {
  uploads: [
    "Summarize the main points across my uploaded documents.",
    "What key dates, numbers, or action items are mentioned?",
    "Are there any risks, caveats, or open questions noted in the files?",
  ],
  fastapi: [
    "How do I declare a query parameter with validation?",
    "How does dependency injection work in FastAPI?",
    "How can I return a custom response status code?",
  ],
};
