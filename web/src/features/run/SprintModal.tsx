"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { useToast } from "@/lib/toast";
import { Loader } from "@/components/ui/Loader";
import type { Answer, Prefs, Rep, Setup, Verdict } from "./sprint/model";
import { SprintPlay } from "./sprint/Play";
import { SprintSetup } from "./sprint/Setup";
import { SprintSummary } from "./sprint/Summary";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type Round = { round_id: string; started_at: number; reps: Rep[]; prefs: Prefs; llm_enabled: boolean };
type Stage = "loading" | "setup" | "play" | "summary";

// Pattern sprint: a pre-round screen (difficulty, length, categories, AI questions), then reps answered by key with the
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
      return d && (d.catalog.syncing || Object.values(d.ai.categories).some((c) => c.generating)) ? 5000 : false;
    },
  });
  useEffect(() => { if (setup.data && !prefs) setPrefs(setup.data.prefs); }, [setup.data, prefs]);

  // Every change to the settings is saved and, with AI questions on, starts batches for the chosen categories.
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
        category: rep?.category || a.sprint_category || "", accepted: rep?.accepted || [], predicted: a.predicted_category,
        why: a.approach, verdict: (a.sprint_verdict || "wrong") as Verdict, time: a.time_taken_sec, attempt_id: a.id, url: rep?.url };
    });
    setAnswers(done);
    setFeedback(null);
    setIndex(data.current_index || 0);
    setStartedAt(Date.now());
    if (!reps.length) { toast("No problems match these settings. Try more categories or difficulties."); setStage("setup"); return; }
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

  // The ending timed session (another tab, the shell's End button) closes this modal.
  useEffect(() => {
    const check = (event: Event) => {
      const data = (event as CustomEvent).detail;
      if (round && !saving && stage === "play" &&
          data.server_now >= round.started_at && !data.activities.some((a: { key: string }) => a.key === `sprint:${round.round_id}`)) onClose();
    };
    window.addEventListener("timed-sessions-status", check);
    return () => window.removeEventListener("timed-sessions-status", check);
  }, [round, saving, stage, onClose]);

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
  // An AI question on screen opens its batch, which starts the next one.
  useEffect(() => {
    if (stage !== "play" || !rep || rep.source !== "ai" || !round || seen.current.has(rep.key)) return;
    seen.current.add(rep.key);
    void api("/sprint/seen", "POST", { round_id: round.round_id, index }).catch(() => undefined);
  }, [stage, rep, round, index]);

  const elapsed = () => Math.max(0, Math.round((Date.now() - startedAt) / 1000));
  const record = async (category: string, why: string, skipped = false) => {
    if (!round || !rep || saving) return;
    setSaving(true);
    try {
      const r = await api("/sprint/submit", "POST", { round_id: round.round_id, slug: rep.key, predicted_category: category, why: why.trim(), time_taken_sec: elapsed(), skipped });
      const a: Answer = { key: rep.key, title: rep.title, source: rep.source, category: r.actual_category, accepted: r.accepted || [r.actual_category],
        predicted: category, why: why.trim(), verdict: r.verdict, time: elapsed(), url: r.url || rep.url, signal: r.signal, approach: r.approach,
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

  const categories = setup.data?.categories.map((c) => c.name) || [];
  const pickList = categories.length ? categories : CATEGORY_FALLBACK;
  const subtitle = stage === "setup" ? "Name the pattern from the statement alone"
    : stage === "play" ? `Rep ${index + 1} of ${reps.length}` : stage === "summary" ? "Round complete" : "";
  return (
    <div className="overlay">
      <div className="overlay-card sprint-wide" role="dialog" aria-modal="true" aria-labelledby="sprint-heading">
        <div className="modal-titlebar"><div><h2 className="modal-title" id="sprint-heading">Pattern sprint</h2><p id="sprint-progress" className="small">{subtitle}</p></div>
          <button id="btn-close-sprint" className="button is-ghost icon-button" type="button" aria-label="Close" title="Close" onClick={close}>&times;</button></div>
        <div id="sprint-body">
          {stage === "loading" && <Loader message="Opening the sprint..." />}
          {stage === "setup" && (setup.data && prefs
            ? <SprintSetup data={setup.data} prefs={prefs} onChange={changePrefs} starting={starting} onStart={() => void start({ prefs })} />
            : setup.error ? <p className="missed"><b>Could not load the sprint settings:</b> {(setup.error as Error).message}</p>
              : <Loader message="Loading sprint settings..." />)}
          {stage === "play" && rep && (
            <SprintPlay rep={rep} index={index} total={reps.length} answers={answers} categories={pickList}
              statement={rep.content_html ?? statements[rep.key]} seconds={round?.prefs?.seconds || 60} startedAt={startedAt}
              saving={saving} feedback={feedback} onSubmit={(c, w) => void record(c, w)} onSkip={() => void record("", "", true)}
              onNext={next} onEnd={() => void summarise()} onReport={report} />)}
          {stage === "summary" && (
            <SprintSummary answers={answers} grading={grading} retrying={starting}
              onRetry={() => void start({ only_keys: answers.filter((a) => a.verdict !== "correct").map((a) => a.key) })}
              onNew={() => { setRound(null); setAnswers([]); setStage("setup"); }} onDone={onClose} />)}
        </div>
      </div>
    </div>
  );
}

// Used when a round resumes before the settings have loaded: the server's category order.
const CATEGORY_FALLBACK = ["Arrays & Hashing", "Two Pointers", "Sliding Window", "Stack", "Binary Search", "Linked List", "Trees",
  "Tries", "Heap / Priority Queue", "Backtracking", "Graphs", "Advanced Graphs", "1-D DP", "2-D DP", "Greedy", "Intervals",
  "Math & Geometry", "Bit Manipulation"];
