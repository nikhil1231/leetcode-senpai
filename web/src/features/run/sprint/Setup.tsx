"use client";
import { aiReady, grouped, labelOf, poolSize, weakest, type Prefs, type Setup as SetupData } from "./model";

const ago = (ts?: number | null) => {
  if (!ts) return "";
  const d = Math.floor((Date.now() / 1000 - ts) / 86400);
  return d <= 0 ? "today" : d === 1 ? "yesterday" : `${d} days ago`;
};

function Seg<T extends string | number>({ label, value, options, fmt, onChange }: { label: string; value: T; options: T[]; fmt?: (v: T) => string; onChange: (v: T) => void }) {
  return (
    <div className="sp-field"><span className="sp-label">{label}</span>
      <div className="sp-seg" role="radiogroup" aria-label={label}>{options.map((o) => (
        <button key={String(o)} type="button" role="radio" aria-checked={value === o} className={value === o ? "sel" : ""} onClick={() => onChange(o)}>{fmt ? fmt(o) : String(o)}</button>))}</div>
    </div>
  );
}

// The pre-round screen: difficulty, length, time per rep, patterns (in their groups) and AI questions. Every change is saved, so the
// next round starts with one click (or Enter).
export function SprintSetup({ data, prefs, onChange, onStart, starting }: { data: SetupData; prefs: Prefs; onChange: (p: Prefs) => void; onStart: () => void; starting: boolean }) {
  const all = data.patterns.map((p) => p.id);
  const selected = new Set(prefs.patterns.length ? prefs.patterns : all);
  const pool = poolSize(data.patterns, prefs);
  const ai = aiReady(data.ai, [...selected]);
  const toggleDiff = (d: string) => {
    const has = prefs.difficulties.includes(d);
    if (has && prefs.difficulties.length === 1) return;
    onChange({ ...prefs, difficulties: data.difficulties.filter((x) => (x === d ? !has : prefs.difficulties.includes(x))) });
  };
  const toggle = (id: string) => {
    if (!prefs.patterns.length) { onChange({ ...prefs, patterns: [id] }); return; }   // from "all", a click narrows to that one
    const next = new Set(selected);
    if (next.has(id)) next.delete(id); else next.add(id);
    onChange({ ...prefs, patterns: next.size === all.length || next.size === 0 ? [] : all.filter((x) => next.has(x)) });
  };
  const weak = weakest(data.patterns);
  const names = (ids: string[]) => ids.map((id) => labelOf(id, data.patterns));
  return (
    <div className="sp-setup" onKeyDown={(e) => { if (e.key === "Enter" && (e.target as HTMLElement).tagName !== "BUTTON" && pool > 0 && !starting) onStart(); }}>
      <p className="sp-lead">Read each statement, name the pattern that solves it, and say in a few words what gave it away. You see the answer straight after each rep, and the ones you miss come back in a later round.</p>
      <div className="sp-row">
        <div className="sp-field"><span className="sp-label">Difficulty</span>
          <div className="sp-seg" role="group" aria-label="Difficulty">{data.difficulties.map((d) => (
            <button key={d} type="button" aria-pressed={prefs.difficulties.includes(d)} className={`${prefs.difficulties.includes(d) ? "sel" : ""} sp-diff-${d.toLowerCase()}`} onClick={() => toggleDiff(d)}>{d}</button>))}</div>
        </div>
        <Seg label="Reps" value={prefs.size} options={data.sizes} onChange={(size) => onChange({ ...prefs, size })} />
        <Seg label="Time per rep" value={prefs.seconds} options={data.seconds} fmt={(s) => `${s}s`} onChange={(seconds) => onChange({ ...prefs, seconds })} />
      </div>

      <div className="sp-field">
        <div className="sp-label-row"><span className="sp-label">Patterns <span className="sp-muted">{prefs.patterns.length ? `${prefs.patterns.length} of ${all.length}` : "all, click one to narrow down"}</span></span>
          <span className="sp-links">
            <button type="button" className="sp-link" onClick={() => onChange({ ...prefs, patterns: [] })}>All</button>
            <button type="button" className="sp-link" onClick={() => onChange({ ...prefs, patterns: weak })} aria-label="Weakest 5" title={names(weak).join(", ")}>Weakest 5</button>
          </span></div>
        <div className="sp-groups">{grouped(data.patterns).map((g) => (
          <div key={g.group} className="sp-group" role="group" aria-label={g.group}>
            <span className="sp-group-name">{g.group}</span>
            <div className="sp-cats">{g.items.map(({ pattern: c }) => {
              const n = prefs.difficulties.reduce((m, d) => m + (c.pool[d] || 0), 0);
              const on = selected.has(c.id);
              return (
                <button key={c.id} type="button" aria-pressed={on} title={`${c.about}\n${c.answered ? `${c.correct} of ${c.answered} right lately` : "New"}, ${n.toLocaleString()} problems`} aria-label={`${c.label}: ${c.answered ? `${c.correct} of ${c.answered} right lately` : "new"}, ${n} problems`} className={`sp-cat${on ? " sel" : ""}${n ? "" : " is-empty"}`} onClick={() => toggle(c.id)}>
                  <span className="sp-cat-name">{c.label}</span>
                  <span className="sp-cat-meta" title={`${c.answered ? `${c.correct} of ${c.answered} right in recent sprints` : "Not answered yet"}, ${n.toLocaleString()} problems`}>
                    {c.answered ? `${c.correct}/${c.answered}` : "new"} · {n.toLocaleString()}</span>
                  {c.answered > 0 && <span className="sp-cat-bar" aria-hidden="true"><i style={{ width: `${Math.round((100 * c.correct) / c.answered)}%` }} /></span>}
                </button>);
            })}</div>
          </div>))}</div>
      </div>

      <div className={`sp-ai${prefs.ai ? " is-on" : ""}${data.ai.available ? "" : " is-off"}`}>
        <label className="sp-switch">
          <input type="checkbox" role="switch" checked={prefs.ai} disabled={!data.ai.available} onChange={(e) => onChange({ ...prefs, ai: e.target.checked })} />
          <span className="sp-switch-track" aria-hidden="true"><i /></span>
          <span><b>AI-written questions</b><span className="sp-muted"> Original LeetCode-style problems for the same patterns, mixed in with real ones.</span></span>
        </label>
        {!data.ai.available ? <p className="sp-note">No model is configured, so rounds use LeetCode problems only.</p>
          : prefs.ai && (
            <p className="sp-note">
              {ai.ready ? <>{ai.ready} ready across {ai.patternsReady} {ai.patternsReady === 1 ? "pattern" : "patterns"}. </> : <>None ready yet; this round uses real problems until they are. </>}
              {ai.writing.length > 0 && <span className="sp-writing"><span className="spinner spinner-sm" /> Writing {ai.writing.length > 3 ? `${names(ai.writing.slice(0, 3)).join(", ")} and ${ai.writing.length - 3} more` : names(ai.writing).join(", ")}. </span>}
              They are written {data.ai.block_size || 5} at a time per pattern, and each is solved blind by a second model before you see it. Opening a batch starts the next one.
              {ai.errors.length > 0 && <span className="sp-warn"> Last attempt failed for {names(ai.errors).join(", ")}.</span>}
            </p>)}
      </div>

      <div className="sp-setup-foot">
        <p className="sp-note">
          {pool.toLocaleString()} problems match.{" "}
          {data.catalog.syncing ? <><span className="spinner spinner-sm" /> Fetching the LeetCode catalogue; your library is used until it arrives.</>
            : data.catalog.total ? <>Full LeetCode catalogue ({data.catalog.total.toLocaleString()} free problems), updated {ago(data.catalog.synced_at)}.</>
              : data.catalog.error ? <span className="sp-warn">The LeetCode catalogue could not be fetched ({data.catalog.error}); using your library.</span>
                : "Using your library."}
        </p>
        <button id="btn-begin-sprint" type="button" className="button is-primary" disabled={!pool || starting} onClick={onStart}>
          {starting ? <><span className="spinner spinner-sm" /> Building round...</> : `Start ${prefs.size} reps`}</button>
      </div>
    </div>
  );
}
