"use client";

import { useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  FileText,
  Highlighter,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Document as PdfDocument, Page, pdfjs } from "react-pdf";
import "react-pdf/dist/Page/AnnotationLayer.css";
import "react-pdf/dist/Page/TextLayer.css";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { getDocumentFileUrl, type Document } from "@/lib/api";

pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

interface PdfViewerProps {
  notebookId: number;
  document: Document | null;
  pageNumber: number;
  searchText?: string;
  jumpNonce?: number;
  onPageChange: (page: number) => void;
  onClearHighlight?: () => void;
}

export function PdfViewer({
  notebookId,
  document: activeDoc,
  pageNumber,
  searchText = "",
  jumpNonce = 0,
  onPageChange,
  onClearHighlight,
}: PdfViewerProps) {
  const [numPages, setNumPages] = useState<number>(0);
  const [scale, setScale] = useState<number>(1.0);
  const [pageInput, setPageInput] = useState<string>(String(pageNumber));
  const [loadError, setLoadError] = useState<string>("");
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setLoadError("");
    setNumPages(activeDoc?.page_count ?? 0);
  }, [activeDoc]);

  useEffect(() => {
    setPageInput(String(pageNumber));
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTo({ top: 0, behavior: "smooth" });
    }
  }, [pageNumber, jumpNonce]);

  if (!activeDoc) {
    return (
      <Card className="flex h-full min-h-[540px] flex-col items-center justify-center border-dashed p-6 text-center text-muted-foreground">
        <FileText className="mb-3 h-10 w-10 text-indigo-500/80" />
        <p className="text-sm font-semibold text-foreground">No PDF Selected</p>
        <p className="mt-1 max-w-xs text-xs">
          Upload a PDF in the left sidebar or click any citation pill in the right pane to jump
          directly to that page.
        </p>
      </Card>
    );
  }

  const total = numPages || activeDoc.page_count || 1;
  const safePage = Math.max(1, Math.min(pageNumber, total));

  const commitPageJump = () => {
    const parsed = Number(pageInput);
    if (!Number.isNaN(parsed) && parsed >= 1) {
      onPageChange(Math.min(total, Math.floor(parsed)));
    } else {
      setPageInput(String(safePage));
    }
  };

  return (
    <Card className="flex h-full min-h-[540px] flex-col overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-3 py-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-bold">{activeDoc.filename}</p>
          <p className="text-[11px] text-muted-foreground">
            Page {safePage} of {total}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={() => onPageChange(Math.max(1, safePage - 1))}
            disabled={safePage <= 1}
            aria-label="Previous page"
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <div className="flex items-center gap-1">
            <Input
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              onBlur={commitPageJump}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitPageJump();
              }}
              aria-label="Jump to page"
              className="h-8 w-14 text-center text-xs"
            />
            <span className="text-xs text-muted-foreground">/ {total}</span>
          </div>
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={() => onPageChange(Math.min(total, safePage + 1))}
            disabled={safePage >= total}
            aria-label="Next page"
          >
            <ChevronRight className="h-4 w-4" />
          </Button>

          <div className="mx-1 h-5 w-px bg-border" />

          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={() => setScale((s) => Math.max(0.6, Number((s - 0.15).toFixed(2))))}
            aria-label="Zoom out"
          >
            <ZoomOut className="h-4 w-4" />
          </Button>
          <span className="min-w-[40px] text-center text-[11px] font-semibold text-muted-foreground">
            {Math.round(scale * 100)}%
          </span>
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={() => setScale((s) => Math.min(2.0, Number((s + 0.15).toFixed(2))))}
            aria-label="Zoom in"
          >
            <ZoomIn className="h-4 w-4" />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={() => setScale(1.0)}
            aria-label="Reset zoom"
            title="Reset zoom"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {searchText ? (
        <div className="flex items-start justify-between gap-2 border-b border-amber-300/60 bg-amber-50 px-3 py-2 text-xs text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/50 dark:text-amber-100">
          <div className="flex items-start gap-2">
            <Highlighter className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
            <p className="line-clamp-2 leading-relaxed">
              <strong className="mr-1">Cited passage (p.{safePage}):</strong>
              {searchText}
            </p>
          </div>
          {onClearHighlight ? (
            <button
              type="button"
              onClick={onClearHighlight}
              aria-label="Dismiss highlight banner"
              className="rounded p-0.5 opacity-70 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
      ) : null}

      <div ref={scrollContainerRef} className="flex-1 overflow-auto bg-muted/30 p-4">
        {loadError ? (
          <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-xs text-destructive">
            {loadError}
          </div>
        ) : (
          <div className="flex justify-center">
            <PdfDocument
              file={getDocumentFileUrl(notebookId, activeDoc.id)}
              onLoadSuccess={({ numPages: loadedPages }) => {
                setNumPages(loadedPages);
                setLoadError("");
              }}
              onLoadError={(err) => setLoadError(err.message || "Failed to load PDF document.")}
              loading={<p className="py-12 text-xs text-muted-foreground">Rendering PDF...</p>}
            >
              <Page
                pageNumber={safePage}
                scale={scale}
                width={520}
                renderAnnotationLayer
                renderTextLayer
                className="overflow-hidden rounded-lg shadow-md"
              />
            </PdfDocument>
          </div>
        )}
      </div>
    </Card>
  );
}
