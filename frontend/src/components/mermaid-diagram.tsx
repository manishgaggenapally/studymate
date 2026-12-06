"use client";

import { useEffect, useId, useState } from "react";
import mermaid from "mermaid";

interface MermaidDiagramProps {
  chart: string;
}

export function MermaidDiagram({ chart }: MermaidDiagramProps) {
  const id = useId().replace(/:/g, "");
  const [svg, setSvg] = useState<string>("");
  const [renderFailed, setRenderFailed] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    const isDark = document.documentElement.classList.contains("dark");
    mermaid.initialize({
      startOnLoad: false,
      theme: isDark ? "dark" : "default",
      securityLevel: "strict",
    });

    mermaid
      .render(`mermaid-${id}`, chart)
      .then((res) => {
        if (active) {
          setSvg(res.svg);
          setRenderFailed(false);
        }
      })
      .catch(() => {
        if (active) {
          setRenderFailed(true);
        }
      });

    return () => {
      active = false;
    };
  }, [chart, id]);

  if (renderFailed || !svg) {
    return (
      <pre className="overflow-x-auto rounded-lg border bg-muted p-3 text-xs text-foreground">
        {chart}
      </pre>
    );
  }

  return (
    <div
      className="overflow-x-auto rounded-xl border bg-card p-3"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
