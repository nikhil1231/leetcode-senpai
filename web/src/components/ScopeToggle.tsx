"use client";
import { useEffect } from "react";
import { savedScope, useUi, type Scope } from "@/lib/ui-store";

let loaded = false;

// The scope the LeetCode stats count, remembered per browser.
export function useScope(): Scope {
  const scope = useUi((s) => s.scope);
  useEffect(() => {
    if (loaded) return;
    loaded = true;
    const saved = savedScope();
    if (saved !== useUi.getState().scope) useUi.setState({ scope: saved });
  }, []);
  return scope;
}

// Core counts the library you chose; All adds the unseen problems you have explored.
export function ScopeToggle() {
  const scope = useScope();
  const setScope = useUi((s) => s.setScope);
  const opt = (v: Scope, label: string, title: string) => (
    <button type="button" className={scope === v ? "sel" : ""} aria-pressed={scope === v} title={title} onClick={() => setScope(v)}>{label}</button>
  );
  return (
    <div className="pill-group scope-toggle" role="group" aria-label="Which problems to count">
      {opt("core", "Core", "Only your library")}
      {opt("all", "All", "Your library plus the new problems you have explored")}
    </div>
  );
}
