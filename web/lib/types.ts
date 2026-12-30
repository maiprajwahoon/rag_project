export type Workspace = "uploads";
export type SidebarWorkspace = "galaxy";
export type ThemePreference = "system" | "light" | "dark";

export type DocumentIndexingStatus = "processing" | "ready" | "failed";

export interface UploadResponse {
  doc_id: string;
  filename: string;
  chunks: number;
  deduplicated?: boolean;
  replaced?: boolean;
  status?: DocumentIndexingStatus;
}

export interface DocumentSummary {
  doc_id: string;
  filename: string;
  chunks: number;
  uploaded_at: string;
  content_hash?: string | null;
  status?: DocumentIndexingStatus;
  progress?: number;
  error?: string | null;
}

export interface IndexingStatusResponse {
  doc_id: string;
  filename: string;
  status: DocumentIndexingStatus;
  progress: number;
  chunks: number;
  error: string | null;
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
  retrieval_score?: number | null;
  retrieval_rank?: number | null;
  page_number?: number | null;
  char_start?: number | null;
  char_end?: number | null;
}

export interface SourceChunkSpan {
  chunk_id: string;
  chunk_index: number;
  heading_path: string;
  page_number?: number | null;
  char_start?: number | null;
  char_end?: number | null;
  local_start: number;
  local_end: number;
  text: string;
}

export interface DocumentSourceBlock {
  key: string;
  page_number?: number | null;
  heading_path: string;
  text: string;
  chunks: SourceChunkSpan[];
}

export interface DocumentSourceResponse {
  doc_id: string;
  filename: string;
  has_pages: boolean;
  has_pdf?: boolean;
  blocks: DocumentSourceBlock[];
}

export interface GalaxyDocumentOption {
  doc_id: string;
  filename: string;
  chunks: number;
}

export interface GalaxyCluster {
  cluster_id: number;
  label: string;
  color: string;
  count: number;
}

export interface GalaxyGroup {
  doc_id: string;
  filename: string;
  color: string;
  granularity: "sentence" | "chunk";
  chunk_count: number;
  star_count: number;
  center_x: number;
  center_y: number;
  center_z: number;
  radius: number;
}

export interface GalaxyStar {
  star_id: string;
  chunk_id: string;
  doc_id: string;
  filename: string;
  heading_path: string;
  page_number?: number | null;
  char_start?: number | null;
  char_end?: number | null;
  text: string;
  highlight: string;
  x: number;
  y: number;
  z: number;
  cluster_id: number;
  cluster_label: string;
  color: string;
  score?: number | null;
  matched: boolean;
}

export interface GalaxyResponse {
  granularity: "sentence" | "chunk";
  total_chunks: number;
  total_stars: number;
  query: string | null;
  documents: GalaxyDocumentOption[];
  galaxies?: GalaxyGroup[];
  clusters: GalaxyCluster[];
  stars: GalaxyStar[];
}

export interface ChatRequestPayload {
  question: string;
  workspace: Workspace;
  doc_ids?: string[];
  history?: HistoryMessage[];
  allow_general?: boolean;
}

export interface ReplayCandidate {
  chunk_id: string;
  filename: string;
  page_number?: number | null;
  heading_path?: string;
  score: number;
  score_label?: string;
}

export interface ReplayStage {
  id: string;
  label: string;
  detail: string;
  candidates: ReplayCandidate[];
}

export interface ReplayTrace {
  stages: ReplayStage[];
  sent_chunk_ids: string[];
  cited_chunk_ids: string[];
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
  replay_trace?: ReplayTrace | null;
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

export interface ClaimVerification {
  sentence: string;
  score: number;
  supported: boolean;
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
  claims?: ClaimVerification[];
  searchMode?: string;
  replayTrace?: ReplayTrace | null;
  isStreaming?: boolean;
  isVerifying?: boolean;
  aborted?: boolean;
  streamStatus?: string;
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
  docId?: string;
  filename: string;
  progress: number;
  status: "uploading" | "done" | "error";
  note?: string;
  error?: string;
}
