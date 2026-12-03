"use client";
import { InfoTip } from "@/components/ui/InfoTip";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { useHeading } from "@/lib/heading";
import { createListener, listenSupported, toBase64, type Listener } from "@/lib/listen";
import { useToast } from "@/lib/toast";
import { pauseVoice, resumeVoice } from "@/lib/voice";
import { Board, inkAction, type BoardApi, type Tool } from "./Board";
import type { Stroke } from "./ink";
import { shouldCheckIn } from "./turns";

// System Design › Live interview. You design on the board and talk; an interviewer follows the conversation, asking,
// pushing back and changing the scenario. The mic stays on and your words land as you pause; the interviewer gets a
// chance to speak after a pause (Auto) or when you hand over (Ctrl+Enter). No mark scheme, no score: Finish writes an
// informal debrief. server/sd_live.py has the logic and the token budget. The cases include every worked design from the
// simulators (a card there opens this page with ?case=); its worked answer is linked only once you have finished.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
interface Turn { role: "you" | "interviewer"; text: string; kind?: string; at: number; board?: string }
interface Interview {
  id: string; title: string; status: "open" | "done"; minutes: number; started_at: number; ended_at?: number; case_id?: string | null;
  turns: Turn[]; board?: { notes?: string }; graph?: Any; ink?: { hash?: string; desc?: string }; notes?: string;
  debrief?: { summary: string; went_well: string[]; work_on: string[]; topics: string[]; next_time: string };
}
interface Available { interviewer: boolean; voice: boolean; ink: boolean }

const BASE = "/system-design/live";
const pref = (k: string, d: boolean) => { try { const v = localStorage.getItem("sd-live:" + k); return v === null ? d : v === "1"; } catch { return d; } };
const setPref = (k: string, v: boolean) => { try { localStorage.setItem("sd-live:" + k, v ? "1" : "0"); } catch { /* per browser only */ } };
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const workedHref = (id: string) => `/system-design/simulators/design~${encodeURIComponent(id)}`;
const KIND: Record<string, string> = { question: "Question", pushback: "Pushback", scenario: "Scenario", redirect: "Moving on", wrap: "Wrapping up" };

// The opening five minutes, from what your graded answers kept leaving out: numbers stated as assumptions, a target
// with a window, scope, and how each rule is actually enforced.
const OPENING = [
  ["Scope", "the core features, and what's out of scope (non-goals)."],
  ["Numbers", "users, requests per second at peak, data size and growth, each said as an assumption. What changes at 10×?"],
  ["Targets", "an SLO with a number and a measurement window (99.9% of requests under 200 ms over 30 days), measured where users feel it."],
  ["Invariants", "the rules that must never break (one seat, one holder) and the mechanism that enforces each: a constraint, a conditional write, an idempotency key. More capacity doesn't."],
  ["Storage", "raw size × replication factor, plus room for indexes and overhead."],
  ["Start simple", "would one well-sized database with a replica and backups meet the targets? Add each piece only when a number demands it."],
];

function OpeningChecklist() {
  return (
    <InfoTip label="Opening checklist">
      <span className="info-tip-head">Before you draw anything</span>
      <ol>{OPENING.map(([k, v]) => <li key={k}><b>{k}:</b> {v}</li>)}</ol>
    </InfoTip>
  );
}

export function LivePage({ id, caseId }: { id?: string; caseId?: string }) {
  useHeading("Live interview", "System Design");
  return id ? <Session id={id} /> : <Lobby want={caseId} />;
}

// ---- choosing what to design -----------------------------------------------------------------------------------------

