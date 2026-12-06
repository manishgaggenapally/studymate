import type { Metadata } from "next";
import { Toaster } from "@/components/ui/sonner";
import "./globals.css";

export const metadata: Metadata = {
  title: "StudyMate v2 — Local PDF Summarizer & AI Q&A",
  description:
    "100% local PDF summarizer, grounded AI Q&A, flashcards, and quizzes powered by Ollama, Docling, LanceDB, and FlashRank.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-screen bg-background font-sans text-foreground antialiased">
        {children}
        <Toaster />
      </body>
    </html>
  );
}
