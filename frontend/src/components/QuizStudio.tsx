"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Award,
  CheckCircle2,
  HelpCircle,
  Loader2,
  RotateCcw,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { CitationPill } from "@/components/citation-pill";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  fetchQuiz,
  generateQuiz,
  type Document,
  type QuizQuestion,
} from "@/lib/api";

interface QuizStudioProps {
  notebookId: number;
  documents: Document[];
  selectedDocId: number | null;
  onSelectCitation: (docName: string, pageNumber: number, searchText?: string) => void;
}

const QUIZ_COUNTS = [3, 5, 8];

export function QuizStudio({
  notebookId,
  documents,
  selectedDocId,
  onSelectCitation,
}: QuizStudioProps) {
  const [questions, setQuestions] = useState<QuizQuestion[]>([]);
  const [questionCount, setQuestionCount] = useState<number>(5);
  const [selectedAnswers, setSelectedAnswers] = useState<Record<number, number>>({});
  const [revealedIds, setRevealedIds] = useState<Record<number, boolean>>({});
  const [submittedAll, setSubmittedAll] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);
  const [elapsedSec, setElapsedSec] = useState<number>(0);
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
    fetchQuiz(notebookId)
      .then((rows) => {
        if (!active) return;
        setQuestions(rows);
        setSelectedAnswers({});
        setRevealedIds({});
        setSubmittedAll(false);
      })
      .catch(() => {
        // Ignore initial load error
      });
    return () => {
      active = false;
    };
  }, [notebookId]);

  const handleGenerate = async () => {
    setError("");
    setLoading(true);
    try {
      const created = await generateQuiz(
        notebookId,
        questionCount,
        selectedDocId !== null ? [selectedDocId] : null,
      );
      setQuestions((prev) => [...created, ...prev]);
      setSelectedAnswers({});
      setRevealedIds({});
      setSubmittedAll(false);
      toast.success(`Generated ${created.length} quiz questions`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to generate quiz.";
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  const scoreStats = useMemo(() => {
    const total = questions.length;
    const answeredCount = questions.filter((q) => typeof selectedAnswers[q.id] === "number").length;
    const correctCount = questions.filter(
      (q) => selectedAnswers[q.id] === q.correct_index,
    ).length;
    const pct = total > 0 ? Math.round((correctCount / total) * 100) : 0;
    return { total, answeredCount, correctCount, pct };
  }, [questions, selectedAnswers]);

  const handleSubmitAll = () => {
    const allRevealed: Record<number, boolean> = {};
    for (const q of questions) {
      allRevealed[q.id] = true;
    }
    setRevealedIds(allRevealed);
    setSubmittedAll(true);
    toast.success(`Quiz graded: ${scoreStats.correctCount}/${scoreStats.total} (${scoreStats.pct}%)`);
  };

  const handleRetake = () => {
    setSelectedAnswers({});
    setRevealedIds({});
    setSubmittedAll(false);
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">Interactive Practice Quiz</CardTitle>
            <Badge variant="secondary">{questions.length} questions</Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-semibold text-muted-foreground">Count:</span>
              {QUIZ_COUNTS.map((n) => (
                <Button
                  key={n}
                  type="button"
                  size="sm"
                  variant={questionCount === n ? "default" : "outline"}
                  onClick={() => setQuestionCount(n)}
                >
                  {n}
                </Button>
              ))}
            </div>
            {questions.length > 0 ? (
              <span className="text-xs text-muted-foreground">
                {scoreStats.answeredCount} / {scoreStats.total} answered
              </span>
            ) : null}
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
                Generating MCQs{elapsedSec > 0 ? ` (${elapsedSec}s)` : "..."}
              </>
            ) : (
              <>
                <HelpCircle className="h-4 w-4" />
                Generate Quiz Questions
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

      {questions.length > 0 ? (
        <>
          {submittedAll ? (
            <Card className="border-indigo-300 bg-accent/50 dark:border-indigo-800">
              <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
                <div className="flex items-center gap-3">
                  <Award className="h-7 w-7 text-primary" />
                  <div>
                    <p className="text-sm font-bold">
                      Score: {scoreStats.correctCount} / {scoreStats.total} ({scoreStats.pct}%)
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Review explanations and click citations below to verify in the PDF.
                    </p>
                  </div>
                </div>
                <Button type="button" size="sm" variant="outline" onClick={handleRetake}>
                  <RotateCcw className="h-3.5 w-3.5" />
                  Retake
                </Button>
              </CardContent>
            </Card>
          ) : (
            <div className="flex items-center justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleRetake}
                disabled={scoreStats.answeredCount === 0}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Clear Selections
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={handleSubmitAll}
                disabled={scoreStats.answeredCount === 0}
              >
                Submit All ({scoreStats.answeredCount}/{scoreStats.total})
              </Button>
            </div>
          )}

          <div className="space-y-3">
            {questions.map((item, qIdx) => {
              const picked = selectedAnswers[item.id];
              const hasPicked = typeof picked === "number";
              const isRevealed = Boolean(revealedIds[item.id]) || submittedAll;

              return (
                <Card key={item.id} className="p-4">
                  <div className="mb-3 flex items-start justify-between gap-2">
                    <p className="text-sm font-semibold">
                      Q{qIdx + 1}. {item.question}
                    </p>
                    {!isRevealed && hasPicked ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          setRevealedIds((prev) => ({ ...prev, [item.id]: true }))
                        }
                      >
                        Check
                      </Button>
                    ) : null}
                  </div>

                  <div className="space-y-1.5">
                    {item.options.map((opt, optIdx) => {
                      const isPicked = picked === optIdx;
                      const isRight = item.correct_index === optIdx;
                      let cls = "border-input bg-card hover:bg-muted/60";
                      if (isRevealed && isRight) {
                        cls =
                          "border-emerald-400 bg-emerald-50 text-emerald-950 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-100";
                      } else if (isRevealed && isPicked && !isRight) {
                        cls =
                          "border-red-400 bg-red-50 text-red-950 dark:border-red-700 dark:bg-red-950/60 dark:text-red-100";
                      } else if (!isRevealed && isPicked) {
                        cls = "border-primary bg-accent text-accent-foreground";
                      }

                      return (
                        <button
                          key={optIdx}
                          type="button"
                          disabled={isRevealed}
                          onClick={() =>
                            setSelectedAnswers((prev) => ({ ...prev, [item.id]: optIdx }))
                          }
                          className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs font-medium transition-colors ${cls}`}
                        >
                          <span>
                            <strong className="mr-2">{String.fromCharCode(65 + optIdx)}.</strong>
                            {opt}
                          </span>
                          {isRevealed && isRight ? (
                            <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                          ) : null}
                          {isRevealed && isPicked && !isRight ? (
                            <XCircle className="h-4 w-4 text-red-600 dark:text-red-400" />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>

                  {isRevealed ? (
                    <div className="mt-3 space-y-2 rounded-lg border bg-muted/40 p-3">
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        {item.explanation}
                      </p>
                      <CitationPill
                        docName={item.doc_name}
                        pageNumber={item.page_number}
                        searchText={item.explanation}
                        onJump={onSelectCitation}
                      />
                    </div>
                  ) : null}
                </Card>
              );
            })}
          </div>
        </>
      ) : null}
    </div>
  );
}
