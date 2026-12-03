"use client";
import { labelOf, summarise, VERDICT_WORD, type Answer, type Pattern } from "./model";

// The end of a round: the score, each pattern's tally, and every miss with its signal (and the model's note on the
// reason, when one is configured and has answered). Missed reps can be run again straight away.
export function SprintSummary({ answers, patterns, grading, onRetry, onNew, onDone, retrying }: { answers: Answer[]; patterns: Pattern[]; grading: boolean; onRetry: () => void; onNew: () => void; onDone: () => void; retrying: boolean }) {
  const s = summarise(answers);
  if (!s.n) {
    return (
      <div className="sp-summary">
        <p className="empty">No reps answered this round.</p>
        <div className="sp-summary-foot"><button className="button is-ghost" onClick={onNew}>New round</button><button id="btn-done-sprint" className="button is-primary" onClick={onDone}>Done</button></div>
      </div>);
  }
  return (
    <div className="sp-summary">
      <div className="sp-score">
        <div className="sp-score-main"><b>{Math.round(s.score * 100)}%</b><span>{s.counts.correct} of {s.n} correct{s.counts.partial ? `, ${s.counts.partial} partly right` : ""}</span></div>
        <dl className="sp-score-grid">
          {(["correct", "partial", "wrong", "skipped"] as const).map((k) => <div key={k} className={`is-${k}`}><dt>{VERDICT_WORD[k]}</dt><dd>{s.counts[k]}</dd></div>)}
          <div><dt>Median time</dt><dd>{s.medianTime != null ? `${s.medianTime}s` : "-"}</dd></div>
        </dl>
      </div>

      <h3 className="sp-h">By pattern</h3>
      <ul className="sp-bycat">{s.patterns.map((c) => (
        <li key={c.pattern}><span>{labelOf(c.pattern, patterns)}</span><span className="sp-cat-bar" aria-hidden="true"><i style={{ width: `${(100 * c.correct) / c.total}%` }} /></span><span className="sp-muted">{c.correct}/{c.total}</span></li>))}</ul>

      <h3 className="sp-h">{s.misses.length ? `To look at again (${s.misses.length})` : "No misses this round"}</h3>
      {grading && <p className="sp-note"><span className="spinner spinner-sm" /> Reading your reasons...</p>}
      {s.misses.length > 0 && <ul className="sp-misses">{s.misses.map((a) => (
        <li key={a.key} className={`is-${a.verdict}`}>
          <div className="sp-miss-head"><b>{a.title}</b><span className={`sp-pill is-${a.verdict}`}>{VERDICT_WORD[a.verdict]}</span></div>
          <div className="sp-muted">{a.verdict === "skipped" ? "Skipped" : <>You said {labelOf(a.predicted, patterns)}{a.why ? `: ${a.why}` : ""}</>}. The pattern is <b>{labelOf(a.pattern, patterns)}</b>.</div>
          {(a.signal || a.key_ideas?.length) ? <div className="sp-miss-signal">{a.signal || a.key_ideas?.join("; ")}</div> : null}
          {a.note && <div className="sp-miss-note">On your reason: {a.note}</div>}
        </li>))}</ul>}
      {s.misses.length === 0 && <p className="sp-note">Every rep recognised. Try a harder difficulty or more patterns next time.</p>}

      <div className="sp-summary-foot">
        {s.misses.length > 0 && <button type="button" className="button is-ghost" disabled={retrying} onClick={onRetry}>{retrying ? "Building..." : s.misses.length === 1 ? "Run the miss again" : `Run the ${s.misses.length} misses again`}</button>}
        <button type="button" className="button is-ghost" onClick={onNew}>New round</button>
        <button id="btn-done-sprint" type="button" className="button is-primary" onClick={onDone}>Done</button>
      </div>
    </div>
  );
}
