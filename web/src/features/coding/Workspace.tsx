"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CoachSidebar, coachWidth } from "@/features/editor/CoachSidebar";
import { Chat, type ChatMessage } from "@/components/chat/Chat";
import { api } from "@/lib/api";
import { mdHtml as mdToHtml } from "@/lib/lesson-md";
import { useToast } from "@/lib/toast";
import { CONSOLE_PX, STATEMENT_PCT, useLayout } from "@/features/editor/editor-store";
import { CodeViewer, type Focus } from "./CodeViewer";
import { parseRefs, insertRef, refToken, type Ref } from "./refs";
import { AnswerField } from "./AnswerField";
import { answerExplanation, newAnswers, PARTS, QUESTION_TITLES, shortReference, walkthroughTask } from "./walkthrough";
import { Assistant, type ChatMsg } from "./Assistant";
import { ReviewPanel, Idioms, OwnTestResult } from "./Review";
import { InterviewPanel } from "./Interview";
import { TestPanel, type RunResult } from "./TestPanel";
import { CATEGORY_LABELS, type Attempt, type Exercise, type Interview, type OwnTest, type WalkthroughAnswers, type WalkthroughPart } from "./types";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const SAVE_MS = 1500;
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

// Walkthroughs put each question and answer beside the code. Other live exercises keep their test/explanation dock;
// submitted exercises open a full-height review, with code available alongside the feedback.
export function Workspace({ exercise, attempt, onAttempt, onNext, onExit }: {
  exercise: Exercise; attempt: Attempt; onAttempt: (a: Attempt) => void; onNext: (category?: string) => void; onExit: () => void;
}) {
  const toast = useToast();
  const walkthrough = exercise.category === "walkthrough";
  const prompts = useMemo(() => walkthroughTask(exercise.task), [exercise.task]);
  const paths = useMemo(() => Object.keys(exercise.files).sort((a, b) => a.localeCompare(b)), [exercise.files]);
  const [path, setPath] = useState(() => paths.find((p) => /^readme/i.test(p)) ?? paths[0]);
  const [files, setFiles] = useState<Record<string, string>>({ ...exercise.files, ...(attempt.files || {}) });
  const [text, setText] = useState(attempt.explanation || "");
  const [predicted, setPredicted] = useState(attempt.predicted || "");
  const predictedRef = useRef(predicted);
  const [answers, setAnswers] = useState<WalkthroughAnswers>(() => attempt.answers ?? newAnswers(attempt.explanation));
  const answersRef = useRef(answers);
  const [activePart, setActivePart] = useState<WalkthroughPart>("trace");
  const activePartRef = useRef(activePart);
  const [viewAll, setViewAll] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [reviewCodeVisible, setReviewCodeVisible] = useState(false);
  const [treeOpen, setTreeOpen] = useState(!walkthrough);
  const [saveStatus, setSaveStatus] = useState<"saved" | "unsaved" | "saving" | "error">("saved");
  const [focusByPath, setFocusByPath] = useState<Record<string, Focus>>({});
  const focus = focusByPath[path] ?? null;
  const focusSequence = useRef(0);
  const [coachChat, setCoachChat] = useState<NonNullable<Attempt["coach_chat"]>>(attempt.coach_chat || []);
  const [coachPending, setCoachPending] = useState<string | null>(null);
  const coachLock = useRef(false);
  const [hints] = useState<string[]>(attempt.hints || []);
  const [busy, setBusy] = useState(false);
  const [run, setRun] = useState<RunResult | null>(() => (attempt.last_run ? { ...attempt.last_run, passed: attempt.last_run.rows.filter((r) => r.status === "passed").length, total: attempt.last_run.rows.length } : null));
  const [running, setRunning] = useState(false);
  const [diffText, setDiffText] = useState("");
  const [chat, setChat] = useState<ChatMsg[]>(attempt.chat || []);
  const [dock, setDock] = useState<"tests" | "changes" | "mine" | "explain">("explain");
  const [talk, setTalk] = useState<Interview | undefined>(attempt.interview);
  const [rail, setRail] = useState<"coach" | "interview">(attempt.interview?.turns.length ? "interview" : "coach");
  const [mine, setMine] = useState<OwnTest | null>(null);
  const [checking, setChecking] = useState(false);
  const [side, setSide] = useState<"task" | "assistant">("task");
  const filesRef = useRef(files);
  filesRef.current = files;
  const [now, setNow] = useState(() => Date.now() / 1000);
  const box = useRef<HTMLTextAreaElement>(null);
  const answerBoxes = useRef<Record<string, HTMLTextAreaElement | null>>({});
  const explanation = walkthrough ? answerExplanation(answers) : text;
  const explanationRef = useRef(explanation);
  explanationRef.current = explanation;
  const revision = useRef(attempt.revision);
  const dirty = useRef(false);
  const submitted = attempt.status !== "open";
  const counts = useMemo(() => Object.fromEntries(Object.entries(files).map(([p, c]) => [p, c.split("\n").length - (c.endsWith("\n") ? 1 : 0)])), [files]);
  const refs = useMemo(() => parseRefs(explanation, counts), [explanation, counts]);
  const referenced = useMemo(() => new Set(refs.map((r) => r.path)), [refs]);

  // Working takes the whole screen, laid out like the LeetCode editor (same panes, folds and drag handles, kept in the
  // same per-browser layout); the page's own colours apply. Once submitted it falls back to the page with the review.
  const layout = useLayout((st) => st.layout);
  const patch = useLayout((st) => st.patch);
  const pane = useRef<HTMLDivElement>(null);
  useEffect(() => { useLayout.getState().hydrate(); }, []);
  useEffect(() => {
    const el = pane.current; if (!el) return;
    const w = Math.min(STATEMENT_PCT.max, Math.max(STATEMENT_PCT.min, Number(layout.pct) || STATEMENT_PCT.def));
    el.style.setProperty("--statement-w", `${w}%`);
    const ch = Number(layout.consoleH) ? Math.round(Math.max(CONSOLE_PX.min, Number(layout.consoleH))) : null;
    if (ch) el.style.setProperty("--console-h", `${ch}px`); else el.style.removeProperty("--console-h");
  }, [layout, submitted]);
  const drag = (onMove: (e: PointerEvent) => void) => (e: React.PointerEvent) => {
    e.preventDefault(); const t = e.currentTarget as HTMLElement; t.setPointerCapture(e.pointerId);
    const up = () => { t.removeEventListener("pointermove", onMove); t.removeEventListener("pointerup", up); };
    t.addEventListener("pointermove", onMove); t.addEventListener("pointerup", up);
  };

  useEffect(() => { const t = setInterval(() => setNow(Date.now() / 1000), 1000); return () => clearInterval(t); }, []);

  // Saves go one at a time, each on the revision the last one returned, so a blur and a click never race.
  const chain = useRef<Promise<boolean>>(Promise.resolve(true));
  const save = useCallback(() => {
    if (submitted) return chain.current;
    chain.current = chain.current.then(async () => {
      if (!dirty.current) return true;
      dirty.current = false;
      setSaveStatus("saving");
      try {
        revision.current = (await api(`/coding/attempts/${attempt.id}`, "PUT", {
          explanation: explanationRef.current, revision: revision.current, files: editedFiles(),
          ...(walkthrough ? { answers: answersRef.current } : {}), ...(exercise.predict ? { predicted: predictedRef.current } : {}),
        })).revision;
        setSaveStatus(dirty.current ? "unsaved" : "saved");
        return true;
      } catch { dirty.current = true; setSaveStatus("error"); return false; }
    });
    return chain.current;
  }, [attempt.id, submitted, walkthrough]);
  useEffect(() => { if (!dirty.current) return; const t = setTimeout(save, SAVE_MS); return () => clearTimeout(t); }, [text, answers, files, predicted, save]);
  const editedFiles = () => (exercise.editable.length ? Object.fromEntries(exercise.editable.map((p) => [p, filesRef.current[p]])) : undefined);
  const markDirty = () => { dirty.current = true; setSaveStatus("unsaved"); };
  const updateAnswers = (next: WalkthroughAnswers) => {
    if (answerExplanation(next).length > 12000) { toast("Keep the combined answers under 12,000 characters."); return; }
    answersRef.current = next; explanationRef.current = answerExplanation(next); setAnswers(next); markDirty();
  };
  const changeAnswer = (part: WalkthroughPart, value: string) => updateAnswers({
    ...answersRef.current, [part]: { text: value, done: false },
  });
  const changeText = (value: string) => {
    if (value.length > 12000) { toast("Keep your explanation under 12,000 characters."); return; }
    explanationRef.current = value; setText(value); markDirty();
  };
  const changePredicted = (value: string) => { predictedRef.current = value; setPredicted(value); markDirty(); };
  const currentBox = () => walkthrough ? answerBoxes.current[activePartRef.current] : box.current;
  const settleAnswers = async () => {
    const fields = walkthrough ? Object.values(answerBoxes.current) : [box.current];
    for (const el of fields) if (el) await (window as Any).Dictate?.settle?.(el);
  };
  const switchQuestion = async (part: WalkthroughPart) => {
    await settleAnswers(); activePartRef.current = part; setActivePart(part); lastToken.current = "";
    void save();
  };

  const runTests = async () => {
    if (running) return;
    setRunning(true);
    try {
      await save();
      const r = await api(`/coding/attempts/${attempt.id}/run`, "POST", { files: editedFiles() });
      revision.current = r.revision; setRun(r); setDiffText(r.diff || ""); setDock((d) => (d === "changes" ? d : "tests"));
    } catch (e) { toast((e as Error).message); } finally { setRunning(false); }
  };
  const checkMine = async () => {
    if (checking) return;
    setChecking(true);
    try {
      await save();
      const r = await api(`/coding/attempts/${attempt.id}/own-test`, "POST", { files: editedFiles() || {} });
      revision.current = r.revision; setMine(r);
    } catch (e) { toast((e as Error).message); } finally { setChecking(false); }
  };
  const showChanges = async () => {
    try { setDiffText((await api(`/coding/attempts/${attempt.id}/diff`, "POST", { files: editedFiles() })).diff || ""); } catch (e) { toast((e as Error).message); }
  };
  const applyPatch = (patch: Record<string, string>) => { setFiles((f) => ({ ...f, ...patch })); markDirty(); const first = Object.keys(patch)[0]; if (first) open(first); };
  const resetFile = () => { setFiles((f) => ({ ...f, [path]: exercise.files[path] })); markDirty(); };

  const open = useCallback((p: string, start?: number, end?: number) => {
    if (!(p in exercise.files) && !(p in files)) return;
    setPath(p);
    if (submitted) setReviewCodeVisible(true);
    if (start) setFocusByPath((f) => ({ ...f, [p]: { start, end: end ?? start, n: ++focusSequence.current } }));
  }, [exercise.files, files, submitted]);

  const lastToken = useRef("");
  const addRef = (r: Ref, extend = false) => {
    if (submitted) return;
    const el = currentBox();
    const value = walkthrough ? answersRef.current[activePartRef.current].text : explanationRef.current;
    const change = (next: string) => walkthrough ? changeAnswer(activePartRef.current, next) : changeText(next);
    const token = refToken(r);
    // Shift-clicking a range right after clicking its first line widens that reference instead of adding a second.
    if (extend && lastToken.current.startsWith(`[${r.path}:`) && value.split(lastToken.current).length === 2) {
      change(value.replace(lastToken.current, token)); lastToken.current = token; return;
    }
    lastToken.current = token;
    const at = el?.selectionStart ?? value.length, to = el?.selectionEnd ?? value.length;
    const out = insertRef(value, at, to, r);
    change(out.text);
    if (walkthrough) { setViewAll(false); setExpanded(false); }
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(out.cursor, out.cursor); });
  };
  const onPick = (start: number, end: number, extend: boolean) => {
    setFocusByPath((f) => ({ ...f, [path]: { start, end, n: ++focusSequence.current } })); addRef({ path, start, end }, extend);
  };

  const askCoach = async (message = "") => {
    if (coachLock.current || submitted || busy) return;
    coachLock.current = true; setCoachPending(message || "Give me a hint");
    try {
      await save();
      const r = await api(`/coding/attempts/${attempt.id}/coach`, "POST", { message, files: editedFiles() || {}, explanation: explanationRef.current });
      revision.current = r.revision; setCoachChat(r.chat);
      const mark = r.chat.at(-1)?.refs?.[0];
      if (mark) open(mark.path, mark.start, mark.end);
    } catch (e) { toast((e as Error).message); throw e; }
    finally { coachLock.current = false; setCoachPending(null); }
  };
  const submit = async () => {
    await settleAnswers();
    if (walkthrough && !viewAll) { setViewAll(true); return; }
    const value = explanationRef.current;
    const content = walkthrough ? PARTS.map((p) => answersRef.current[p].text).join("\n") + answersRef.current.earlier_draft : value;
    if (content.trim().length < 10) { toast("Write your explanation first."); return; }
    dirty.current = true;
    if (!await save()) { toast("Your answer could not be saved. Retry before submitting."); return; }
    setBusy(true);
    try {
      const r = await api(`/coding/attempts/${attempt.id}/submit`, "POST", { explanation: value, revision: revision.current, elapsed_sec: Math.round(now - attempt.started_at), files: extraFiles(), ...(walkthrough ? { answers: answersRef.current } : {}), ...(exercise.predict ? { predicted: predictedRef.current } : {}) });
      if (r.message) toast(r.message);
      onAttempt(r.attempt);
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  const extraFiles = () => editedFiles() ?? {};
  const readOnly = !exercise.editable.includes(path) || submitted;
  const elapsed = Math.max(0, Math.round((submitted ? attempt.started_at + (attempt.elapsed_sec || 0) : now) - attempt.started_at));

  const leave = async () => { await settleAnswers(); dirty.current = true; if (await save()) onExit(); else toast("Your answer could not be saved. Retry before leaving."); };
  const explainOn = dock === "explain" || !exercise.can_run;
  const consoleHeight = () => pane.current?.querySelector(".editor-console")?.getBoundingClientRect().height ?? 0;
  const setH = (h: number | null) => {
    const work = pane.current?.querySelector(".editor-work")?.getBoundingClientRect();
    if (h != null && work) h = Math.min(work.height - CONSOLE_PX.editor, Math.max(CONSOLE_PX.min, h));
    patch({ consoleH: h });
  };
  const pct = Number(layout.pct) || STATEMENT_PCT.def;

  const taskTabs = exercise.assistant && (
    <div className="pane-tabs" role="tablist">
      <button type="button" role="tab" aria-selected={side === "task"} className="pane-tab" onClick={() => setSide("task")}>Task</button>
      <button type="button" role="tab" aria-selected={side === "assistant"} className="pane-tab" onClick={() => setSide("assistant")}>Assistant{chat.some((m) => m.role === "user") ? ` (${chat.filter((m) => m.role === "user").length})` : ""}</button>
    </div>
  );
  const taskBody = exercise.assistant && side === "assistant" ? (
    <Assistant attemptId={attempt.id} chat={chat} setChat={setChat} files={files} editFiles={applyPatch} getFiles={editedFiles} onRevision={(r) => { revision.current = r; }} disabled={submitted} />
  ) : (
    <>
      <div className="cw-md" dangerouslySetInnerHTML={{ __html: mdToHtml(exercise.task) }} />
      {exercise.own_test && !submitted && <p className="cw-note">Once you have found the bug, write a test that would have caught it in <code>{exercise.own_test}</code>, and check it in the Your test tab.</p>}
      {!!exercise.idioms?.length && <details className="cw-idioms"><summary>Kotlin you'll meet here, with the Java you'd write</summary><Idioms items={exercise.idioms} /></details>}
      {hints.map((h, i) => <p key={i} className="cw-hint"><b>Hint {i + 1}.</b> {h}</p>)}
      {!submitted && hints.length > 0 && <p className="cw-note">Hints are counted in how this one is marked.</p>}
    </>
  );
  const tree = (
    <nav className="cw-tree" aria-label="Files">
      {paths.map((p, i) => {
        const dir = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
        const prev = i ? paths[i - 1] : "", prevDir = prev.includes("/") ? prev.slice(0, prev.lastIndexOf("/")) : "";
        return (
          <div key={p} className="cw-tree-row">
            {dir && dir !== prevDir && <div className="cw-folder">{dir}/</div>}
            <button type="button" className={`cw-file ${p === path ? "is-open" : ""}`} style={{ paddingLeft: dir ? 22 : 12 }} onClick={() => open(p)} title={p}>
              <span className="cw-file-name">{p.split("/").pop()}</span>
              {referenced.has(p) && <span className="cw-dot" aria-label="referenced" />}
              {exercise.editable.includes(p) && files[p] !== exercise.files[p] && <span className="cw-edited" aria-label="edited">edited</span>}
            </button>
          </div>
        );
      })}
    </nav>
  );
  const viewer = (
    <div className="cw-viewer">
      <div className="cw-viewer-bar">
        <button className="button is-small is-ghost" type="button" aria-expanded={treeOpen} onClick={() => setTreeOpen(!treeOpen)}>Files</button>
        <span className="cw-path">{path}</span>
        <span className="cw-bar-hint">{readOnly ? "Click a line number to reference it. Shift-click for a range." : "Edit here. Click a line number to reference it."}</span>
        {!readOnly && files[path] !== exercise.files[path] && <button className="button is-small" type="button" onClick={resetFile}>Reset file</button>}
      </div>
      <CodeViewer path={path} code={files[path] ?? ""} language={exercise.language} readOnly={readOnly} focus={focus} references={refs.filter((r) => r.path === path)}
        onChange={(c) => { setFiles((f) => ({ ...f, [path]: c })); markDirty(); }} onPick={onPick} onReference={submitted ? undefined : (r) => addRef({ path, ...r })} />
    </div>
  );
  const title = (
    <div className="cw-title">
      <span className="cw-kicker">{CATEGORY_LABELS[exercise.category] ?? exercise.category} · {exercise.language} · level {exercise.difficulty}</span>
      <h2>{exercise.title}</h2>
    </div>
  );
  const clockEl = <span className={`cw-clock ${exercise.minutes && elapsed > exercise.minutes * 60 ? "is-over" : ""}`} aria-label="Time on this exercise">{clock(elapsed)}{exercise.minutes ? ` / ${exercise.minutes}:00` : ""}</span>;

  const tab = (id: "tests" | "changes" | "mine" | "explain", label: string, on = () => setDock(id)) => (
    <button type="button" role="tab" aria-selected={(id === "explain" ? explainOn : dock === id)} className="pane-tab" onClick={on}>{label}</button>
  );
  const codePane = <div className={`cwf-code${treeOpen ? "" : " files-hidden"}`}>{treeOpen && tree}{viewer}</div>;
  const savedLabel = <div className="cw-save-state">
    <span role="status">{saveStatus === "saving" ? "Saving…" : saveStatus === "error" ? "Couldn’t save" : saveStatus === "unsaved" ? "Unsaved changes" : "Saved"}</span>
    {saveStatus === "error" && <button type="button" className="console-tool" onClick={() => { void save(); }}>Retry save</button>}
  </div>;
  const referenceList = (value: string) => {
    const marks = parseRefs(value, counts).filter((r, i, all) => all.findIndex((x) => x.path === r.path && x.start === r.start && x.end === r.end) === i);
    return <details className="cw-answer-refs"><summary>References ({marks.length})</summary>
      <div className="cw-chips">{marks.length ? marks.map((r) => <button key={refToken(r)} type="button" className="cw-chip" title={refToken(r)}
        onClick={() => { setExpanded(false); open(r.path, r.start, r.end); }}>{shortReference(r.path, r.start, r.end)}</button>) : <span className="cw-note">Optional: click a line number in the code to add a reference.</span>}</div>
    </details>;
  };
  const doneCount = PARTS.filter((p) => answers[p].done).length;
  const emptyCount = PARTS.filter((p) => !answers[p].text.trim()).length;
  const questionIndex = PARTS.indexOf(activePart);
  const answerPane = <section className="cw-answer-pane" aria-label="Walkthrough answers">
    <div className="pane-head">
      <span className="pane-title">{viewAll ? "Review answers" : "Your answers"} <span className="cw-note">{doneCount}/4 done</span></span>
      <div className="console-tools">
        <button className="console-tool" type="button" onClick={async () => { await settleAnswers(); setViewAll(!viewAll); }}>{viewAll ? "One question" : "View all"}</button>
        <button className="console-tool" type="button" onClick={() => setExpanded(!expanded)}>{expanded ? "Show code" : "Expand answer"}</button>
      </div>
    </div>
    <div className="cw-answer-body">
      <details className="cw-scenario" open><summary>Scenario</summary><div className="cw-md" dangerouslySetInnerHTML={{ __html: mdToHtml(prompts.scenario) }} /></details>
      {!!exercise.idioms?.length && <details className="cw-idioms"><summary>Kotlin you'll meet here, with the Java you'd write</summary><Idioms items={exercise.idioms} /></details>}
      {hints.map((h, i) => <p key={i} className="cw-hint"><b>Hint {i + 1}.</b> {h}</p>)}
      <nav className="cw-question-nav" aria-label="Questions">
        {PARTS.map((part, i) => <button key={part} type="button" aria-current={part === activePart && !viewAll ? "step" : undefined} onClick={() => { void switchQuestion(part); setViewAll(false); }}>
          <span>{i + 1}. {QUESTION_TITLES[i]}</span><small>{answers[part].done ? "Done" : answers[part].text.trim() ? "Draft" : "Empty"}</small>
        </button>)}
      </nav>
      {viewAll && <p className="cw-note" role="status">{emptyCount ? `${emptyCount} question${emptyCount > 1 ? "s have" : " has"} no answer. You can still submit a partial response.` : "All four questions have an answer. Review them before submitting."}</p>}
      {PARTS.map((part, i) => <section className="cw-question" key={part} hidden={!viewAll && activePart !== part} aria-labelledby={`cw-question-${part}`}>
        <h3 id={`cw-question-${part}`}>Question {i + 1} · {QUESTION_TITLES[i]}</h3>
        <div className="cw-md cw-question-prompt" dangerouslySetInnerHTML={{ __html: mdToHtml(prompts.questions[i]) }} />
        <AnswerField id={`cw-answer-${part}`} label={`Answer ${i + 1}: ${QUESTION_TITLES[i]}`} value={answers[part].text} counts={counts}
          inputRef={(el) => { answerBoxes.current[part] = el; }} visible={viewAll || activePart === part}
          onFocus={() => { if (activePartRef.current !== part) lastToken.current = ""; activePartRef.current = part; setActivePart(part); }}
          onChange={(value) => changeAnswer(part, value)} onBlur={() => { void save(); }}
          maxLength={Math.max(0, 12001 - answerExplanation({ ...answers, [part]: { ...answers[part], text: " " } }).length)}
          placeholder="Type or dictate your answer. Click line numbers in the code to add references." />
        <div className="cw-answer-actions">
          <label><input type="checkbox" checked={answers[part].done} onChange={(e) => updateAnswers({ ...answersRef.current, [part]: { ...answersRef.current[part], done: e.target.checked } })} /> Mark question {i + 1} done</label>
          {referenceList(answers[part].text)}
        </div>
      </section>)}
      {answers.earlier_draft && <details className="cw-earlier-draft"><summary>Earlier draft · kept from your previous session</summary>
        <p className="cw-note">Your original answer is preserved here and included when marking. Move passages into the questions as you revise.</p>
        <AnswerField id="cw-earlier-draft" label="Earlier draft" value={answers.earlier_draft} counts={counts}
          inputRef={(el) => { answerBoxes.current.earlier_draft = el; }} onChange={(value) => updateAnswers({ ...answersRef.current, earlier_draft: value })}
          onBlur={() => { void save(); }} placeholder="Your earlier draft" />
      </details>}
    </div>
    <footer className="cw-answer-footer">
      {savedLabel}
      {!viewAll && <div className="cw-question-paging">
        <button type="button" className="button is-small" disabled={questionIndex === 0} onClick={() => { void switchQuestion(PARTS[questionIndex - 1]); }}>Previous</button>
        <span className="cw-note">{questionIndex + 1} of 4</span>
        <button type="button" className="button is-small" onClick={() => { if (questionIndex === 3) setViewAll(true); else void switchQuestion(PARTS[questionIndex + 1]); }}>{questionIndex === 3 ? "Review answers" : "Next"}</button>
      </div>}
    </footer>
  </section>;
  return (
    <div className={`cwf active-run has-editor${layout.coach ? " coach-hidden" : ""}`} style={{ "--coach-w": coachWidth(layout.coachW) } as React.CSSProperties}>
      <header className="cwf-head">
        <button className="button is-ghost is-small" type="button" onClick={leave} title="Back to Coding practice. Your work is saved.">‹ Back</button>
        {title}
        {clockEl}
        {!submitted && <div className="cwf-actions">
          <button className="button is-ghost" type="button" onClick={async () => { await settleAnswers(); dirty.current = true; if (await save()) onNext(); else toast("Your answer could not be saved. Retry before skipping."); }} title="End this exercise and start another">Skip</button>
          {exercise.can_run && <button className="button" type="button" disabled={running} onClick={runTests}>{running ? "Running…" : "Run tests"}</button>}
          <button className="button is-primary" type="button" disabled={busy || coachPending !== null} onClick={submit}>{busy ? "Marking…" : walkthrough ? (viewAll ? "Submit answers" : "Review answers") : "Submit"}</button>
        </div>}
      </header>
      {submitted ? <div ref={pane} className={`editor-pane cwf-pane cw-result-layout${reviewCodeVisible ? "" : " review-expanded"}`}>
        <section className="cw-walkthrough-code" aria-label="Source code">{codePane}</section>
        <div className="editor-split" role="separator" aria-orientation="vertical" aria-label="Resize review" tabIndex={0} title="Drag to resize · double-click to reset"
          onPointerDown={(e) => { const bounds = pane.current!.getBoundingClientRect(); drag((ev) => patch({ pct: Math.min(70, Math.max(20, (ev.clientX - bounds.left) / bounds.width * 100)) }))(e); }}
          onKeyDown={(e) => { if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); patch({ pct: Math.min(70, Math.max(20, pct + (e.key === "ArrowLeft" ? -2 : 2))) }); } }}
          onDoubleClick={() => patch({ pct: STATEMENT_PCT.def })} />
        <section className="cw-result-pane" aria-label={attempt.status === "abandoned" ? "Saved work" : "Grading feedback"}>
          <div className="pane-head"><span className="pane-title">{attempt.status === "abandoned" ? "Saved work" : "Your feedback"}</span>
            <button className="button is-small is-ghost" type="button" onClick={() => setReviewCodeVisible(!reviewCodeVisible)}>{reviewCodeVisible ? "Expand feedback" : "Show code"}</button>
          </div>
          <div className="cw-result-body">
            {attempt.status === "abandoned" ? <div className="cw-review"><p className="cw-note">Session ended. Your saved code and explanation are available here.</p><pre className="cw-saved-work">{attempt.explanation}</pre></div>
              : <ReviewPanel attempt={attempt} onAttempt={onAttempt} onOpen={open} onNext={onNext} category={exercise.category} />}
          </div>
        </section>
      </div> : walkthrough ? <div ref={pane} className={`editor-pane cwf-pane cw-walkthrough-pane${expanded ? " answer-expanded" : ""}`}>
        <section className="cw-walkthrough-code" aria-label="Source code">{codePane}</section>
        <div className="editor-split" role="separator" aria-orientation="vertical" aria-label="Resize answers" tabIndex={0} title="Drag to resize · double-click to reset"
          onPointerDown={(e) => { const bounds = pane.current!.getBoundingClientRect(); drag((ev) => patch({ pct: Math.min(70, Math.max(20, (bounds.right - ev.clientX) / bounds.width * 100)) }))(e); }}
          onKeyDown={(e) => { if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); patch({ pct: Math.min(70, Math.max(20, pct + (e.key === "ArrowLeft" ? 2 : -2))) }); } }}
          onDoubleClick={() => patch({ pct: STATEMENT_PCT.def })} />
        {answerPane}
      </div> : <div ref={pane} className={`editor-pane cwf-pane${layout.hidden ? " statement-hidden" : ""}${layout.console ? " console-folded" : ""}`}>
        <div className="editor-statement">
          <div className="pane-head">
            {taskTabs || <div className="pane-tabs"><span className="pane-title">Task</span></div>}
            <button className="panel-toggle" type="button" aria-label="Hide the task" title="Hide the task" onClick={() => patch({ hidden: true })}>&#x2039;</button>
          </div>
          <div className="editor-statement-body cwf-task">{taskBody}</div>
        </div>
        <button className="panel-rail" type="button" title="Show the task" onClick={() => patch({ hidden: false })}><span>&#x203A;</span><span className="panel-rail-label">Task</span></button>
        <div className="editor-split" role="separator" aria-orientation="vertical" aria-label="Resize the task" tabIndex={0} title="Drag to resize · double-click to reset"
          onPointerDown={(e) => { const box = pane.current!.getBoundingClientRect(); drag((ev) => patch({ pct: Math.round((((ev.clientX - box.left) / box.width) * 100) * 10) / 10 }))(e); }}
          onKeyDown={(e) => { if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return; e.preventDefault(); patch({ pct: pct + (e.key === "ArrowLeft" ? -2 : 2) }); }}
          onDoubleClick={() => patch({ pct: STATEMENT_PCT.def })} />
        <div className="editor-work">
          {codePane}
          <div className="console-split" role="separator" aria-orientation="horizontal" aria-label="Resize the console" tabIndex={0} title="Drag to resize · double-click to reset"
            onPointerDown={(e) => { const bottom = pane.current!.querySelector(".editor-work")!.getBoundingClientRect().bottom; drag((ev) => setH(bottom - ev.clientY))(e); }}
            onKeyDown={(e) => { if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return; e.preventDefault(); setH(consoleHeight() + (e.key === "ArrowUp" ? 20 : -20)); }}
            onDoubleClick={() => setH(null)} />
          <div className="editor-console">
            <div className="console-head">
              <div className="pane-tabs" role="tablist">
                  {exercise.can_run && tab("tests", `Tests${run ? ` ${run.passed}/${run.total}` : ""}`)}
                  {exercise.can_run && tab("changes", "Your changes", () => { setDock("changes"); showChanges(); })}
                  {exercise.own_test && tab("mine", "Your test")}
                  {tab("explain", "Your explanation")}
              </div>
              <div className="console-tools">
                {!submitted && dock === "mine" && <button className="button is-small" type="button" disabled={checking} onClick={checkMine}>{checking ? "Checking…" : "Check my test"}</button>}
                {!submitted && exercise.can_run && !explainOn && dock !== "mine" && <span>{run ? (run.timed_out ? "Timed out." : `${run.passed} of ${run.total} visible tests pass`) : "More checks run when you submit"}</span>}
                <button className="panel-toggle" type="button" aria-label="Collapse the console" title="Collapse the console" onClick={() => patch({ console: !layout.console })}>&#x2304;</button>
              </div>
            </div>
            {!submitted && !explainOn && dock !== "mine" && <div className="console-panel"><TestPanel tab={dock === "changes" ? "changes" : "tests"} run={run} diff={diffText} /></div>}
            {!submitted && dock === "mine" && <div className="console-panel">
              {mine ? <OwnTestResult result={mine} /> : <p className="cw-note">Write a test in <button type="button" className="cw-chip" onClick={() => open(exercise.own_test!)}>{exercise.own_test}</button> that fails on the code you were given and passes once it is fixed. Check my test runs it on the original code and on yours. When you submit, it is also run against the reference fix.</p>}
            </div>}
            {!submitted && <div className={`console-panel cwf-explain${explainOn ? "" : " hidden"}`}>
              <AnswerField id="cw-text" inputRef={box} label="Your explanation" value={text} counts={counts}
                onChange={changeText} onBlur={() => { void save(); }} visible={explainOn && !layout.console}
                placeholder={exercise.can_run ? "Say what the bug was, why it happened, and how your change fixes it. Type it, or use the mic. Click line numbers to add references." : "Say what happens, where it goes wrong, and why. Type it, or use the mic. Click line numbers to add references."} />
              {referenceList(text)}
              {exercise.predict && <label className="cw-predict">
                <span>Exactly what <code>{exercise.predict.entry}</code> prints, line by line. It is checked against the real output, not read by the examiner.</span>
                <textarea value={predicted} onChange={(e) => changePredicted(e.target.value)} onBlur={() => { void save(); }} rows={4}
                  maxLength={1200} spellCheck={false} aria-label={`What ${exercise.predict.entry} prints`} />
              </label>}
              {savedLabel}
            </div>}
          </div>
        </div>
      </div>}
      <CoachSidebar>
        <div className="pane-tabs cw-rail-tabs" role="tablist" onClick={(e) => e.stopPropagation()}>
          <button type="button" role="tab" aria-selected={rail === "coach"} className="pane-tab" onClick={() => setRail("coach")}>Coach</button>
          <button type="button" role="tab" aria-selected={rail === "interview"} className="pane-tab" onClick={() => setRail("interview")}>Interview{talk?.turns.length ? ` (${talk.turns.filter((t) => t.role === "you").length})` : ""}</button>
        </div>
        {rail === "interview" ? <InterviewPanel attempt={attempt} talk={talk} onTalk={(t, r) => { setTalk(t); revision.current = r; }} onAttempt={onAttempt}
          beforeTurn={async () => { await settleAnswers(); if (!await save()) throw new Error("Your answer could not be saved. Retry first."); }} files={() => editedFiles() || {}} elapsed={() => Math.round(Date.now() / 1000 - attempt.started_at)}
          onOpen={(r) => open(r.path, r.start, r.end)} disabled={busy} /> : <>
        <div className="active-notes" onClick={(e) => e.stopPropagation()}>
          {!coachChat.length && <p className="coach-empty">Think out loud below, or ask for a hint. The coach points at relevant code without giving the answer.</p>}
          <p className="cw-note">Coach help is counted when this exercise is marked.</p>
        </div>
        <div className="run-chat-host" onClick={(e) => e.stopPropagation()}>
          <Chat className="run-chat" messages={[
            ...coachChat.map((m): ChatMessage => ({ ...m, after: m.refs?.length ? <div className="cw-chips">{m.refs.map((r, i) => <button key={i} type="button" className="cw-chip" onClick={() => open(r.path, r.start, r.end)}>{refToken(r).slice(1, -1)}</button>)}<button type="button" className="note-action" onClick={() => setFocusByPath({})}>Clear marks</button></div> : undefined })),
            ...(coachPending === null ? [] : [{ id: "pending", role: "user" as const, text: coachPending }]),
          ]} running={coachPending !== null} disabled={submitted || busy} composer={!submitted} inputId="practical-coach-input"
            placeholder="Ask the coach" label="Talk to the coach" typingLabel="The coach is typing" onSend={askCoach} />
        </div>
        {!submitted && <div className="coach-actions" onClick={(e) => e.stopPropagation()}>
          <button className="button is-small" type="button" disabled={coachPending !== null || busy} onClick={() => { void askCoach().catch(() => {}); }}>{coachChat.length ? "Another hint" : "Give me a hint"}</button>
        </div>}
        </>}
      </CoachSidebar>
    </div>
  );
}
