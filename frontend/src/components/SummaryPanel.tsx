"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { Download, Loader2, Sparkles } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { toast } from "sonner";
import { CitationPill } from "@/components/citation-pill";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  generateSummary,
  type Document,
  type SummaryResult,
  type SummaryStyle,
} from "@/lib/api";

const MermaidDiagram = dynamic(
  () => import("@/components/mermaid-diagram").then((mod) => mod.MermaidDiagram),
  {
    ssr: false,
    loading: () => (
      <div className="rounded-xl border bg-muted/40 p-4 text-xs text-muted-foreground">
        Loading concept map...
      </div>
    ),
  },
);

const STYLE_OPTIONS: { value: SummaryStyle; label: string; hint: string }[] = [
  { value: "overview", label: "Overview", hint: "Executive summary + main takeaways" },
  { value: "cornell", label: "Cornell Notes", hint: "Cues, structured notes & summary" },
  { value: "simple_english", label: "Simple English", hint: "Clear plain-language breakdown" },
  { value: "glossary", label: "Glossary", hint: "Key terms & concise definitions" },
  { value: "concept_map", label: "Concept Map", hint: "Interactive Mermaid concept diagram" },
];

interface SummaryPanelProps {
  notebookId: number;
  documents: Document[];
  selectedDocId: number | null;
  onSelectCitation: (docName: string, pageNumber: number, searchText?: string) => void;
}

export function SummaryPanel({
  notebookId,
  documents,
  selectedDocId,
  onSelectCitation,
}: SummaryPanelProps) {
  const [style, setStyle] = useState<SummaryStyle>("overview");
  const [topic, setTopic] = useState<string>("");
  const [pageStart, setPageStart] = useState<string>("");
  const [pageEnd, setPageEnd] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(false);
  const [elapsedSec, setElapsedSec] = useState<number>(0);
  const [error, setError] = useState<string>("");
  const [summary, setSummary] = useState<SummaryResult | null>(null);

  useEffect(() => {
    if (!loading) {
      setElapsedSec(0);
      return;
    }
    const timer = setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [loading]);

  const readyDocs = documents.filter((d) => d.status === "ready");
  const activeStyleMeta = STYLE_OPTIONS.find((s) => s.value === style);

  const handleGenerate = async () => {
    setError("");
    setLoading(true);
    try {
      const startNum = pageStart.trim() ? Number(pageStart) : null;
      const endNum = pageEnd.trim() ? Number(pageEnd) : null;
      const result = await generateSummary(notebookId, {
        style,
        topic: topic.trim(),
        document_ids: selectedDocId !== null ? [selectedDocId] : null,
        page_start: startNum && startNum >= 1 ? startNum : null,
        page_end: endNum && endNum >= 1 ? endNum : null,
      });
      setSummary(result);
      toast.success("Summary generated");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to generate summary.";
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleDownload = () => {
    if (!summary) return;
    const lines = [
      `# StudyMate Summary (${summary.style})`,
      "",
      summary.overview,
      "",
      "## Key Points",
      ...summary.points.map((p) => `- ${p.point} [${p.doc_name} · p.${p.page_number}]`),
    ];
    if (summary.key_topics.length > 0) {
      lines.push("", `**Key Topics:** ${summary.key_topics.join(", ")}`);
    }
    if (summary.mermaid_diagram) {
      lines.push("", "## Concept Map", "```mermaid", summary.mermaid_diagram, "```");
    }
    const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `studymate-${summary.style}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Generate Local AI Summary</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {STYLE_OPTIONS.map((opt) => (
              <Button
                key={opt.value}
                type="button"
                size="sm"
                variant={style === opt.value ? "default" : "outline"}
                onClick={() => setStyle(opt.value)}
              >
                {opt.label}
              </Button>
            ))}
          </div>
          {activeStyleMeta ? (
            <p className="text-xs text-muted-foreground">{activeStyleMeta.hint}</p>
          ) : null}

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
            <div className="sm:col-span-2">
              <Input
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                maxLength={300}
                placeholder="Optional topic focus (e.g., methodology, formulas)"
              />
            </div>
            <Input
              type="number"
              min={1}
              value={pageStart}
              onChange={(e) => setPageStart(e.target.value)}
              placeholder="From page"
              disabled={selectedDocId === null}
            />
            <Input
              type="number"
              min={1}
              value={pageEnd}
              onChange={(e) => setPageEnd(e.target.value)}
              placeholder="To page"
              disabled={selectedDocId === null}
            />
          </div>

          <Button
            type="button"
            onClick={handleGenerate}
            disabled={loading || readyDocs.length === 0}
            className="w-full"
          >
            {loading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Generating summary locally{elapsedSec > 0 ? ` (${elapsedSec}s)` : "..."}
              </>
            ) : (
              <>
                <Sparkles className="h-4 w-4" />
                Generate {activeStyleMeta?.label ?? "Summary"}
              </>
            )}
          </Button>

          {error ? (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </div>
          ) : null}
        </CardContent>
      </Card>

      {summary ? (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between gap-2 pb-3">
            <div>
              <CardTitle className="capitalize">{summary.style.replace("_", " ")}</CardTitle>
              {summary.key_topics.length > 0 ? (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {summary.key_topics.map((t) => (
                    <Badge key={t} variant="secondary">
                      {t}
                    </Badge>
                  ))}
                </div>
              ) : null}
            </div>
            <Button variant="outline" size="sm" onClick={handleDownload}>
              <Download className="h-3.5 w-3.5" />
              Download .md
            </Button>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="rounded-xl border bg-muted/40 p-4 text-sm leading-relaxed">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{summary.overview}</ReactMarkdown>
            </div>

            {summary.mermaid_diagram ? (
              <div className="space-y-1.5">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Concept Map
                </p>
                <MermaidDiagram chart={summary.mermaid_diagram} />
              </div>
            ) : null}

            <div className="space-y-2.5">
              {summary.points.map((item, idx) => (
                <div
                  key={`${item.doc_name}-${item.page_number}-${idx}`}
                  className="flex flex-col gap-2 rounded-xl border bg-card p-3.5 shadow-sm"
                >
                  <div className="text-sm leading-relaxed">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{item.point}</ReactMarkdown>
                  </div>
                  <div>
                    <CitationPill
                      docName={item.doc_name}
                      pageNumber={item.page_number}
                      searchText={item.point}
                      onJump={onSelectCitation}
                    />
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
