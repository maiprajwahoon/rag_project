export type Workspace = "uploads" | "fastapi";
export type SearchMode = "auto" | "standard" | "exhaustive";
export type ThemePreference = "system" | "light" | "dark";

export interface UploadResponse {
  doc_id: string;
  filename: string;
  chunks: number;
  deduplicated?: boolean;
  replaced?: boolean;
}

export interface DocumentSummary {
  doc_id: string;
  filename: string;
  chunks: number;
  uploaded_at: string;
  content_hash?: string | null;
}

export interface HistoryMessage {
  role: "user" | "assistant";
  content: string;
}

export interface Citation {
  chunk_id: string;
  source_path: string;
  heading_path: string;
  text: string;
  score?: number | null;
}

export interface ChatRequestPayload {
  question: string;
  workspace: Workspace;
  doc_ids?: string[];
  history?: HistoryMessage[];
  mode?: SearchMode;
}

export interface ChatResponse {
  answer: string;
  refused: boolean;
  refusal_reason: string | null;
  attempts: number;
  retrieval_scores: number[];
  citations: Citation[];
  groundedness_score?: number | null;
  search_mode?: string;
}

export interface HealthResponse {
  status: string;
}

export type ApiErrorKind =
  | "too_large"
  | "unsupported_type"
  | "unreadable"
  | "no_documents"
  | "rate_limited"
  | "bad_gateway"
  | "service_unavailable"
  | "validation"
  | "network"
  | "unknown";

export interface ChatUiError {
  kind: ApiErrorKind;
  message: string;
  retryAfterSeconds?: number;
  retryable: boolean;
}

export interface StoredMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations?: Citation[];
  refused?: boolean;
  refusalReason?: string | null;
  retrievalScores?: number[];
  groundednessScore?: number | null;
  searchMode?: string;
  error?: ChatUiError;
  createdAt: string;
}

export interface Conversation {
  id: string;
  title: string;
  workspace: Workspace;
  messages: StoredMessage[];
  createdAt: string;
  updatedAt: string;
}

export interface UploadingFileItem {
  id: string;
  filename: string;
  progress: number;
  status: "uploading" | "done" | "error";
  note?: string;
  error?: string;
}
