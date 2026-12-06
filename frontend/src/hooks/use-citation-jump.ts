"use client";

import { useCallback, useState } from "react";
import type { Document } from "@/lib/api";

export interface CitationJumpTarget {
  docId: number | null;
  pageNumber: number;
  searchText: string;
  nonce: number;
}

export function useCitationJump(documents: Document[]) {
  const [target, setTarget] = useState<CitationJumpTarget>({
    docId: null,
    pageNumber: 1,
    searchText: "",
    nonce: 0,
  });

  const activeDocId =
    target.docId !== null && documents.some((d) => d.id === target.docId)
      ? target.docId
      : (documents[0]?.id ?? null);

  const setActiveDoc = useCallback((docId: number | null, pageNumber = 1) => {
    setTarget((prev) => ({
      docId,
      pageNumber: Math.max(1, pageNumber),
      searchText: "",
      nonce: prev.nonce + 1,
    }));
  }, []);

  const setPageNumber = useCallback(
    (pageNumber: number) => {
      setTarget((prev) => ({
        docId: activeDocId,
        pageNumber: Math.max(1, pageNumber),
        searchText: prev.searchText,
        nonce: prev.nonce + 1,
      }));
    },
    [activeDocId],
  );

  const clearHighlight = useCallback(() => {
    setTarget((prev) => ({ ...prev, searchText: "" }));
  }, []);

  const jumpToCitation = useCallback(
    (docIdOrName: number | string, pageNumber: number, searchText?: string) => {
      let resolvedId: number | null = null;
      if (typeof docIdOrName === "number") {
        resolvedId = docIdOrName;
      } else {
        const match = documents.find((d) => d.filename === docIdOrName);
        resolvedId = match?.id ?? activeDocId;
      }
      setTarget((prev) => ({
        docId: resolvedId,
        pageNumber: Math.max(1, pageNumber),
        searchText: (searchText ?? "").trim(),
        nonce: prev.nonce + 1,
      }));
    },
    [activeDocId, documents],
  );

  return {
    activeDocId,
    pageNumber: target.pageNumber,
    searchText: target.searchText,
    jumpNonce: target.nonce,
    jumpToCitation,
    setActiveDoc,
    setPageNumber,
    clearHighlight,
  };
}
