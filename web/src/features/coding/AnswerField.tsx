"use client";
import { useEffect, useRef, type Ref } from "react";
import { deleteRefAt, refSpans } from "./refs";

export function AnswerField({ id, label, value, counts, onChange, onBlur, onFocus, inputRef, placeholder, maxLength = 12000, visible = true }: {
  id: string; label: string; value: string; counts: Record<string, number>; onChange: (text: string) => void;
  onBlur: () => void; onFocus?: () => void; inputRef: Ref<HTMLTextAreaElement>; placeholder: string; maxLength?: number; visible?: boolean;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (el && el.getClientRects().length) { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; }
  }, [value, visible]);
  const out: React.ReactNode[] = []; let at = 0;
  refSpans(value, counts).forEach((s, i) => {
    out.push(value.slice(at, s.from), <mark key={i} className="cw-reftok">{value.slice(s.from, s.to)}</mark>);
    at = s.to;
  });
  out.push(value.slice(at), "\n");
  return <div className="cw-field">
    <label className="cw-answer-label" htmlFor={id}>{label}</label>
    <div className="textarea cw-mirror" ref={mirror} aria-hidden="true">{out}</div>
    <textarea id={id} ref={(el) => {
      box.current = el;
      if (typeof inputRef === "function") inputRef(el); else if (inputRef) inputRef.current = el;
    }} className="textarea cw-text" aria-label={label} data-dictate rows={6} autoComplete="off" spellCheck={false}
      placeholder={placeholder} maxLength={maxLength} value={value} onBlur={onBlur} onFocus={onFocus}
      onChange={(e) => onChange(e.target.value)}
      onScroll={(e) => { if (mirror.current) mirror.current.scrollTop = e.currentTarget.scrollTop; }}
      onKeyDown={(e) => {
        const el = e.currentTarget;
        if ((e.key !== "Backspace" && e.key !== "Delete") || el.selectionStart !== el.selectionEnd) return;
        const next = deleteRefAt(el.value, el.selectionStart, e.key === "Delete", counts);
        if (!next) return;
        e.preventDefault(); onChange(next.text);
        requestAnimationFrame(() => el.setSelectionRange(next.cursor, next.cursor));
      }} />
  </div>;
}
