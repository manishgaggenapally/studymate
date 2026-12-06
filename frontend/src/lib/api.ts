export type DocumentStatus = "pending" | "processing" | "ready" | "failed";

export type SummaryStyle =
  | "overview"
  | "cornell"
  | "simple_english"
  | "glossary"
  | "concept_map";

export interface HealthStatus {
  status: "ok" | "degraded";
  ollama_reachable: boolean;
  ollama_base_url: string;
  chat_model: string;
  embed_model: string;
  chat_model_ready: boolean;
  embed_model_ready: boolean;
  detail: string;
}

export interface Notebook {
  id: number;
  title: string;
  description: string;
  created_at: string;
}

export interface Document {
  id: number;
  notebook_id: number;
  filename: string;
  page_count: number;
  status: DocumentStatus;
  error_msg: string | null;
  created_at: string;
}

export interface Citation {
  doc_name: string;
  page_number: number;
  section_title: string;
  excerpt: string;
  score: number;
}

export interface ChatMessage {
  id: number;
  notebook_id: number;
  role: "user" | "assistant" | string;
  content: string;
  citations: Citation[];
  created_at: string;
}

export interface SummaryPoint {
  point: string;
  doc_name: string;
  page_number: number;
}

export interface SummaryResult {
  style: SummaryStyle;
  overview: string;
  points: SummaryPoint[];
  key_topics: string[];
  mermaid_diagram: string | null;
}

export interface SummaryRequest {
  style: SummaryStyle;
  topic: string;
  document_ids: number[] | null;
  page_start: number | null;
  page_end: number | null;
}

export interface Flashcard {
  id: number;
  notebook_id: number;
  front: string;
  back: string;
  doc_name: string;
  page_number: number;
  ease_factor: number;
  interval: number;
  repetitions: number;
  next_review_at: string;
}

export interface QuizQuestion {
  id: number;
  notebook_id: number;
  question: string;
  options: string[];
  correct_index: number;
  explanation: string;
  doc_name: string;
  page_number: number;
}

const API_BASE = (process.env.NEXT_PUBLIC_API_URL ?? "").replace(/\/$/, "");
const WORKSPACE_STORAGE_KEY = "studymate_workspace_id";

