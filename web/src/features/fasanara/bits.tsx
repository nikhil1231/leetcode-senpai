"use client";
import { useState } from "react";

// Small pieces shared by the Fasanara views.

/** A question with its answer folded away, to say out loud before looking. */
export function Reveal({ q, a, open: initial = false }: { q: string; a: string; open?: boolean }) {
  const [open, setOpen] = useState(initial);
  return (
    <div className={`fz-reveal${open ? " is-open" : ""}`}>
      <button type="button" className="fz-reveal-q" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>{q}</span><span className="fz-reveal-mark" aria-hidden="true">{open ? "−" : "+"}</span>
      </button>
      {open && <p className="fz-reveal-a">{a}</p>}
    </div>
  );
}

/** A command or query, with a copy button. */
export function CodeBlock({ text, label }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1400); }, () => {});
  };
  return (
    <figure className="fz-code">
      {label && <figcaption>{label}</figcaption>}
      <pre><code>{text}</code></pre>
      <button type="button" className="fz-copy" onClick={copy} aria-label={label ? `Copy: ${label}` : "Copy"}>{copied ? "Copied" : "Copy"}</button>
    </figure>
  );
}

export function SectionTitle({ title, sub }: { title: string; sub?: string }) {
  return (
    <header className="fz-section-title">
      <h2>{title}</h2>
      {sub && <p>{sub}</p>}
    </header>
  );
}

/** Filter chips: one choice from a list, "All" first. */
export function Chips({ options, value, onChange, label }: { options: string[]; value: string; onChange: (v: string) => void; label: string }) {
  return (
    <div className="fz-filter" role="group" aria-label={label}>
      {["All", ...options].map((o) => (
        <button key={o} type="button" className={`fz-filter-chip${value === o ? " is-active" : ""}`} aria-pressed={value === o} onClick={() => onChange(o)}>{o}</button>
      ))}
    </div>
  );
}
