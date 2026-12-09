"use client";

import { useCallback, useSyncExternalStore } from "react";

export type HashSelection = { projectId: string | null; environmentId: string | null };

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

function readSelection(hash: string): HashSelection {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const projectId = params.get("p");
  const environmentId = params.get("e");
  return {
    projectId: projectId && SAFE_ID.test(projectId) ? projectId : null,
    environmentId: environmentId && SAFE_ID.test(environmentId) ? environmentId : null,
  };
}

function subscribe(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

/**
 * Keeps the selected project and environment in the URL fragment
 * (`#p=…&e=…`). Browsers never send the fragment to the server or in the
 * Referer header, so the server cannot see which project is open. Only
 * opaque record and environment IDs are stored, never names or keys.
 */
export function useHashSelection() {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash, () => "");
  const selection = readSelection(hash);

  const select = useCallback((next: HashSelection) => {
    const params = new URLSearchParams();
    if (next.projectId) params.set("p", next.projectId);
    if (next.projectId && next.environmentId) params.set("e", next.environmentId);
    const value = params.toString();
    if (value) {
      window.location.hash = value;
    } else {
      window.history.pushState(null, "", window.location.pathname + window.location.search);
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    }
  }, []);

  return { ...selection, select };
}