function Lobby({ want }: { want?: string }) {
  const router = useRouter();
  const toast = useToast();
  const [data, setData] = useState<{ cases: Any[]; interviews: Any[]; available: Available; minutes: number[] } | null>(null);
  const [caseId, setCaseId] = useState<string>(want || "");
  const [prompt, setPrompt] = useState("");
  const [minutes, setMinutes] = useState(45);
  const [starting, setStarting] = useState(false);
  useEffect(() => { api(BASE).then(setData).catch((e) => toast(e.message)); }, [toast]);
  const [browse, setBrowse] = useState(!want);              // from a simulator card: just that problem, the list one click away

  const start = async () => {
    setStarting(true);
    try {
      const r = await api<{ interview: Interview; error: string | null }>(BASE, "POST", { case_id: caseId || null, prompt, minutes });
      if (r.error) toast(r.error);
      router.push(`/system-design/live/${r.interview.id}`);
    } catch (e) { toast((e as Error).message); setStarting(false); }
  };
  if (!data) return <div className="tr-loading">Loading interviews…</div>;
  const ready = caseId || prompt.trim().length >= 8;
  const chosen = data.cases.find((c) => c.id === caseId);
  const going = chosen && data.interviews.find((i) => i.case_id === chosen.id && i.status === "open");
  const groups = [...new Set<string>(data.cases.map((c) => c.group))];
  return (
    <div className="sl-lobby">
      <div className="sd-page-intro">
        <span className="sd-eyebrow">LIVE INTERVIEW</span>
        <h2 id="sd-heading" tabIndex={-1}>A system design interview, out loud</h2>
        <p>Design on the board and talk it through. The interviewer follows where the conversation goes: it asks, pushes
          back and changes the scenario, and stays quiet while you think. There is no mark scheme. At the end you get an
          informal debrief.</p>
      </div>
      {!data.available.interviewer ? (
        <p className="sl-empty">The interviewer needs a model, and none is configured. The board still works in the simulators.
          {chosen?.worked && <> You can still <Link href={workedHref(chosen.worked)}>read the worked design for {chosen.title}</Link>.</>}</p>
      ) : (
        <section className="sl-setup">
          {!browse && chosen ? (
            <div className="sl-chosen">
              <span className="sd-eyebrow">{chosen.group}{chosen.difficulty ? ` · ${chosen.difficulty}` : ""}</span>
              <h3>{chosen.title}</h3>
              <p>{chosen.summary}</p>
              <button type="button" className="sim-link" onClick={() => setBrowse(true)}>Pick a different problem</button>
            </div>
          ) : <>
          <h3>What would you like to design?</h3>
          {groups.map((g) => (
            <div key={g} className="sl-group">
              <h4>{g}</h4>
              <div className="sl-cases" role="radiogroup" aria-label={g}>
                {data.cases.filter((c) => c.group === g).map((c) => (
                  <button key={c.id} type="button" role="radio" aria-checked={caseId === c.id} className={`sl-case${caseId === c.id ? " is-on" : ""}`}
                    onClick={() => { setCaseId(caseId === c.id ? "" : c.id); setPrompt(""); }}>
                    <strong>{c.title}</strong><small>{c.summary}</small>
                  </button>
                ))}
              </div>
            </div>
          ))}
          <label className="sl-own"><span>Or your own problem</span>
            <input className="input" value={prompt} maxLength={600} placeholder="e.g. Design a distributed job scheduler"
              onChange={(e) => { setPrompt(e.target.value); if (e.target.value) setCaseId(""); }} /></label>
          </>}
          <div className="sl-go">
            <label><span>Length</span>
              <select className="input" value={minutes} onChange={(e) => setMinutes(+e.target.value)}>
                {data.minutes.map((m) => <option key={m} value={m}>{m} minutes</option>)}
              </select></label>
            <button type="button" className="button is-primary" disabled={!ready || starting} onClick={start}>{starting ? "Starting…" : "Start the interview"}</button>
            {going && <Link className="button" href={`${BASE}/${going.id}`}>Carry on the one in progress</Link>}
          </div>
          {chosen?.worked && <p className="sl-fine">You design {chosen.title} yourself first; the worked design is linked from the debrief.
            If you only want to read it, <Link href={workedHref(chosen.worked)}>open the worked design</Link>.</p>}
          {!data.available.voice && <p className="sl-fine">Voice and handwriting need OpenRouter, which isn&apos;t configured: you can type your answers instead.</p>}
        </section>
      )}
      <section className="sl-past">
        <h3>Your interviews</h3>
        {data.interviews.length ? (
          <ul>{data.interviews.map((i) => (
            <li key={i.id}><Link href={`/system-design/live/${i.id}`}>
              <strong>{i.title}</strong>
              <small>{new Date(i.started_at * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" })} · {i.status === "open" ? "in progress" : `${i.turns} turns`}</small>
              {i.summary && <span>{i.summary}</span>}
            </Link></li>
          ))}</ul>
        ) : <p className="sl-empty">No interviews yet. Pick a problem above to start one.</p>}
      </section>
    </div>
  );
}

// ---- one interview -------------------------------------------------------------------------------------------------

function Session({ id }: { id: string }) {
  const toast = useToast();
  const [rec, setRec] = useState<Interview | null>(null);
  const [strokes, setStrokes] = useState<Stroke[] | null>(null);
  const [available, setAvailable] = useState<Available | null>(null);
  const [worked, setWorked] = useState<string | null>(null);
  const load = useCallback(() => api(`${BASE}/${id}`).then((r) => { setRec(r.interview); setStrokes(r.strokes); setAvailable(r.available); setWorked(r.worked || null); })
    .catch((e) => toast(e.message)), [id, toast]);
  useEffect(() => { void load(); }, [load]);
  if (!rec || !strokes || !available) return <div className="tr-loading">Loading the interview…</div>;
  return rec.status === "open"
    ? <Live rec={rec} setRec={(r) => (r.status === "open" ? setRec(r) : void load())} strokes={strokes} available={available} />
    : <Review rec={rec} strokes={strokes} worked={worked} />;
}

function Live({ rec, setRec, strokes, available }: { rec: Interview; setRec: (r: Interview) => void; strokes: Stroke[]; available: Available }) {
  const toast = useToast();
  const board = useRef<BoardApi | null>(null);
  const [notes, setNotes] = useState(rec.board?.notes || "");
  const [penAll, setPenAll] = useState(false);
  const [tool, setTool] = useState<Tool>("pen");
  const [auto, setAuto] = useState(() => pref("auto", true));
  const [tts, setTts] = useState(() => pref("tts", false));
  const [mic, setMic] = useState<"off" | "starting" | "on" | "error">("off");
  const [speaking, setSpeaking] = useState(false);
  const [thinking, setThinking] = useState<"" | "auto" | "asked">("");
  const [typed, setTyped] = useState("");
  const [said, setSaid] = useState("");                     // what you typed, shown until the interview comes back with it
  const [now, setNow] = useState(() => Date.now());
  const [finishing, setFinishing] = useState(false);
  const R = useRef({ rec, notes, auto, tts, speaking: false, uploads: 0, turn: false, lastSpeech: 0, lastWords: 0, lastBoard: 0, lastCheck: Date.now(),
    boardDirty: false, inkDirty: false, saveTimer: 0 as Any, listener: null as Listener | null });
  Object.assign(R.current, { rec, notes, auto, tts });
  const log = useRef<HTMLOListElement>(null);

  const say = (text: string) => {
    if (!R.current.tts || !("speechSynthesis" in window)) return;
    const u = new SpeechSynthesisUtterance(text), vs = speechSynthesis.getVoices();
    const v = vs.find((x) => /en-GB/i.test(x.lang) && /natural|premium|enhanced/i.test(x.name)) || vs.find((x) => /en-GB/i.test(x.lang));
    if (v) u.voice = v;
    u.lang = v?.lang || "en-GB";
    speechSynthesis.cancel(); speechSynthesis.speak(u);
  };

  const boardBody = () => {
    const b = board.current;
    return b ? { board: { ...b.state(), notes: R.current.notes }, graph: b.graph() } : { board: { nodes: [], edges: [], notes: R.current.notes } };
  };

  const saveBoard = useCallback(async () => {
    clearTimeout(R.current.saveTimer);
    const b = board.current;
    if (!b || R.current.rec.status !== "open" || !(R.current.boardDirty || R.current.inkDirty)) return;
    const ink = R.current.inkDirty;
    R.current.boardDirty = R.current.inkDirty = false;
    try {
      const r = await api(`${BASE}/${R.current.rec.id}/board`, "PUT", { ...boardBody(), ...(ink ? { strokes: b.strokes() } : {}) });
      if (r.ink_truncated) toast("The board is full of ink: the oldest strokes are kept, new ones are not saved.");
    } catch { R.current.boardDirty = true; R.current.inkDirty ||= ink; }
  }, [toast]);   // eslint-disable-line react-hooks/exhaustive-deps

  const onBoard = useCallback((what: "board" | "ink") => {
    R.current.lastBoard = Date.now();
    R.current.boardDirty = true;
    if (what === "ink") R.current.inkDirty = true;
    clearTimeout(R.current.saveTimer);
    R.current.saveTimer = setTimeout(() => void saveBoard(), 4_000);
  }, [saveBoard]);

  const turn = useCallback(async (isAuto: boolean, text = "") => {
    if (R.current.turn) return;
    R.current.turn = true; R.current.lastCheck = Date.now();
    setThinking(isAuto ? "auto" : "asked");
    try {
      const b = board.current, hash = b?.hash() || "";
      const png = hash && hash !== R.current.rec.ink?.hash ? b?.png() || "" : "";
      const r = await api<{ interview: Interview | null; move: { kind: string; text: string } | null }>(`${BASE}/${R.current.rec.id}/turn`, "POST",
        { ...boardBody(), text, auto: isAuto, ink_hash: hash, ink_png: png });
      R.current.boardDirty = false;
      if (r.interview) setRec(r.interview);
      if (r.move) say(r.move.text);
    } catch (e) { if (!isAuto) toast((e as Error).message); }
    finally { R.current.turn = false; R.current.lastCheck = Date.now(); setThinking(""); setSaid(""); }
  }, [setRec, toast]);   // eslint-disable-line react-hooks/exhaustive-deps

  // ---- the mic: always on once started; each clip closes at a pause and lands in your open turn ----
  const sink = useCallback(async (wav: Uint8Array, t0: number, t1: number) => {
    R.current.uploads++;
    try {
      const r = await api(`${BASE}/${R.current.rec.id}/speech`, "POST", { audio: toBase64(wav), dur: Math.round(t1 - t0) });
      if (r.interview) { setRec(r.interview); R.current.lastWords = Date.now(); }
    } catch (e) { toast((e as Error).message); }
    finally { R.current.uploads--; }
  }, [setRec, toast]);

  const startMic = useCallback(async () => {
    if (R.current.listener) return;
    setMic("starting");
    const l = createListener({
      clock: Date.now, sink,
      onSpeaking: (on) => { R.current.speaking = on; setSpeaking(on); if (on) { R.current.lastSpeech = Date.now(); if ("speechSynthesis" in window) speechSynthesis.cancel(); } else R.current.lastSpeech = Date.now(); },
      // A conversation, not a solve log: close a clip at a shorter pause so your words land while the moment is fresh.
      segment: { preRollMs: 400, tailMs: 500, joinGapMs: 1_200, softCapMs: 25_000, hardCapMs: 60_000, pauseMs: 500, minSpeechMs: 400 },
    });
    R.current.listener = l;
    try { await l.start(); setMic("on"); }
    catch { R.current.listener = null; setMic("error"); toast("The microphone isn't available here. You can type instead."); }
  }, [sink, toast]);
  const stopMic = useCallback(async () => { const l = R.current.listener; R.current.listener = null; setMic("off"); setSpeaking(false); R.current.speaking = false; await l?.stop(); }, []);

  useEffect(() => {
    void pauseVoice();                                       // the solve's background capture would hear the same words
    if (available.voice && listenSupported() && pref("mic", true)) void startMic();
    return () => { void stopMic(); void resumeVoice(); if ("speechSynthesis" in window) speechSynthesis.cancel(); void saveBoard(); };
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps

  // ---- the clock, and automatic check-ins ----
  useEffect(() => {
    const t = setInterval(() => {
      const c = R.current, n = Date.now();
      setNow(n);
      if (c.auto && R.current.rec.turns.some((x) => x.role === "interviewer") &&
          shouldCheckIn({ now: n, speaking: c.speaking, busy: c.turn || c.uploads > 0, lastSpeech: c.lastSpeech, lastWords: c.lastWords, lastBoard: c.lastBoard, lastCheck: c.lastCheck }))
        void turn(true);
    }, 500);
    return () => clearInterval(t);
  }, [turn]);

  const handOver = useCallback(async () => {
    const text = typed.trim();
    setTyped(""); setSaid(text);
    await R.current.listener?.settle(3_000);                  // your last words first
    while (R.current.uploads > 0) await new Promise((r) => setTimeout(r, 150));
    await turn(false, text);
  }, [turn, typed]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); void handOver(); } };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [handOver]);

  useEffect(() => { log.current?.lastElementChild?.scrollIntoView({ block: "end" }); }, [rec.turns.length, thinking]);

  const finish = async () => {
    setFinishing(true);
    try {
      await R.current.listener?.settle(3_000);
      await stopMic();
      R.current.boardDirty = R.current.inkDirty = true;
      await saveBoard();                                      // the ink with it, while the interview is still open
      const r = await api(`${BASE}/${rec.id}/finish`, "POST", boardBody());
      setRec(r.interview);
    } catch (e) { toast((e as Error).message); setFinishing(false); }
  };

  const elapsed = (now / 1000 - rec.started_at), over = elapsed > rec.minutes * 60;
  const opened = rec.turns.some((t) => t.role === "interviewer");
  const toggle = (k: string, v: boolean, set: (v: boolean) => void) => { setPref(k, v); set(v); };

  return (
    <div className="sl">
      <div className="sl-head">
        <div>
          <Link href="/system-design/live" className="sl-back">← Live interview</Link>
          <h2 id="sd-heading" tabIndex={-1}>{rec.title}</h2>
        </div>
        <div className="sl-controls">
          <OpeningChecklist />
          <span className={`sl-clock${over ? " is-over" : ""}`} aria-label="Time">{clock(elapsed)} / {rec.minutes}:00</span>
          {available.voice && listenSupported() && (
            <button type="button" className={`button sl-mic is-${mic}${speaking ? " is-hearing" : ""}`} aria-pressed={mic === "on"}
              onClick={() => { const on = mic !== "on"; setPref("mic", on); void (on ? startMic() : stopMic()); }}>
              <i aria-hidden="true" />{mic === "on" ? (speaking ? "Hearing you" : "Mic on") : mic === "starting" ? "Starting mic…" : "Mic off"}
            </button>
          )}
          <label className="sl-switch" title="Give the interviewer a chance to speak when you pause"><input type="checkbox" checked={auto} onChange={(e) => toggle("auto", e.target.checked, setAuto)} />Auto</label>
          <label className="sl-switch" title="Read the interviewer's replies aloud. Use headphones so the mic doesn't hear them."><input type="checkbox" checked={tts} onChange={(e) => toggle("tts", e.target.checked, setTts)} />Voice</label>
          <button type="button" className="button" disabled={finishing} onClick={finish}>{finishing ? "Writing the debrief…" : "Finish"}</button>
        </div>
      </div>

      <div className="sl-main">
        <div className="sl-stage">
          <div className="sl-tools" role="toolbar" aria-label="Board tools">
            <button type="button" className={`button${!penAll ? " is-on" : ""}`} aria-pressed={!penAll} onClick={() => setPenAll(false)} title="Mouse and finger move components; a pen still writes">Components</button>
            <button type="button" className={`button${penAll ? " is-on" : ""}`} aria-pressed={penAll} onClick={() => setPenAll(true)} title="Everything writes, like a whiteboard">Pen</button>
            <span className="sl-sep" />
            {(["pen", "accent", "erase"] as Tool[]).map((t) => (
              <button key={t} type="button" className={`button sl-tool${tool === t ? " is-on" : ""}`} aria-pressed={tool === t} onClick={() => setTool(t)}>
                {t === "pen" ? <><i className="sl-dot" aria-hidden="true" />Ink</> : t === "accent" ? <><i className="sl-dot is-accent" aria-hidden="true" />Highlight</> : "Eraser"}
              </button>
            ))}
            <button type="button" className="button" onClick={() => inkAction("undo")}>Undo ink</button>
            <button type="button" className="button" onClick={() => inkAction("clear")}>Clear ink</button>
          </div>
          <Board id={rec.id} initial={rec.graph} initialStrokes={strokes} penAll={penAll} tool={tool} handle={board} onChange={onBoard} />
          <label className="sl-notes"><span>Side notes: requirements, numbers, API</span>
            <textarea className="textarea" rows={3} value={notes} maxLength={6000} placeholder={"300M DAU, 10 reads each a day\nPOST /posts, GET /feed?cursor="}
              onChange={(e) => { setNotes(e.target.value); onBoard("board"); }} /></label>
        </div>

        <aside className="sl-rail" aria-label="Conversation">
          <ol className="sl-log" ref={log}>
            {rec.turns.map((t, i) => (
              <li key={i} className={`sl-turn is-${t.role}`}>
                <span className="sl-who">{t.role === "you" ? "You" : `Interviewer${t.kind && KIND[t.kind] && t.kind !== "question" ? ` · ${KIND[t.kind]}` : ""}`}</span>
                <p>{t.text}</p>
              </li>
            ))}
            {thinking === "asked" && said && <li className="sl-turn is-you"><span className="sl-who">You</span><p>{said}</p></li>}
            {thinking === "asked" && <li className="sl-turn is-interviewer is-pending"><span className="sl-who">Interviewer</span><p>Thinking…</p></li>}
          </ol>
          {!opened && !thinking && <button type="button" className="button is-primary" onClick={() => void turn(false)}>Ask the interviewer to open</button>}
          <div className="sl-say">
            <textarea className="textarea" rows={2} value={typed} placeholder={mic === "on" ? "Talk, or type here" : "Type your answer"}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey) { e.preventDefault(); void handOver(); } }} />
            <button type="button" className="button is-primary" disabled={!!thinking && thinking !== "auto"} onClick={() => void handOver()}>Hand over</button>
          </div>
          <p className="sl-fine">Ctrl+Enter hands over from anywhere. {auto ? "With Auto on, the interviewer may also speak when you pause." : "Auto is off: the interviewer waits until you hand over."}</p>
        </aside>
      </div>
    </div>
  );
}