function getWorkspaceId(): string {
  if (typeof window === "undefined") {
    return "default";
  }
  const existing = window.localStorage.getItem(WORKSPACE_STORAGE_KEY);
  if (existing && /^[A-Za-z0-9_-]{4,64}$/.test(existing)) {
    return existing;
  }
  const generated =
    typeof window.crypto?.randomUUID === "function"
      ? window.crypto.randomUUID()
      : `ws_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  window.localStorage.setItem(WORKSPACE_STORAGE_KEY, generated);
  return generated;
}

function buildHeaders(extra?: HeadersInit): Headers {
  const headers = new Headers(extra);
  headers.set("X-Workspace-Id", getWorkspaceId());
  return headers;
}

interface ErrorPayload {
  detail?: string;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: buildHeaders(init?.headers),
  });
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const payload = (await response.json()) as ErrorPayload;
      if (payload.detail) {
        message = payload.detail;
      }
    } catch {
      // Ignore non-JSON error body
    }
    throw new Error(message);
  }
  return (await response.json()) as T;
}

export function getDocumentFileUrl(notebookId: number, docId: number): string {
  const ws = encodeURIComponent(getWorkspaceId());
  return `${API_BASE}/api/notebooks/${notebookId}/documents/${docId}/file?workspace_id=${ws}`;
}

export function getFlashcardsExportUrl(notebookId: number): string {
  const ws = encodeURIComponent(getWorkspaceId());
  return `${API_BASE}/api/notebooks/${notebookId}/flashcards/export?workspace_id=${ws}`;
}

export async function fetchHealth(): Promise<HealthStatus> {
  return requestJson<HealthStatus>("/health");
}

export async function fetchNotebooks(): Promise<Notebook[]> {
  return requestJson<Notebook[]>("/api/notebooks");
}

export async function fetchNotebook(notebookId: number): Promise<Notebook> {
  return requestJson<Notebook>(`/api/notebooks/${notebookId}`);
}

export async function createNotebook(title: string, description = ""): Promise<Notebook> {
  return requestJson<Notebook>("/api/notebooks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title, description }),
  });
}

export async function deleteNotebook(notebookId: number): Promise<void> {
  await requestJson<{ status: string }>(`/api/notebooks/${notebookId}`, {
    method: "DELETE",
  });
}

export async function fetchDocuments(notebookId: number): Promise<Document[]> {
  return requestJson<Document[]>(`/api/notebooks/${notebookId}/documents`);
}

export async function uploadNotebookPdfs(notebookId: number, files: File[]): Promise<Document[]> {
  const formData = new FormData();
  for (const file of files) {
    formData.append("files", file);
  }
  return requestJson<Document[]>(`/api/notebooks/${notebookId}/documents`, {
    method: "POST",
    body: formData,
  });
}

export async function deleteNotebookDocument(notebookId: number, docId: number): Promise<void> {
  await requestJson<{ status: string }>(`/api/notebooks/${notebookId}/documents/${docId}`, {
    method: "DELETE",
  });
}

export async function fetchMessages(notebookId: number): Promise<ChatMessage[]> {
  return requestJson<ChatMessage[]>(`/api/notebooks/${notebookId}/messages`);
}

export interface ChatStreamHandlers {
  onStatus?: (stage: string, message: string) => void;
  onCitations: (citations: Citation[]) => void;
  onToken: (token: string) => void;
  onDone: (messageId: number | null, citations: Citation[]) => void;
  onError: (detail: string) => void;
}

export async function streamNotebookChat(
  notebookId: number,
  question: string,
  documentIds: number[] | null,
  handlers: ChatStreamHandlers,
): Promise<void> {
  const response = await fetch(`${API_BASE}/api/notebooks/${notebookId}/chat`, {
    method: "POST",
    headers: buildHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ question, document_ids: documentIds }),
  });

  if (!response.ok || !response.body) {
    let message = `Chat request failed (${response.status})`;
    try {
      const payload = (await response.json()) as ErrorPayload;
      if (payload.detail) {
        message = payload.detail;
      }
    } catch {
      // Ignore parse errors
    }
    throw new Error(message);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const processBlock = (block: string) => {
    let eventName = "message";
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (dataLines.length === 0) return;
    const rawData = dataLines.join("\n");

    if (eventName === "status") {
      const parsed = JSON.parse(rawData) as { stage: string; message: string };
      handlers.onStatus?.(parsed.stage, parsed.message);
    } else if (eventName === "citations") {
      handlers.onCitations(JSON.parse(rawData) as Citation[]);
    } else if (eventName === "token") {
      const parsed = JSON.parse(rawData) as { token: string };
      handlers.onToken(parsed.token);
    } else if (eventName === "done") {
      const parsed = JSON.parse(rawData) as { message_id: number | null; citations: Citation[] };
      handlers.onDone(parsed.message_id, parsed.citations);
    } else if (eventName === "error") {
      const parsed = JSON.parse(rawData) as { detail: string };
      handlers.onError(parsed.detail);
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split(/\r?\n\r?\n/);
    buffer = parts.pop() ?? "";
    for (const part of parts) {
      if (part.trim()) {
        processBlock(part);
      }
    }
  }
  if (buffer.trim()) {
    processBlock(buffer);
  }
}

export async function generateSummary(
  notebookId: number,
  body: SummaryRequest,
): Promise<SummaryResult> {
  return requestJson<SummaryResult>(`/api/notebooks/${notebookId}/summary`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function generateFlashcards(
  notebookId: number,
  count = 6,
  documentIds: number[] | null = null,
): Promise<Flashcard[]> {
  return requestJson<Flashcard[]>(`/api/notebooks/${notebookId}/flashcards/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ count, document_ids: documentIds }),
  });
}

export async function fetchFlashcards(notebookId: number): Promise<Flashcard[]> {
  return requestJson<Flashcard[]>(`/api/notebooks/${notebookId}/flashcards`);
}

export async function reviewFlashcard(cardId: number, quality: number): Promise<Flashcard> {
  return requestJson<Flashcard>(`/api/flashcards/${cardId}/review`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ quality }),
  });
}

export async function generateQuiz(
  notebookId: number,
  count = 5,
  documentIds: number[] | null = null,
): Promise<QuizQuestion[]> {
  return requestJson<QuizQuestion[]>(`/api/notebooks/${notebookId}/quiz/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ count, document_ids: documentIds }),
  });
}

export async function fetchQuiz(notebookId: number): Promise<QuizQuestion[]> {
  return requestJson<QuizQuestion[]>(`/api/notebooks/${notebookId}/quiz`);
}
