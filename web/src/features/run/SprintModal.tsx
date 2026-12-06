"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { useToast } from "@/lib/toast";
import { useHeading } from "@/lib/heading";
import { Loader } from "@/components/ui/Loader";
import { PATTERNS, type Answer, type Prefs, type Rep, type Setup, type Verdict } from "./sprint/model";
import { SprintPlay } from "./sprint/Play";
import { SprintSetup } from "./sprint/Setup";
import { SprintSummary } from "./sprint/Summary";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type Round = { round_id: string; started_at: number; reps: Rep[]; prefs: Prefs; llm_enabled: boolean };
type Stage = "loading" | "setup" | "play" | "summary";

// Pattern sprint: a pre-round screen (difficulty, length, patterns, AI questions), then reps answered by key with the
// verdict and the signal shown at once, then a summary that can run the misses again. An open round resumes where it
// was left. Rounds are fetched outside TanStack Query: the /api/rev watcher invalidates every query after each submit,
// which would refetch /sprint/start and swap the reps mid-round. Statements are cached here for the same reason.
export function SprintModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [stage, setStage] = useState<Stage>("loading");
  const [round, setRound] = useState<Round | null>(null);
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<Answer[]>([]);
  const [feedback, setFeedback] = useState<Answer | null>(null);
  const [startedAt, setStartedAt] = useState(Date.now());
  const [saving, setSaving] = useState(false);
  const [starting, setStarting] = useState(false);
  const [grading, setGrading] = useState(false);
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [statements, setStatements] = useState<Record<string, string | null>>({});
  const asked = useRef(new Set<string>());
  const seen = useRef(new Set<string>());
  const opened = useRef(false);

  const setup = useQuery<Setup>({
    queryKey: ["api", "/sprint/setup"], queryFn: () => api("/sprint/setup"), enabled: stage === "setup",
    refetchInterval: (q) => {
      const d = q.state.data;
      return d && (d.catalog.syncing || Object.values(d.ai.patterns).some((c) => c.generating)) ? 5000 : false;
    },
  });
  useEffect(() => { if (setup.data && !prefs) setPrefs(setup.data.prefs); }, [setup.data, prefs]);

  // Every change to the settings is saved and, with AI questions on, starts batches for the chosen patterns.
  const prepareTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const changePrefs = (p: Prefs) => {
    setPrefs(p);
    clearTimeout(prepareTimer.current);
    prepareTimer.current = setTimeout(() => {
      api("/sprint/prepare", "POST", { prefs: p }).then((r: Any) => {
        qc.setQueryData<Setup>(["api", "/sprint/setup"], (old) => (old ? { ...old, ai: { ...old.ai, ...r.ai } } : old));
      }, (e: Error) => toast(e.message));
    }, 500);
  };
  useEffect(() => () => clearTimeout(prepareTimer.current), []);

  const begin = useCallback((data: Any) => {
    const reps: Rep[] = data.reps || [];
    setRound({ round_id: data.round_id, started_at: data.started_at, reps, prefs: data.prefs, llm_enabled: !!data.llm_enabled });
    const done: Answer[] = (data.results || []).map((a: Any) => {
      const rep = reps.find((r) => r.key === (a.sprint_key || a.slug));
      return { key: a.sprint_key || a.slug, title: a.sprint_title || rep?.title || a.slug, source: rep?.source || "library",
        pattern: rep?.pattern || a.sprint_pattern || "", accepted: rep?.accepted || [], predicted: a.sprint_predicted_pattern || undefined,
        why: a.approach, verdict: (a.sprint_verdict || "wrong") as Verdict, time: a.time_taken_sec, attempt_id: a.id, url: rep?.url };
    });
    setAnswers(done);
    setFeedback(null);
    setIndex(data.current_index || 0);
    setStartedAt(Date.now());
    if (!reps.length) { toast("No problems match these settings. Try more patterns or difficulties."); setStage("setup"); return; }
    setStage((data.current_index || 0) >= reps.length ? "summary" : "play");
  }, [toast]);

  // Opening: resume an open round, else show the pre-round screen.
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    api("/sprint/active").then((r: Any) => {
      if (r.active) return api("/sprint/start", "POST", {}).then(begin);
      setStage("setup");
    }).catch((e: Error) => { toast(e.message); setStage("setup"); });
  }, [begin, toast]);

  const start = async (body: Any) => {
    setStarting(true);
    try { begin(await api("/sprint/start", "POST", body)); } catch (e) { toast((e as Error).message); } finally { setStarting(false); }
  };

  // The ending timed session (another tab, the shell's End button) closes this modal. Answering the last rep also ends
  // it on the server, so once every rep is answered its absence means nothing: the last answer stays on screen.
  const answeredAll = !!round && answers.length >= round.reps.length;
  useEffect(() => {
    const check = (event: Event) => {
      const data = (event as CustomEvent).detail;
      if (round && !saving && stage === "play" && !answeredAll &&
          data.server_now >= round.started_at && !data.activities.some((a: { key: string }) => a.key === `sprint:${round.round_id}`)) onClose();
    };
    window.addEventListener("timed-sessions-status", check);
    return () => window.removeEventListener("timed-sessions-status", check);
  }, [round, saving, stage, answeredAll, onClose]);

  // Statements: the current rep and the next two, fetched once each.
  const reps = round?.reps || [];
  const rep = reps[index];
  useEffect(() => {
    if (stage !== "play") return;
    for (const r of reps.slice(index, index + 3)) {
      if (r.content_html || asked.current.has(r.key)) continue;
      asked.current.add(r.key);
      api(`/sprint/statement?slug=${encodeURIComponent(r.slug)}`).then(
        (d: Any) => setStatements((s) => ({ ...s, [r.key]: d.content_html })),
        () => setStatements((s) => ({ ...s, [r.key]: null })));
    }
  }, [stage, index, reps]);
  // A rep on screen: an AI question opens its batch, which starts the next one; a real problem starts its signal.
  useEffect(() => {
    if (stage !== "play" || !rep || !round || seen.current.has(rep.key)) return;
    seen.current.add(rep.key);
    void api("/sprint/seen", "POST", { round_id: round.round_id, index }).catch(() => undefined);
  }, [stage, rep, round, index]);

  // A signal that arrived after the answer: shown now, and in the summary's list of misses.
  const gotSignal = useCallback((key: string, signal: string | null) => {
    const fill = (a: Answer) => (a.key === key ? { ...a, signal: signal ?? a.signal, signal_pending: false } : a);
    setAnswers((xs) => xs.map(fill));
    setFeedback((f) => (f ? fill(f) : f));
  }, []);
  const elapsed = () => Math.max(0, Math.round((Date.now() - startedAt) / 1000));
  const record = async (pattern: string, why: string, skipped = false) => {
    if (!round || !rep || saving) return;
    setSaving(true);
    try {
      const r = await api("/sprint/submit", "POST", { round_id: round.round_id, slug: rep.key, predicted_pattern: pattern, why: why.trim(), time_taken_sec: elapsed(), skipped });
      const a: Answer = { key: rep.key, title: rep.title, source: rep.source, pattern: r.pattern, accepted: r.accepted || [r.pattern],
        predicted: pattern || undefined, why: why.trim(), verdict: r.verdict, time: elapsed(), url: r.url || rep.url, signal: r.signal, signal_pending: r.signal_pending, approach: r.approach,
        key_ideas: r.key_ideas, tags: r.tags, reason: rep.reason, attempt_id: r.attempt_id };
      setAnswers((xs) => [...xs, a]);
      setFeedback(a);
    } catch (e) { toast((e as Error).message); } finally { setSaving(false); }
  };

  const summarise = async () => {
    setFeedback(null);
    setStage("summary");
    if (!round) return;
    setGrading(!!round.llm_enabled);
    try {
      const r = await api("/sprint/grade", "POST", { round_id: round.round_id });
      const by = Object.fromEntries((r.results || []).map((x: Any) => [x.attempt_id, x]));
      setAnswers((xs) => xs.map((a) => (a.attempt_id && by[a.attempt_id] ? { ...a, note: by[a.attempt_id].note, why_verdict: by[a.attempt_id].why_verdict } : a)));
      qc.invalidateQueries();
    } catch (e) { toast((e as Error).message); } finally { setGrading(false); }
  };
  const next = () => {
    if (index + 1 >= reps.length) { void summarise(); return; }
    setFeedback(null);
    setIndex(index + 1);
    setStartedAt(Date.now());
  };
  const close = () => {
    if (round && stage === "play") void api(`/sprint/${round.round_id}/abandon`, "POST").catch((e: Error) => toast(e.message));
    onClose();
  };
  const report = (reason: string) => {
    if (!rep) return;
    api("/sprint/ai/discard", "POST", { key: rep.key, reason }).catch((e: Error) => toast(e.message));
  };

  const patterns = setup.data?.patterns.length ? setup.data.patterns : PATTERNS;
  const subtitle = stage === "setup" ? "Name the pattern from the statement alone"
    : stage === "play" ? `Rep ${index + 1} of ${reps.length}` : stage === "summary" ? "Round complete" : "";
  useHeading("Pattern sprint", subtitle);
  return (
    <div className="sprint-screen" role="region" aria-label="Pattern sprint">
        <div id="sprint-body" className={`sp-body is-${stage}`}>
          <button id="btn-close-sprint" className="button is-ghost sp-leave" type="button" onClick={close}>{stage === "play" ? "Leave sprint" : "Back to Today"}</button>
          {stage === "loading" && <Loader message="Opening the sprint..." />}
          {stage === "setup" && (setup.data && prefs
            ? <SprintSetup data={setup.data} prefs={prefs} onChange={changePrefs} starting={starting} onStart={() => void start({ prefs })} />
            : setup.error ? <p className="missed"><b>Could not load the sprint settings:</b> {(setup.error as Error).message}</p>
              : <Loader message="Loading sprint settings..." />)}
          {stage === "play" && rep && (
            <SprintPlay roundId={round?.round_id ?? ""} rep={rep} index={index} total={reps.length} answers={answers} patterns={patterns}
              statement={rep.content_html ?? statements[rep.key]} seconds={round?.prefs?.seconds || 60} startedAt={startedAt}
              saving={saving} feedback={feedback} onSubmit={(c, w) => void record(c, w)} onSkip={() => void record("", "", true)}
              onNext={next} onEnd={() => void summarise()} onReport={report} onSignal={gotSignal} />)}
          {stage === "summary" && (
            <SprintSummary answers={answers} patterns={patterns} grading={grading} retrying={starting}
              onRetry={() => void start({ only_keys: answers.filter((a) => a.verdict !== "correct").map((a) => a.key) })}
              onNew={() => { setRound(null); setAnswers([]); setStage("setup"); }} onDone={onClose} />)}
        </div>
    </div>
  );
}
