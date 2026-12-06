"use client";

import { useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  Bot,
  ChevronDown,
  ChevronUp,
  Loader2,
  Send,
  User,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { toast } from "sonner";
import { CitationPill } from "@/components/citation-pill";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  fetchMessages,
  streamNotebookChat,
  type Citation,
  type Document,
} from "@/lib/api";

interface ChatTurnView {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations: Citation[];
}

interface ChatPanelProps {
  notebookId: number;
  documents: Document[];
  selectedDocId: number | null;
  onSelectCitation: (docName: string, pageNumber: number, searchText?: string) => void;
}

const INLINE_CITATION_RE =
  /\[([^\]\n·,]+?)\s*(?:·|,)\s*(?:p\.|page\s*)(\d+)\]/gi;

function linkifyInlineCitations(markdown: string): string {
  return markdown.replace(
    INLINE_CITATION_RE,
    (_full, rawDoc: string, rawPage: string) => {
      const docName = rawDoc.trim();
      const page = Number(rawPage);
      if (!docName || !Number.isFinite(page) || page < 1) {
        return _full;
      }
      const encodedDoc = encodeURIComponent(docName);
      return `[${docName} · p.${page}](#cite-${page}-${encodedDoc})`;
    },
  );
}

function parseCitationHref(href: string | undefined): { docName: string; pageNumber: number } | null {
  if (!href || !href.startsWith("#cite-")) return null;
  const rest = href.slice(6);
  const dashIdx = rest.indexOf("-");
  if (dashIdx === -1) return null;
  const pageNumber = Number(rest.slice(0, dashIdx));
  const docName = decodeURIComponent(rest.slice(dashIdx + 1));
  if (!docName || !Number.isFinite(pageNumber) || pageNumber < 1) return null;
  return { docName, pageNumber };
}

