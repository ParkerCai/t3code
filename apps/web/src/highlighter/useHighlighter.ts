import { useEffect, useState } from "react";
import { attachHighlighter, type HighlightOptions } from "./paint";
import "./highlighter.css";

const NO_QUOTES: HighlightOptions["quotes"] = [];

export function useHighlighter({ quotes, colorCodes, theme, streaming }: HighlightOptions) {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const picks = quotes.length ? quotes : NO_QUOTES;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize this mounted row's CSS ranges with the browser highlight registry
  useEffect(() => {
    if (root) return attachHighlighter(root, { quotes: picks, colorCodes, theme, streaming });
  }, [root, picks, colorCodes, theme, streaming]);
  return setRoot;
}
