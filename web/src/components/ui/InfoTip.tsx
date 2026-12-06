"use client";
import type { ReactNode } from "react";

// A small "?" circle that shows a short card on hover or keyboard focus. For reference you glance at mid-task (your
// recurring mistakes, an opening checklist), never for anything you need in order to act.
// `up` opens the card above the circle, for one that sits at the bottom of the screen.
export function InfoTip({ label, children, align = "end", up = false, onOpen, button = false }: { label: string; children: ReactNode; align?: "start" | "end"; up?: boolean; onOpen?: () => void; button?: boolean }) {
  return (
    <span className={`info-tip is-${align}${up ? " is-up" : ""}`} onMouseEnter={onOpen} onFocus={onOpen}>
      <button type="button" className={button ? "button icon-button info-tip-btn" : "info-tip-dot"} aria-label={label}>?</button>
      <span className="info-tip-card" role="tooltip">{children}</span>
    </span>
  );
}
