export type Workspace = "uploads" | "fastapi";
export type SidebarWorkspace = Workspace | "study" | "galaxy";
export type SearchMode = "auto" | "standard" | "exhaustive";
export type ThemePreference = "system" | "light" | "dark";
export type StudyMarks = 3 | 5 | 10;
export type StudyTab = "answer" | "bank" | "quiz" | "flashcards";
export type CoverageStatus = "covered" | "partial" | "not_covered";
export type QuizDifficulty = "easy" | "medium" | "hard";
export type FlashcardRating = "again" | "good" | "easy";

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

export type SimplifyLanguage = "english" | "hindi" | "marathi";

export interface SimplifyResponse {
  simplified_text: string;
  language: SimplifyLanguage;
}

export interface ChatRequestPayload {
  question: string;
  workspace: Workspace;
  doc_ids?: string[];
  history?: HistoryMessage[];
  mode?: SearchMode;
  allow_general?: boolean;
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
  filename: string;
  progress: number;
  status: "uploading" | "done" | "error";
  note?: string;
  error?: string;
}

export interface StudyPoint {
  text: string;
  citations: Citation[];
}

export interface StudySection {
  heading: string;
  points: StudyPoint[];
}

export interface StudyAnswerResponse {
  question: string;
  marks: StudyMarks;
  status: "covered" | "not_covered";
  explanation: string;
  definition: string;
  intro: string;
  sections: StudySection[];
  example: StudyPoint | null;
  conclusion: string;
  citations: Citation[];
  retrieval_scores: number[];
}

export interface StudyBankItem {
  index: number;
  question: string;
  status: CoverageStatus;
  top_score: number;
  reason: string;
  matched_sources: string[];
}

export interface StudyBankResponse {
  items: StudyBankItem[];
  total_parsed: number;
  truncated: boolean;
  summary: Record<CoverageStatus, number>;
}

export interface StudyBankAnswerResponse {
  answers: StudyAnswerResponse[];
}

export interface StudyQuizQuestion {
  question: string;
  options: string[];
  correct_index: number;
  explanation: string;
  citations: Citation[];
}

export interface StudyQuizResponse {
  questions: StudyQuizQuestion[];
  dropped: number;
  requested: number;
  difficulty: QuizDifficulty;
}

export interface StudyFlashcard {
  id: string;
  question: string;
  answer: string;
  citations: Citation[];
}

export interface StudyFlashcardsResponse {
  cards: StudyFlashcard[];
  dropped: number;
  requested: number;
}

export interface FlashcardReviewState {
  intervalIndex: number;
  intervalDays: number;
  dueAt: string;
  lastRating: FlashcardRating;
  reps: number;
}
