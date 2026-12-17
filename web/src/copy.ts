import { useEffect, useRef, useState } from "react";

type CopyState = { key: string; ok: boolean } | null;

/** Selects an element's text (fallback when the clipboard API is refused): the user can press ⌘C. */
function selectText(el: HTMLElement) {
  if (el instanceof HTMLTextAreaElement) {
    el.focus();
    el.select();
    return;
  }
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

/** Copies text; `state` says which item was copied (or only selected) for ~1.5 s. */
export function useCopy() {
  const [state, setState] = useState<CopyState>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy(key: string, text: string, fallback: HTMLElement | null) {
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      if (fallback) selectText(fallback);
    }
    setState({ key, ok });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState(null), 1500);
  }

  const label = (key: string, idle: string) =>
    state?.key === key ? (state.ok ? "Copied ✓" : "Press ⌘C") : idle;
  /** For screen readers. */
  const announcement = state ? (state.ok ? "Copied to the clipboard." : "Copy failed: the text is selected, press Command C.") : "";
  return { state, copy, label, announcement };
}
