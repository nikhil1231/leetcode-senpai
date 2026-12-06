"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { sanitizeProblemHtml } from "@/components/ProblemStatement";
import { DifficultyBadge } from "@/components/ui/Badge";
import { api } from "@/lib/api";
import { fmtTime } from "@/lib/format";
import { grouped, indexForKey, keyFor, labelOf, VERDICT_WORD, type Answer, type Pattern, type Rep } from "./model";

const REPORT_REASONS = ["Names the pattern", "Ambiguous or underspecified", "Examples look wrong", "Too easy for its difficulty"];

function Progress({ total, index, answers }: { total: number; index: number; answers: Answer[] }) {
  return (
    <ol className="sp-dots" aria-label={`Rep ${Math.min(index + 1, total)} of ${total}`}>
      {Array.from({ length: total }, (_, i) => {
        const a = answers[i];
        return <li key={i} className={a ? `is-${a.verdict}` : i === index ? "is-current" : ""} title={a ? `${i + 1}: ${VERDICT_WORD[a.verdict]}` : `${i + 1}`} />;
      })}
    </ol>
  );
}

function Timer({ seconds, startedAt, running }: { seconds: number; startedAt: number; running: boolean }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!running) return; const t = setInterval(() => setNow(Date.now()), 250); return () => clearInterval(t); }, [running]);
  const elapsed = Math.max(0, (now - startedAt) / 1000);
  const left = Math.max(0, seconds - elapsed);
  return (
    <div className={`sp-timer${left === 0 ? " is-expired" : left <= 10 ? " is-low" : ""}`} id="sprint-countdown">
      <span className="sp-timer-bar" aria-hidden="true"><i style={{ width: `${(100 * left) / seconds}%` }} /></span>
      <span className="sp-timer-text">{left === 0 ? "Time's up" : fmtTime(Math.ceil(left))}</span>
    </div>
  );
}

// The signal leads: what in the statement points at the pattern. How it is solved is folded underneath, since the
// sprint drills spotting, not solving. A real problem's signal may still be being written when the answer comes back.
function Feedback({ answer, patterns, roundId, onNext, onReport, onSignal, last }: {
  answer: Answer; patterns: Pattern[]; roundId: string; onNext: () => void; onReport?: (reason: string) => void;
  onSignal: (key: string, signal: string | null) => void; last: boolean;
}) {
  const [reporting, setReporting] = useState(false);
  const [reported, setReported] = useState(false);
  const next = useRef<HTMLButtonElement>(null);
  useEffect(() => { next.current?.focus(); }, []);
  useEffect(() => {
    if (answer.signal || !answer.signal_pending || !roundId) return;
    let live = true;
    api<{ signal: string | null }>(`/sprint/signal?round_id=${encodeURIComponent(roundId)}&key=${encodeURIComponent(answer.key)}`)
      .then((d) => { if (live) onSignal(answer.key, d.signal); }, () => { if (live) onSignal(answer.key, null); });
    return () => { live = false; };
  }, [answer.key, answer.signal, answer.signal_pending, roundId, onSignal]);
  const solved = (answer.key_ideas?.length || 0) > 0 || !!answer.approach;
  const also = answer.accepted.filter((p) => p !== answer.pattern).map((p) => labelOf(p, patterns));
  const about = patterns.find((p) => p.id === answer.pattern)?.about;
  return (
    <section className={`sp-feedback is-${answer.verdict}`} aria-live="polite">
      <div className="sp-verdict"><b>{VERDICT_WORD[answer.verdict]}</b>{answer.time != null && answer.verdict !== "skipped" && <span className="sp-muted">{answer.time}s</span>}</div>
      <dl className="sp-facts">
        <dt>Pattern</dt><dd><b title={about}>{labelOf(answer.pattern, patterns)}</b>{also.length > 0 && <span className="sp-muted"> (also accepted: {also.join(", ")})</span>}</dd>
        {answer.verdict !== "skipped" && <><dt>You said</dt><dd>{labelOf(answer.predicted, patterns)}{answer.why ? <span className="sp-muted">: {answer.why}</span> : null}</dd></>}
      </dl>
      {answer.signal ? <p className="sp-signal"><span className="sp-label">How to spot it</span>{answer.signal}</p>
        : answer.signal_pending ? <p className="sp-signal sp-muted"><span className="spinner spinner-sm" /> Working out what gives it away...</p> : null}
      {solved && (
        <details className="sp-solved" open={!answer.signal && !answer.signal_pending}>
          <summary>How it's solved</summary>
          {answer.key_ideas && answer.key_ideas.length > 0 && <ul>{answer.key_ideas.map((k) => <li key={k}>{k}</li>)}</ul>}
          {answer.approach && <p>{answer.approach}</p>}
        </details>)}
      {answer.tags && answer.tags.length > 0 && <p className="sp-tags">{answer.tags.map((t) => <span key={t} className="tag">{t}</span>)}</p>}
      {answer.reason && <p className="sp-note">{answer.reason}</p>}
      <div className="sp-feedback-foot">
        {answer.url && <a className="button is-ghost" href={answer.url} target="_blank" rel="noreferrer">Open on LeetCode</a>}
        {onReport && !reported && (reporting
          ? <span className="sp-report">{REPORT_REASONS.map((r) => <button key={r} type="button" className="sp-link" onClick={() => { onReport(r); setReported(true); }}>{r}</button>)}</span>
          : <button type="button" className="sp-link" onClick={() => setReporting(true)}>Report this question</button>)}
        {reported && <span className="sp-muted">Removed. The next questions for this pattern will avoid it.</span>}
        <button ref={next} id="btn-sprint-next" type="button" className="button is-primary" onClick={onNext}>{last ? "See results" : "Next"} <kbd>Enter</kbd></button>
      </div>
    </section>
  );
}