export function ChatPanel({
  notebookId,
  documents,
  selectedDocId,
  onSelectCitation,
}: ChatPanelProps) {
  const [messages, setMessages] = useState<ChatTurnView[]>([]);
  const [question, setQuestion] = useState<string>("");
  const [streaming, setStreaming] = useState<boolean>(false);
  const [streamStatus, setStreamStatus] = useState<string>("");
  const [error, setError] = useState<string>("");
  const [expandedSources, setExpandedSources] = useState<Record<string, boolean>>({});

  const readyDocs = useMemo(
    () => documents.filter((d) => d.status === "ready"),
    [documents],
  );

  const starterQuestions = useMemo(() => {
    const targetDoc =
      readyDocs.find((d) => d.id === selectedDocId) ?? readyDocs[0] ?? null;
    if (!targetDoc) {
      return [
        "What are the main conclusions in these documents?",
        "List and define the key concepts covered.",
        "Explain the main methodology step by step.",
      ];
    }
    return [
      `What are the key takeaways in ${targetDoc.filename}?`,
      `List and define the main terms in ${targetDoc.filename}.`,
      "Explain the methodology or core argument step by step.",
      "What conclusions or limitations are mentioned?",
    ];
  }, [readyDocs, selectedDocId]);

  useEffect(() => {
    let active = true;
    fetchMessages(notebookId)
      .then((rows) => {
        if (!active) return;
        setMessages(
          rows.map((r) => ({
            id: String(r.id),
            role: r.role === "user" ? "user" : "assistant",
            content: r.content,
            citations: r.citations,
          })),
        );
      })
      .catch(() => {
        // Ignore initial load errors while backend starts
      });
    return () => {
      active = false;
    };
  }, [notebookId]);

  const submitQuestion = async (rawQuery: string) => {
    const trimmed = rawQuery.trim();
    if (!trimmed || streaming || readyDocs.length === 0) return;

    setError("");
    setQuestion("");
    setStreaming(true);
    setStreamStatus("Connecting...");

    const userMsgId = `u-${Date.now()}`;
    const assistantMsgId = `a-${Date.now()}`;

    setMessages((prev) => [
      ...prev,
      { id: userMsgId, role: "user", content: trimmed, citations: [] },
      { id: assistantMsgId, role: "assistant", content: "", citations: [] },
    ]);

    try {
      await streamNotebookChat(
        notebookId,
        trimmed,
        selectedDocId !== null ? [selectedDocId] : null,
        {
          onStatus: (_stage, message) => {
            setStreamStatus(message);
          },
          onCitations: (citations) => {
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantMsgId ? { ...m, citations } : m)),
            );
          },
          onToken: (token) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId ? { ...m, content: m.content + token } : m,
              ),
            );
          },
          onDone: (savedId, citations) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId
                  ? { ...m, id: savedId ? String(savedId) : m.id, citations }
                  : m,
              ),
            );
          },
          onError: (detail) => {
            setError(detail);
            toast.error(detail);
          },
        },
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to stream answer.";
      setError(msg);
      toast.error(msg);
    } finally {
      setStreaming(false);
      setStreamStatus("");
    }
  };

  return (
    <div className="space-y-4">
      {messages.length === 0 ? (
        <Card className="bg-muted/40">
          <CardContent className="space-y-3 p-4">
            <p className="text-sm font-semibold">
              Ask grounded questions with real-time streaming
            </p>
            <p className="text-xs text-muted-foreground">
              Retrieved via LanceDB Hybrid Search + FlashRank reranking and synthesized locally
              via Ollama. Click any inline citation or source passage to open that PDF page.
            </p>
            <div className="flex flex-wrap gap-2">
              {starterQuestions.map((q) => (
                <Button
                  key={q}
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={streaming || readyDocs.length === 0}
                  onClick={() => void submitQuestion(q)}
                  className="h-auto whitespace-normal py-1.5 text-left text-xs"
                >
                  {q}
                </Button>
              ))}
            </div>
          </CardContent>
        </Card>
      ) : null}

      <div className="space-y-3">
        {messages.map((msg) => {
          if (msg.role === "user") {
            return (
              <div
                key={msg.id}
                className="flex items-start gap-2.5 rounded-xl border border-indigo-200/70 bg-indigo-50/70 p-3.5 dark:border-indigo-900 dark:bg-indigo-950/40"
              >
                <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                  <User className="h-3.5 w-3.5" />
                </div>
                <p className="text-sm font-medium">{msg.content}</p>
              </div>
            );
          }

          const formattedMarkdown = linkifyInlineCitations(msg.content);
          const isExpanded = Boolean(expandedSources[msg.id]);

          return (
            <Card key={msg.id}>
              <CardContent className="space-y-3 p-4">
                <div className="flex items-start gap-2.5">
                  <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-secondary text-secondary-foreground">
                    <Bot className="h-3.5 w-3.5" />
                  </div>
                  <div className="min-w-0 flex-1 space-y-2 text-sm leading-relaxed">
                    {msg.content ? (
                      <ReactMarkdown
                        remarkPlugins={[remarkGfm]}
                        components={{
                          p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
                          ul: ({ children }) => (
                            <ul className="mb-2 list-disc space-y-1 pl-5">{children}</ul>
                          ),
                          ol: ({ children }) => (
                            <ol className="mb-2 list-decimal space-y-1 pl-5">{children}</ol>
                          ),
                          code: ({ className, children, ...props }) => {
                            const isBlock = Boolean(className?.includes("language-"));
                            if (isBlock) {
                              return (
                                <pre className="my-2 overflow-x-auto rounded-lg border bg-slate-950 p-3 text-xs text-slate-100">
                                  <code className={className} {...props}>
                                    {children}
                                  </code>
                                </pre>
                              );
                            }
                            return (
                              <code
                                className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs"
                                {...props}
                              >
                                {children}
                              </code>
                            );
                          },
                          a: ({ href, children }) => {
                            const parsed = parseCitationHref(href);
                            if (parsed) {
                              const matched = msg.citations.find(
                                (c) =>
                                  c.doc_name === parsed.docName &&
                                  c.page_number === parsed.pageNumber,
                              );
                              return (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onSelectCitation(
                                      parsed.docName,
                                      parsed.pageNumber,
                                      matched?.excerpt,
                                    )
                                  }
                                  className="mx-0.5 inline-flex items-center rounded-md border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300"
                                >
                                  {children}
                                </button>
                              );
                            }
                            return (
                              <a
                                href={href}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="font-medium text-primary underline"
                              >
                                {children}
                              </a>
                            );
                          },
                        }}
                      >
                        {formattedMarkdown}
                      </ReactMarkdown>
                    ) : (
                      <p className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                        {streaming ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                        {streaming ? streamStatus || "Thinking..." : ""}
                      </p>
                    )}
                  </div>
                </div>

                {msg.citations.length > 0 ? (
                  <div className="border-t pt-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap gap-1.5">
                        {msg.citations.map((cit, idx) => (
                          <CitationPill
                            key={`${cit.doc_name}-${cit.page_number}-${idx}`}
                            docName={cit.doc_name}
                            pageNumber={cit.page_number}
                            searchText={cit.excerpt}
                            score={cit.score}
                            onJump={onSelectCitation}
                          />
                        ))}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedSources((prev) => ({
                            ...prev,
                            [msg.id]: !prev[msg.id],
                          }))
                        }
                        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        <BookOpen className="h-3.5 w-3.5" />
                        Source Passages ({msg.citations.length})
                        {isExpanded ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>

                    {isExpanded ? (
                      <div className="mt-3 space-y-2">
                        {msg.citations.map((cit, idx) => (
                          <div
                            key={`excerpt-${cit.doc_name}-${cit.page_number}-${idx}`}
                            className="rounded-lg border bg-muted/40 p-3 text-xs"
                          >
                            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                              <span className="font-semibold text-foreground">
                                {cit.section_title || "Passage"}
                              </span>
                              <div className="flex items-center gap-1.5">
                                <Badge variant="secondary">
                                  {Math.round(cit.score * 100)}% relevance
                                </Badge>
                                <CitationPill
                                  docName={cit.doc_name}
                                  pageNumber={cit.page_number}
                                  searchText={cit.excerpt}
                                  onJump={onSelectCitation}
                                />
                              </div>
                            </div>
                            <p className="leading-relaxed text-muted-foreground">{cit.excerpt}</p>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </CardContent>
            </Card>
          );
        })}
      </div>

      {error ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </div>
      ) : null}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submitQuestion(question);
        }}
        className="flex gap-2"
      >
        <Input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          maxLength={2000}
          placeholder="Ask a question about this notebook's PDFs..."
          disabled={streaming || readyDocs.length === 0}
        />
        <Button type="submit" disabled={streaming || !question.trim() || readyDocs.length === 0}>
          {streaming ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          Ask
        </Button>
      </form>
    </div>
  );
}
