"use client";

import { FileText } from "lucide-react";

interface CitationPillProps {
  docName: string;
  pageNumber: number;
  searchText?: string;
  score?: number | null;
  onJump: (docName: string, pageNumber: number, searchText?: string) => void;
}

export function CitationPill({
  docName,
  pageNumber,
  searchText,
  score,
  onJump,
}: CitationPillProps) {
  return (
    <button
      type="button"
      onClick={() => onJump(docName, pageNumber, searchText)}
      title={`Jump to ${docName}, Page ${pageNumber}`}
      className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 text-xs font-semibold text-indigo-700 transition-colors hover:border-indigo-300 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300 dark:hover:bg-indigo-900/70"
    >
      <FileText className="h-3 w-3 shrink-0" />
      <span className="max-w-[150px] truncate">{docName}</span>
      <span>· p.{pageNumber}</span>
      {typeof score === "number" ? (
        <span className="rounded bg-white/80 px-1 text-[10px] text-indigo-600 dark:bg-slate-900/80 dark:text-indigo-300">
          {Math.round(score * 100)}%
        </span>
      ) : null}
    </button>
  );
}