// One rep: the statement on the left, the patterns in their groups (each with a key) and a one-line reason on the
// right. Answering shows the verdict and the signal in place of the picker; Enter moves on.
export function SprintPlay({ roundId, rep, index, total, answers, statement, patterns, seconds, startedAt, saving, feedback, onSubmit, onSkip, onNext, onEnd, onReport, onSignal }: {
  roundId: string; rep: Rep; index: number; total: number; answers: Answer[]; statement: string | null | undefined; patterns: Pattern[];
  seconds: number; startedAt: number; saving: boolean; feedback: Answer | null;
  onSubmit: (pattern: string, why: string) => void; onSkip: () => void; onNext: () => void; onEnd: () => void; onReport: (reason: string) => void;
  onSignal: (key: string, signal: string | null) => void;
}) {
  const [category, setCategory] = useState("");
  const groups = useMemo(() => grouped(patterns), [patterns]);
  const [why, setWhy] = useState("");
  const whyRef = useRef<HTMLInputElement>(null);
  const html = useMemo(() => (statement ? sanitizeProblemHtml(statement) : ""), [statement]);
  useEffect(() => { setCategory(""); setWhy(""); }, [rep.key]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey || t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName)) return;
      if (feedback) return;   // the Next button has focus: Enter presses it
      const i = indexForKey(e.key);
      if (i >= 0 && i < patterns.length) { e.preventDefault(); setCategory(patterns[i].id); whyRef.current?.focus(); }
      else if (e.key === "Enter" && category && !saving) { e.preventDefault(); onSubmit(category, why); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [patterns, category, why, saving, feedback, onSubmit]);

  const shownTitle = feedback ? rep.title : rep.display_title || `Problem ${index + 1}`;
  return (
    <div className="sp-play">
      <div className="sp-play-head">
        <Progress total={total} index={index} answers={answers} />
        {!feedback && <Timer key={rep.key} seconds={seconds} startedAt={startedAt} running={!feedback} />}
      </div>
      <div className="sp-layout">
        <section className="sp-statement">
          <div className="sp-problem-head">
            <h3>{shownTitle}{!feedback && !rep.display_title && <span className="sp-muted sp-hidden-title"> (title hidden: it names the pattern)</span>}</h3>
            <div className="sp-head-tags">
              {rep.source === "ai" && <span className="tag sp-ai-tag" title="Written for you and checked by a second model">AI question</span>}
              {rep.returning && !feedback && <span className="tag" title="You missed this before">Back again</span>}
              {feedback && <DifficultyBadge difficulty={rep.difficulty} />}
            </div>
          </div>
          <div className="recall-statement sp-prompt">
            {statement === undefined ? <p className="sp-muted"><span className="spinner spinner-sm" /> Loading the statement...</p>
              : html ? <div dangerouslySetInnerHTML={{ __html: html }} />
                : <p className="sp-muted">This statement could not be loaded. Skip it, or go by the title: {rep.title}.</p>}
          </div>
        </section>
        {feedback ? <Feedback key={rep.key} answer={feedback} patterns={patterns} roundId={roundId} onSignal={onSignal} onNext={onNext} last={index + 1 >= total} onReport={rep.source === "ai" ? onReport : undefined} />
          : (
            <section className="sp-answer">
              <span className="sp-label">Pattern <span className="sp-muted">press a key or click</span></span>
              <div className="sp-picker" id="sprint-category" role="radiogroup" aria-label="Pattern">
                {groups.map((g) => (
                  <div key={g.group} className="sp-pick-group">
                    <span className="sp-pick-group-name">{g.group}</span>
                    <div className="sp-pick-items">{g.items.map(({ pattern: p, index: i }) => (
                      <button key={p.id} type="button" role="radio" aria-checked={category === p.id} className={category === p.id ? "sel" : ""} title={p.about}
                        onClick={() => { setCategory(p.id); whyRef.current?.focus(); }}><kbd>{keyFor(i)}</kbd>{p.label}</button>))}</div>
                  </div>))}
              </div>
              <label className="sp-label" htmlFor="sprint-why">What gave it away <span className="sp-muted">optional</span></label>
              <input ref={whyRef} id="sprint-why" className="input" type="text" autoComplete="off" placeholder="e.g. longest contiguous run under a limit"
                value={why} onChange={(e) => setWhy(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") { e.currentTarget.blur(); return; }
                  if (e.key === "Enter" && !e.nativeEvent.isComposing && !saving && category) { e.preventDefault(); onSubmit(category, why); }
                }} />
              <div className="sp-answer-foot">
                <button type="button" className="button is-ghost" onClick={onEnd}>End round</button>
                <button type="button" className="button is-ghost" onClick={onSkip} disabled={saving}>Show answer</button>
                <button id="btn-sprint-submit" type="button" className="button is-primary" disabled={saving || !category} onClick={() => onSubmit(category, why)}>
                  {saving ? <><span className="spinner spinner-sm" /> Checking...</> : <>Answer <kbd>Enter</kbd></>}</button>
              </div>
            </section>)}
      </div>
    </div>
  );
}
