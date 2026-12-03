"use client";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { useFlow } from "@/lib/flow-store";
import { useToast } from "@/lib/toast";
import { ComplexityFields } from "@/components/forms/ComplexityFields";
import { ProblemStatement } from "@/components/ProblemStatement";
import { Loader } from "@/components/ui/Loader";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
// The plan drill: a new problem, blind, and only the plan. Between a sprint (name the pattern) and a full solve, it
// practises the step that decides most stuck solves: getting from the pattern to an idea you could code. It's graded
// the way a solve's plan is, nothing is scheduled, and the problem stays new for a real solve later.
const VERDICT: Record<string, string> = { viable: "Ready to code", partial: "Missing the key step", wrong: "Wouldn't work", unknown: "Not graded" };
const fmtClock = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;

export function PlanDrillModal({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const requestStart = useFlow((s) => s.requestStart);
  const [pick, setPick] = useState<{ slug: string; title: string } | null>(null);
  const [none, setNone] = useState(false);
  const [approach, setApproach] = useState("");
  const [time, setTime] = useState("");
  const [space, setSpace] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Any>(null);
  const [tally, setTally] = useState({ done: 0, ready: 0 });
  const opened = useRef(Date.now());
  const [now, setNow] = useState(Date.now());
  const ref = useRef<HTMLTextAreaElement>(null);

  const next = async () => {
    setResult(null); setApproach(""); setTime(""); setSpace(""); setPick(null);
    try {
      const r = await api("/plan-drill/next");
      if (!r.slug) { setNone(true); return; }
      setPick(r); opened.current = Date.now(); setNow(Date.now());
    } catch (e) { toast((e as Error).message); }
  };
  useEffect(() => { void next(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (result) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [result]);
  useEffect(() => { if (pick) ref.current?.focus(); }, [pick]);
  useEffect(() => {   // the textarea is disabled once graded, so focus can leave the dialog
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  const ctx = useQuery({ queryKey: ["api", "recall-context", pick?.slug], queryFn: () => api(`/problem/${encodeURIComponent(pick!.slug)}/recall-context`), enabled: !!pick, retry: false });
  const sec = Math.max(0, Math.round((now - opened.current) / 1000));

  const submit = async () => {
    if (!pick || !approach.trim()) { toast("Write your plan first."); return; }
    setBusy(true);
    try {
      const r = await api("/plan-drill", "POST", { slug: pick.slug, approach: approach.trim(), complexity_time: time.trim() || null, complexity_space: space.trim() || null, elapsed_sec: sec });
      setResult(r);
      setTally((t) => ({ done: t.done + 1, ready: t.ready + (r.grade?.approach_verdict === "viable" ? 1 : 0) }));
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  const solve = () => { if (!pick) return; onClose(); requestStart({ slug: pick.slug, kind: "new", title: pick.title, plan: approach.trim() }); };
  const g = result?.grade;

  return (
    <div className="overlay" onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !result) { e.preventDefault(); void submit(); } }}>
      <div className="overlay-card recall-wide plan-drill" role="dialog" aria-modal="true" aria-labelledby="plan-drill-heading">
        <div className="modal-titlebar">
          <div><h2 className="modal-title" id="plan-drill-heading">Plan drill</h2>
            <p className="small">{pick?.title || "Picking a problem…"}{tally.done > 0 && <> · {tally.ready} of {tally.done} ready to code this round</>}</p></div>
          <div className="predict-titlebar-side">
            {!result && pick && <span className={`predict-clock${sec >= 5 * 60 ? " is-over" : ""}`} title="Aim for a plan within five minutes">{fmtClock(sec)}</span>}
            <button className="button is-ghost is-small icon-button" type="button" aria-label="Close" title="Close" onClick={onClose}>&times;</button>
          </div>
        </div>
        {none ? <p className="empty plan-drill-wide">No new problems left in your core library. Import a pack in Discover.</p> : !pick ? <div className="plan-drill-wide"><Loader message="Picking a new problem…" /></div> : <>
          <div className="plan-drill-statement">{ctx.isLoading ? <Loader message="Loading the problem…" /> : <ProblemStatement problem={ctx.data} slug={pick.slug} error={ctx.error as Error | null} />}</div>
          <p className="help">Only the plan: the key idea and why it works, as you&apos;d say it before typing. The difficulty and topic show after.</p>
          <label className="label-sm" htmlFor="plan-drill-text">How would you solve it?</label>
          <textarea id="plan-drill-text" ref={ref} className="textarea" data-dictate rows={4} autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
            disabled={!!result || busy} value={approach} onChange={(e) => setApproach(e.target.value)}
            placeholder="e.g. sort the intervals by start, then sweep once, merging each into the last kept interval when they overlap." />
          <div className="mt-2"><ComplexityFields idPrefix="plan-drill" time={time} space={space} onTime={setTime} onSpace={setSpace} disabled={!!result || busy} timeLabel="Target time" spaceLabel="Target space" /></div>
          {result && (
            <div id="plan-drill-grade" className="recall-grade">
              <div className="grade-score">{g ? <>Plan: <b>{VERDICT[g.approach_verdict] || VERDICT.unknown}</b></> : result.llm ? <b>Grading failed</b> : <b>Compare it yourself</b>}
                <span className="small"> · {[result.difficulty, result.category].filter(Boolean).join(" · ")}</span></div>
              {g?.note && <p className="grade-analysis">{g.note}</p>}
              {g?.missing_step && <div className="grade-bullets grade-negatives"><b>The key step</b><ul><li>{g.missing_step}</li></ul></div>}
              {result.key_ideas?.length > 0 && <div className="grade-bullets grade-positives"><b>Key ideas</b><ul>{result.key_ideas.map((k: string, i: number) => <li key={i}>{k}</li>)}</ul></div>}
              {(result.optimal_time || result.optimal_space) && <p className="small">Optimal: {[result.optimal_time && `time ${result.optimal_time}`, result.optimal_space && `space ${result.optimal_space}`].filter(Boolean).join(", ")}</p>}
              {!g && !result.key_ideas?.length && <p className="small">No key ideas cached for this one yet. The editorial on LeetCode has them.</p>}
            </div>
          )}
          <div className="overlay-actions">
            {!result ? <>
              <button className="button is-ghost" type="button" onClick={onClose}>Done</button>
              <button id="btn-plan-drill-skip" className="button" type="button" disabled={busy} onClick={() => void next()}>Skip this one</button>
              <button id="btn-plan-drill-check" className="button is-primary" type="button" disabled={busy || !approach.trim()} aria-busy={busy || undefined} onClick={() => void submit()}>{busy ? <><span className="spinner spinner-sm" /> Grading…</> : "Check my plan"}</button>
            </> : <>
              <button className="button is-ghost" type="button" onClick={onClose}>Done</button>
              <button id="btn-plan-drill-solve" className="button" type="button" title="Start a full solve with this plan filled in" onClick={solve}>Solve it now</button>
              <button id="btn-plan-drill-next" className="button is-primary" type="button" onClick={() => void next()}>Next problem</button>
            </>}
          </div>
        </>}
      </div>
    </div>
  );
}
