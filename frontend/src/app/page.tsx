"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ArrowRight, BookOpen, Brain, Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { ThemeToggle } from "@/components/theme-toggle";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  createNotebook,
  deleteNotebook,
  fetchHealth,
  fetchNotebooks,
  type HealthStatus,
  type Notebook,
} from "@/lib/api";

export default function DashboardPage() {
  const [notebooks, setNotebooks] = useState<Notebook[]>([]);
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [dialogOpen, setDialogOpen] = useState<boolean>(false);
  const [title, setTitle] = useState<string>("");
  const [description, setDescription] = useState<string>("");
  const [creating, setCreating] = useState<boolean>(false);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    try {
      const [nbs, healthRes] = await Promise.all([fetchNotebooks(), fetchHealth()]);
      setNotebooks(nbs);
      setHealth(healthRes);
    } catch {
      setHealth(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const handleCreateNotebook = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle || creating) return;
    setCreating(true);
    try {
      const created = await createNotebook(cleanTitle, description.trim());
      setNotebooks((prev) => [created, ...prev]);
      setTitle("");
      setDescription("");
      setDialogOpen(false);
      toast.success(`Created notebook "${created.title}"`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create notebook.");
    } finally {
      setCreating(false);
    }
  };

  const handleDeleteNotebook = async (nb: Notebook) => {
    try {
      await deleteNotebook(nb.id);
      setNotebooks((prev) => prev.filter((item) => item.id !== nb.id));
      toast.success(`Deleted "${nb.title}"`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to delete notebook.");
    }
  };

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b bg-card/80 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow">
              <Brain className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-lg font-extrabold tracking-tight">StudyMate v2</h1>
              <p className="text-xs text-muted-foreground">
                100% Local PDF Summarizer, Grounded Q&amp;A &amp; Study Studio
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {health ? (
              <Badge variant={health.status === "ok" ? "success" : "warning"}>
                <span
                  className={`mr-1 h-2 w-2 rounded-full ${
                    health.ollama_reachable ? "bg-emerald-500" : "bg-amber-500"
                  }`}
                />
                {health.ollama_reachable
                  ? `Ollama Connected (${health.chat_model})`
                  : "Ollama Offline"}
              </Badge>
            ) : (
              <Badge variant="warning">Backend Offline</Badge>
            )}

            <ThemeToggle />

            <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
              <DialogTrigger asChild>
                <Button size="sm">
                  <Plus className="h-4 w-4" />
                  New Notebook
                </Button>
              </DialogTrigger>
              <DialogContent>
                <form onSubmit={(e) => void handleCreateNotebook(e)} className="space-y-4">
                  <DialogHeader>
                    <DialogTitle>Create Study Notebook</DialogTitle>
                    <DialogDescription>
                      Group related PDFs into a dedicated notebook for grounded Q&amp;A, summaries,
                      flashcards, and quizzes.
                    </DialogDescription>
                  </DialogHeader>
                  <div className="space-y-3">
                    <div>
                      <label className="mb-1 block text-xs font-semibold">Notebook Title</label>
                      <Input
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        placeholder="e.g., Molecular Biology Midterm"
                        maxLength={200}
                        required
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold">
                        Description (optional)
                      </label>
                      <Input
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        placeholder="e.g., Chapters 1-5 lecture slides & textbook"
                        maxLength={1000}
                      />
                    </div>
                  </div>
                  <DialogFooter>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setDialogOpen(false)}
                    >
                      Cancel
                    </Button>
                    <Button type="submit" disabled={!title.trim() || creating}>
                      {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                      Create Notebook
                    </Button>
                  </DialogFooter>
                </form>
              </DialogContent>
            </Dialog>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        <div className="mb-6 flex items-center justify-between">
          <div>
            <h2 className="text-xl font-bold tracking-tight">Your Study Notebooks</h2>
            <p className="text-sm text-muted-foreground">
              Select a notebook to upload PDFs, inspect pages side-by-side, and chat locally.
            </p>
          </div>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-20 text-sm text-muted-foreground">
            <Loader2 className="mr-2 h-5 w-5 animate-spin" />
            Loading notebooks...
          </div>
        ) : notebooks.length === 0 ? (
          <Card className="border-dashed p-12 text-center">
            <BookOpen className="mx-auto mb-3 h-10 w-10 text-indigo-500" />
            <h3 className="text-base font-bold">No Notebooks Yet</h3>
            <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
              Create your first study notebook to upload PDFs, generate grounded summaries, and
              build spaced-repetition flashcards locally.
            </p>
            <Button className="mt-5" onClick={() => setDialogOpen(true)}>
              <Plus className="h-4 w-4" />
              New Notebook
            </Button>
          </Card>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {notebooks.map((nb) => (
              <Card
                key={nb.id}
                className="group flex flex-col justify-between transition-all hover:border-indigo-400/70 hover:shadow-md"
              >
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent text-accent-foreground">
                      <BookOpen className="h-4 w-4" />
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDeleteNotebook(nb)}
                      aria-label={`Delete ${nb.title}`}
                      className="rounded-md p-1.5 text-muted-foreground opacity-60 transition-opacity hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                  <CardTitle className="pt-2 text-base">{nb.title}</CardTitle>
                  <CardDescription className="line-clamp-2 min-h-[2.5rem]">
                    {nb.description || "Local PDF notebook ready for study."}
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex items-center justify-between pt-2">
                  <span className="text-xs text-muted-foreground">
                    {new Date(nb.created_at).toLocaleDateString()}
                  </span>
                  <Link
                    href={`/notebooks/${nb.id}`}
                    className="inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
                  >
                    Open Studio
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
