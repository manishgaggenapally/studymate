"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  CheckCircle2,
  FileText,
  GraduationCap,
  HelpCircle,
  Loader2,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { ChatPanel } from "@/components/ChatPanel";
import { Flashcards } from "@/components/Flashcards";
import { QuizStudio } from "@/components/QuizStudio";
import { SummaryPanel } from "@/components/SummaryPanel";
import { ThemeToggle } from "@/components/theme-toggle";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCitationJump } from "@/hooks/use-citation-jump";
import {
  deleteNotebookDocument,
  fetchDocuments,
  fetchHealth,
  fetchNotebook,
  uploadNotebookPdfs,
  type Document,
  type HealthStatus,
  type Notebook,
} from "@/lib/api";

const PdfViewer = dynamic(
  () => import("@/components/PdfViewer").then((mod) => mod.PdfViewer),
  {
    ssr: false,
    loading: () => (
      <Card className="flex h-full min-h-[540px] items-center justify-center text-xs text-muted-foreground">
        Loading PDF viewer...
      </Card>
    ),
  },
);

export default function NotebookStudioPage() {
  const params = useParams<{ id: string }>();
  const notebookId = Number(params.id);

  const [notebook, setNotebook] = useState<Notebook | null>(null);
  const [documents, setDocuments] = useState<Document[]>([]);
  const [selectedDocId, setSelectedDocId] = useState<number | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(true);
  const [activeTab, setActiveTab] = useState<string>("chat");
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [uploading, setUploading] = useState<boolean>(false);
  const [dragActive, setDragActive] = useState<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const {
    activeDocId: viewerDocId,
    pageNumber: viewerPage,
    searchText: viewerHighlight,
    jumpNonce,
    jumpToCitation,
    setActiveDoc: setViewerDoc,
    setPageNumber: setViewerPage,
    clearHighlight,
  } = useCitationJump(documents);

  const refreshDocuments = useCallback(async () => {
    if (!Number.isFinite(notebookId)) return;
    try {
      const docs = await fetchDocuments(notebookId);
      setDocuments(docs);
    } catch {
      // Ignore transient poll error
    }
  }, [notebookId]);

  useEffect(() => {
    if (!Number.isFinite(notebookId)) return;
    Promise.all([fetchNotebook(notebookId), fetchDocuments(notebookId), fetchHealth()])
      .then(([nb, docs, h]) => {
        setNotebook(nb);
        setDocuments(docs);
        setHealth(h);
      })
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : "Failed to load notebook.");
      });
  }, [notebookId]);

  // Live polling while any PDF is pending or processing in background
  useEffect(() => {
    const hasActiveJob = documents.some(
      (d) => d.status === "pending" || d.status === "processing",
    );
    if (!hasActiveJob) return;
    const timer = setInterval(() => {
      void refreshDocuments();
    }, 1000);
    return () => clearInterval(timer);
  }, [documents, refreshDocuments]);

  const handleUpload = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0 || !Number.isFinite(notebookId)) return;
    setUploading(true);
    try {
      const uploaded = await uploadNotebookPdfs(notebookId, Array.from(fileList));
      await refreshDocuments();
      if (uploaded.length > 0) {
        setViewerDoc(uploaded[0].id, 1);
        toast.success(`Uploaded ${uploaded.length} PDF(s) — indexing in background`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const handleDeleteDoc = async (doc: Document) => {
    try {
      await deleteNotebookDocument(notebookId, doc.id);
      setDocuments((prev) => prev.filter((d) => d.id !== doc.id));
      if (selectedDocId === doc.id) {
        setSelectedDocId(null);
      }
      toast.success(`Removed "${doc.filename}"`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to delete document.");
    }
  };

  const viewerDoc = documents.find((d) => d.id === viewerDocId) ?? null;

  if (!Number.isFinite(notebookId)) {
    return (
      <div className="flex min-h-screen items-center justify-center p-6 text-sm text-muted-foreground">
        Invalid notebook ID.
      </div>
    );
  }

  return (
    <div className="flex h-screen flex-col bg-background">
      {/* Top Studio Header */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b bg-card px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <Link
            href="/"
            className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold hover:bg-accent"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Notebooks
          </Link>
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={() => setSidebarOpen((v) => !v)}
            aria-label="Toggle sources sidebar"
            title="Toggle PDF sources drawer"
          >
            {sidebarOpen ? (
              <PanelLeftClose className="h-4 w-4" />
            ) : (
              <PanelLeftOpen className="h-4 w-4" />
            )}
          </Button>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-bold">
              {notebook?.title ?? `Notebook #${notebookId}`}
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {health ? (
            <Badge variant={health.status === "ok" ? "success" : "warning"}>
              {health.ollama_reachable ? `Ollama · ${health.chat_model}` : "Ollama Offline"}
            </Badge>
          ) : null}
          <ThemeToggle />
        </div>
      </header>

      {/* Main Split-Screen Studio */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Collapsible Source PDF Sidebar */}
        {sidebarOpen ? (
          <aside className="flex w-72 shrink-0 flex-col border-r bg-card p-3">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-xs font-bold uppercase tracking-wide text-muted-foreground">
                Source PDFs ({documents.length})
              </h2>
              {selectedDocId !== null ? (
                <button
                  type="button"
                  onClick={() => setSelectedDocId(null)}
                  className="text-xs font-semibold text-primary hover:underline"
                >
                  Use All
                </button>
              ) : null}
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,application/pdf"
              multiple
              className="hidden"
              onChange={(e) => void handleUpload(e.target.files)}
            />

            <div
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                void handleUpload(e.dataTransfer.files);
              }}
              className={`mb-3 cursor-pointer rounded-xl border-2 border-dashed p-4 text-center transition-colors ${
                dragActive
                  ? "border-primary bg-accent"
                  : "border-border hover:border-indigo-400 hover:bg-muted/40"
              }`}
            >
              {uploading ? (
                <Loader2 className="mx-auto mb-1.5 h-5 w-5 animate-spin text-primary" />
              ) : (
                <Upload className="mx-auto mb-1.5 h-5 w-5 text-primary" />
              )}
              <p className="text-xs font-semibold">
                {uploading ? "Uploading PDF..." : "Drop PDFs or click to upload"}
              </p>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                Parsed with Docling + LanceDB
              </p>
            </div>

            <ScrollArea className="flex-1">
              <div className="w-64 space-y-2">
                {documents.map((doc) => {
                  const scoped = selectedDocId === doc.id;
                  const viewing = viewerDocId === doc.id;
                  const badgeVariant =
                    doc.status === "ready"
                      ? "success"
                      : doc.status === "failed"
                        ? "warning"
                        : "secondary";

                  return (
                    <div
                      key={doc.id}
                      className={`w-full overflow-hidden rounded-xl border p-2.5 transition-colors ${
                        viewing
                          ? "border-indigo-400 bg-accent/70"
                          : "border-border bg-card hover:bg-muted/40"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setViewerDoc(doc.id, 1);
                            setSelectedDocId((prev) => (prev === doc.id ? null : doc.id));
                          }}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="flex items-center gap-1.5">
                            <FileText className="h-3.5 w-3.5 shrink-0 text-primary" />
                            <span className="truncate text-xs font-semibold">{doc.filename}</span>
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            <Badge variant={badgeVariant}>
                              {doc.status === "processing" || doc.status === "pending" ? (
                                <Loader2 className="mr-1 h-2.5 w-2.5 animate-spin" />
                              ) : doc.status === "ready" ? (
                                <CheckCircle2 className="mr-1 h-2.5 w-2.5" />
                              ) : null}
                              {doc.status}
                            </Badge>
                            {doc.page_count > 0 ? (
                              <span className="text-[11px] text-muted-foreground">
                                {doc.page_count}p
                              </span>
                            ) : null}
                            {scoped ? <Badge variant="accent">Scoped</Badge> : null}
                          </div>
                          {doc.error_msg ? (
                            <p className="mt-1 line-clamp-2 text-[11px] text-destructive">
                              {doc.error_msg}
                            </p>
                          ) : null}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteDoc(doc)}
                          aria-label={`Delete ${doc.filename}`}
                          className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </ScrollArea>
          </aside>
        ) : null}

        {/* Center PDF Viewer + Right Studio Tabs */}
        <div className="min-w-0 flex-1 p-3">
          <ResizablePanelGroup direction="horizontal" className="h-full gap-1">
            <ResizablePanel defaultSize={52} minSize={32}>
              <PdfViewer
                notebookId={notebookId}
                document={viewerDoc}
                pageNumber={viewerPage}
                searchText={viewerHighlight}
                jumpNonce={jumpNonce}
                onPageChange={setViewerPage}
                onClearHighlight={clearHighlight}
              />
            </ResizablePanel>

            <ResizableHandle />

            <ResizablePanel defaultSize={48} minSize={32}>
              <Card className="flex h-full flex-col overflow-hidden p-3">
                <Tabs value={activeTab} onValueChange={setActiveTab} className="flex h-full flex-col">
                  <TabsList className="shrink-0">
                    <TabsTrigger value="chat">
                      <MessageSquare className="h-3.5 w-3.5" />
                      Chat
                    </TabsTrigger>
                    <TabsTrigger value="summary">
                      <Sparkles className="h-3.5 w-3.5" />
                      Summary
                    </TabsTrigger>
                    <TabsTrigger value="flashcards">
                      <GraduationCap className="h-3.5 w-3.5" />
                      Flashcards
                    </TabsTrigger>
                    <TabsTrigger value="quiz">
                      <HelpCircle className="h-3.5 w-3.5" />
                      Quiz
                    </TabsTrigger>
                  </TabsList>

                  <ScrollArea className="mt-2 flex-1 pr-2">
                    <TabsContent forceMount value="chat" className="mt-2">
                      <ChatPanel
                        notebookId={notebookId}
                        documents={documents}
                        selectedDocId={selectedDocId}
                        onSelectCitation={jumpToCitation}
                      />
                    </TabsContent>
                    <TabsContent forceMount value="summary" className="mt-2">
                      <SummaryPanel
                        notebookId={notebookId}
                        documents={documents}
                        selectedDocId={selectedDocId}
                        onSelectCitation={jumpToCitation}
                      />
                    </TabsContent>
                    <TabsContent forceMount value="flashcards" className="mt-2">
                      <Flashcards
                        notebookId={notebookId}
                        documents={documents}
                        selectedDocId={selectedDocId}
                        onSelectCitation={jumpToCitation}
                      />
                    </TabsContent>
                    <TabsContent forceMount value="quiz" className="mt-2">
                      <QuizStudio
                        notebookId={notebookId}
                        documents={documents}
                        selectedDocId={selectedDocId}
                        onSelectCitation={jumpToCitation}
                      />
                    </TabsContent>
                  </ScrollArea>
                </Tabs>
              </Card>
            </ResizablePanel>
          </ResizablePanelGroup>
        </div>
      </div>
    </div>
  );
}
