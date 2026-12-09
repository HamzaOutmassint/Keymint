"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export const REVEAL_DURATION_MS = 30_000;

type State = { scope: string; revealed: ReadonlySet<string> };

/**
 * Tracks which values are revealed. Each reveal hides itself after 30 seconds,
 * and everything hides when the page is hidden, when `scope` changes (another
 * project or environment), and on unmount. Locking the vault unmounts the page.
 */
export function useRevealedValues(scope: string) {
  const [state, setState] = useState<State>(() => ({ scope, revealed: new Set() }));
  const timers = useRef(new Map<string, number>());

  // A new scope starts with nothing revealed (reset during render, not in an effect).
  let revealed = state.revealed;
  if (state.scope !== scope) {
    revealed = new Set();
    setState({ scope, revealed });
  }

  const clearTimers = useCallback(() => {
    for (const timer of timers.current.values()) window.clearTimeout(timer);
    timers.current.clear();
  }, []);

  const hideAll = useCallback(() => {
    clearTimers();
    setState((current) => (current.revealed.size ? { ...current, revealed: new Set() } : current));
  }, [clearTimers]);

  const hide = useCallback((id: string) => {
    const timer = timers.current.get(id);
    if (timer !== undefined) window.clearTimeout(timer);
    timers.current.delete(id);
    setState((current) => {
      if (!current.revealed.has(id)) return current;
      const next = new Set(current.revealed);
      next.delete(id);
      return { ...current, revealed: next };
    });
  }, []);

  const reveal = useCallback((id: string) => {
    const previous = timers.current.get(id);
    if (previous !== undefined) window.clearTimeout(previous);
    timers.current.set(id, window.setTimeout(() => hide(id), REVEAL_DURATION_MS));
    setState((current) => ({ ...current, revealed: new Set(current.revealed).add(id) }));
  }, [hide]);

  // Timers of the previous scope must not outlive it.
  useEffect(() => clearTimers, [scope, clearTimers]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") hideAll();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [hideAll]);

  return { isRevealed: (id: string) => revealed.has(id), reveal, hide, hideAll };
}