// ---- after Finish ----------------------------------------------------------------------------------------------------

function Review({ rec, strokes, worked }: { rec: Interview; strokes: Stroke[]; worked: string | null }) {
  const board = useRef<BoardApi | null>(null);
  const d = rec.debrief;
  const mins = rec.ended_at ? Math.round((rec.ended_at - rec.started_at) / 60) : rec.minutes;
  return (
    <div className="sl sl-review">
      <div className="sl-head">
        <div>
          <Link href="/system-design/live" className="sl-back">← Live interview</Link>
          <h2 id="sd-heading" tabIndex={-1}>{rec.title}</h2>
          <p className="sl-fine">{new Date(rec.started_at * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long" })} · {mins} minutes</p>
        </div>
      </div>
      {d ? (
        <section className="sl-debrief">
          <span className="sd-eyebrow">DEBRIEF</span>
          <p>{d.summary}</p>
          <div className="sl-cols">
            {d.went_well.length > 0 && <div><h3>What went well</h3><ul>{d.went_well.map((x, i) => <li key={i}>{x}</li>)}</ul></div>}
            {d.work_on.length > 0 && <div><h3>To work on</h3><ul>{d.work_on.map((x, i) => <li key={i}>{x}</li>)}</ul></div>}
          </div>
          {d.next_time && <p><strong>Next time:</strong> {d.next_time}</p>}
          {d.topics.length > 0 && <p className="sl-topics">{d.topics.map((t) => <span key={t}>{t}</span>)}</p>}
          {worked && <p><Link className="button is-primary" href={workedHref(worked)}>Compare with the worked design</Link></p>}
        </section>
      ) : <p className="sl-empty">This interview ended before anything was said, so there is no debrief.
        {worked && <> <Link href={workedHref(worked)}>Open the worked design</Link>.</>}</p>}
      <div className="sl-main">
        <div className="sl-stage">
          <Board id={`${rec.id}:view`} initial={rec.graph} initialStrokes={strokes} readOnly penAll={false} tool="pen" handle={board} onChange={() => {}} />
          {rec.board?.notes && <pre className="sl-notes-view">{rec.board.notes}</pre>}
        </div>
        <aside className="sl-rail" aria-label="Transcript">
          <ol className="sl-log">
            {rec.turns.map((t, i) => (
              <li key={i} className={`sl-turn is-${t.role}`}>
                <span className="sl-who">{t.role === "you" ? "You" : `Interviewer${t.kind && KIND[t.kind] && t.kind !== "question" ? ` · ${KIND[t.kind]}` : ""}`}
                  {" "}<small>{clock(t.at - rec.started_at)}</small></span>
                <p>{t.text}</p>
                {t.board && <details><summary>The board at this point</summary><pre>{t.board}</pre></details>}
              </li>
            ))}
          </ol>
        </aside>
      </div>
    </div>
  );
}
