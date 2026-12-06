"use client";

import { useEffect, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  GraduationCap,
  Loader2,
  RotateCw,
} from "lucide-react";
import { toast } from "sonner";
import { CitationPill } from "@/components/citation-pill";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  fetchFlashcards,
  generateFlashcards,
  getFlashcardsExportUrl,
  reviewFlashcard,
  type Document,
  type Flashcard,
} from "@/lib/api";

interface FlashcardsProps {
  notebookId: number;
  documents: Document[];
  selectedDocId: number | null;
  onSelectCitation: (docName: string, pageNumber: number, searchText?: string) => void;
}

const DECK_SIZES = [4, 6, 8, 10];

export function Flashcards({
  notebookId,
  documents,
  selectedDocId,
  onSelectCitation,
}: FlashcardsProps) {
  const [cards, setCards] = useState<Flashcard[]>([]);
  const [deckSize, setDeckSize] = useState<number>(6);
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const [flipped, setFlipped] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);
  const [elapsedSec, setElapsedSec] = useState<number>(0);
  const [reviewing, setReviewing] = useState<boolean>(false);
  const [error, setError] = useState<string>("");

  const readyDocs = documents.filter((d) => d.status === "ready");

  useEffect(() => {
    if (!loading) {
      setElapsedSec(0);
      return;
    }
    const timer = setInterval(() => setElapsedSec((prev) => prev + 1), 1000);
    return () => clearInterval(timer);
  }, [loading]);

  useEffect(() => {
    let active = true;
    fetchFlashcards(notebookId)
      .then((rows) => {
        if (!active) return;
        setCards(rows);
        setActiveIndex(0);
        setFlipped(false);
      })
      .catch(() => {
        // Ignore initial load errors
      });
    return () => {
      active = false;
    };
  }, [notebookId]);

  const handleGenerate = async () => {
    setError("");
    setLoading(true);
    try {
      const created = await generateFlashcards(
        notebookId,
        deckSize,
        selectedDocId !== null ? [selectedDocId] : null,
      );
      setCards((prev) => [...created, ...prev]);
      setActiveIndex(0);
      setFlipped(false);
      toast.success(`Generated ${created.length} flashcards`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to generate flashcards.";
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  const currentCard = cards[activeIndex] ?? null;

  const handleReview = async (quality: number) => {
    if (!currentCard || reviewing) return;
    setReviewing(true);
    try {
      const updated = await reviewFlashcard(currentCard.id, quality);
      setCards((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      toast.success(`Next review in ${updated.interval} day(s)`);
      if (cards.length > 1) {
        setFlipped(false);
        setActiveIndex((prev) => (prev + 1) % cards.length);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to save review.";
      setError(msg);
      toast.error(msg);
    } finally {
      setReviewing(false);
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">Spaced Repetition Flashcards</CardTitle>
            {cards.length > 0 ? (
              <a
                href={getFlashcardsExportUrl(notebookId)}
                className="inline-flex items-center gap-1.5 rounded-lg border bg-card px-2.5 py-1.5 text-xs font-semibold hover:bg-accent"
              >
                <Download className="h-3.5 w-3.5" />
                Export Anki CSV
              </a>
            ) : null}
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-semibold text-muted-foreground">Cards:</span>
              {DECK_SIZES.map((n) => (
                <Button
                  key={n}
                  type="button"
                  size="sm"
                  variant={deckSize === n ? "default" : "outline"}
                  onClick={() => setDeckSize(n)}
                >
                  {n}
                </Button>
              ))}
            </div>
            <Badge variant="secondary">{cards.length} in deck</Badge>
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
                Generating flashcards{elapsedSec > 0 ? ` (${elapsedSec}s)` : "..."}
              </>
            ) : (
              <>
                <GraduationCap className="h-4 w-4" />
                Generate Flashcard Deck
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

      {currentCard ? (
        <div className="space-y-3">
          {/* Deck Navigation Bar */}
          <div className="flex items-center justify-between gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={cards.length <= 1}
              onClick={() => {
                setFlipped(false);
                setActiveIndex((prev) => (prev - 1 + cards.length) % cards.length);
              }}
            >
              <ChevronLeft className="h-4 w-4" />
              Prev
            </Button>
            <span className="text-xs font-semibold text-muted-foreground">
              Card {activeIndex + 1} of {cards.length} · Interval {currentCard.interval}d
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={cards.length <= 1}
              onClick={() => {
                setFlipped(false);
                setActiveIndex((prev) => (prev + 1) % cards.length);
              }}
            >
              Next
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>

          {/* 3D CSS Flip Card */}
          <div className="[perspective:1200px]">
            <div
              role="button"
              tabIndex={0}
              onClick={() => setFlipped((f) => !f)}
              onKeyDown={(e) => {
                if (e.key === " " || e.key === "Enter") {
                  e.preventDefault();
                  setFlipped((f) => !f);
                }
              }}
              aria-label="Flip flashcard"
              className={`relative min-h-[260px] w-full cursor-pointer transition-transform duration-500 [transform-style:preserve-3d] ${
                flipped ? "[transform:rotateY(180deg)]" : ""
              }`}
            >
              {/* Front Face (Question) */}
              <div className="absolute inset-0 flex flex-col justify-between rounded-2xl border bg-card p-6 shadow-sm [backface-visibility:hidden]">
                <div className="flex items-center justify-between">
                  <Badge variant="accent">Question</Badge>
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
                    <RotateCw className="h-3 w-3" />
                    Click to flip
                  </span>
                </div>

                <div className="my-3 flex-1 overflow-y-auto flex items-center justify-center text-center">
                  <p className="text-base font-semibold leading-relaxed">{currentCard.front}</p>
                </div>

                <div className="text-center text-[11px] text-muted-foreground">
                  Reps: {currentCard.repetitions} · Ease: {currentCard.ease_factor.toFixed(2)}
                </div>
              </div>

              {/* Back Face (Answer + Grounded Citation) */}
              <div className="absolute inset-0 flex flex-col justify-between rounded-2xl border border-indigo-300/70 bg-accent/40 p-6 shadow-sm [backface-visibility:hidden] [transform:rotateY(180deg)] dark:border-indigo-700/70">
                <div className="flex items-center justify-between">
                  <Badge variant="success">Answer</Badge>
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
                    <RotateCw className="h-3 w-3" />
                    Click to flip back
                  </span>
                </div>

                <div className="my-3 flex-1 overflow-y-auto flex items-center justify-center text-center">
                  <p className="text-sm leading-relaxed">{currentCard.back}</p>
                </div>

                <div
                  onClick={(e) => e.stopPropagation()}
                  className="flex flex-wrap items-center justify-center gap-2"
                >
                  <CitationPill
                    docName={currentCard.doc_name}
                    pageNumber={currentCard.page_number}
                    searchText={currentCard.back}
                    onJump={onSelectCitation}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* SM-2 Spaced Repetition Grading Buttons */}
          <Card className="p-3">
            <p className="mb-2 text-center text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Rate Recall (SM-2 Spaced Repetition)
            </p>
            <div className="grid grid-cols-4 gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={reviewing}
                onClick={() => void handleReview(1)}
                className="border-red-200 text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950/50"
              >
                Again
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={reviewing}
                onClick={() => void handleReview(3)}
                className="border-amber-200 text-amber-700 hover:bg-amber-50 dark:border-amber-900 dark:text-amber-300 dark:hover:bg-amber-950/50"
              >
                Hard
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={reviewing}
                onClick={() => void handleReview(4)}
                className="border-indigo-200 text-indigo-700 hover:bg-indigo-50 dark:border-indigo-900 dark:text-indigo-300 dark:hover:bg-indigo-950/50"
              >
                Good
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={reviewing}
                onClick={() => void handleReview(5)}
                className="border-emerald-200 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-900 dark:text-emerald-300 dark:hover:bg-emerald-950/50"
              >
                Easy
              </Button>
            </div>
          </Card>
        </div>
      ) : null}
    </div>
  );
}
