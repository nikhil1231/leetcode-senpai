"use client";
import { useEffect, useMemo, useState } from "react";
import { GRILL, GRILL_TOPICS, type GrillQ } from "./data/practice";
import { Chips } from "./bits";

// Open questions, one at a time: answer out loud, reveal, then mark it. Marks stay in this browser so the weak ones
// come back first next time.
const KEY = "fasanara-grill";
type Mark = "got" | "shaky" | "missed";

function load(): Record<string, Mark> {
  try { return JSON.parse(localStorage.getItem(KEY) ?? "{}"); } catch { return {}; }
}

const order: Record<string, number> = { missed: 0, shaky: 1, undefined: 2, got: 3 };

export function GrillView() {
  const [marks, setMarks] = useState<Record<string, Mark>>({});
  const [topic, setTopic] = useState("All");
  const [deck, setDeck] = useState<GrillQ[] | null>(null);
  const [i, setI] = useState(0);
  const [shown, setShown] = useState(false);
  useEffect(() => { setMarks(load()); }, []);

  const pool = useMemo(() => GRILL.filter((g) => topic === "All" || g.topic === topic), [topic]);
  const start = (all = false) => {
    const m = load();
    const qs = [...pool].sort(() => Math.random() - 0.5).sort((a, b) => order[String(m[a.id])] - order[String(m[b.id])]);
    setDeck(all ? qs : qs.slice(0, 10));
    setI(0);
    setShown(false);
  };
  const mark = (q: GrillQ, m: Mark) => {
    const next = { ...marks, [q.id]: m };
    setMarks(next);
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* private mode: marks just don't persist */ }
    setShown(false);
    setI(i + 1);
  };

  const counts = { got: 0, shaky: 0, missed: 0 };
  for (const g of GRILL) if (marks[g.id]) counts[marks[g.id]]++;

  if (!deck) {
    return (
      <div className="fz-stack">
        <p className="fz-intro">{GRILL.length} open questions across the take-home, the kind an interviewer asks with the code open. Say your answer out loud before you reveal, then mark it honestly. Weak ones come first next round.</p>
        <div className="fz-card fz-grill-start">
          <div className="fz-grill-score">
            <div><strong>{counts.got}</strong><span>solid</span></div>
            <div><strong>{counts.shaky}</strong><span>shaky</span></div>
            <div><strong>{counts.missed}</strong><span>missed</span></div>
            <div><strong>{GRILL.length - counts.got - counts.shaky - counts.missed}</strong><span>not tried</span></div>
          </div>
          <Chips options={GRILL_TOPICS} value={topic} onChange={setTopic} label="Topic" />
          <div className="fz-step-actions">
            <button type="button" className="button is-primary" onClick={() => start()}>Ten questions</button>
            <button type="button" className="button" onClick={() => start(true)}>All {pool.length}</button>
          </div>
        </div>
        <div className="fz-card">
          <h3 className="fz-h3">Every question</h3>
          <ul className="fz-grill-list">
            {GRILL.filter((g) => topic === "All" || g.topic === topic).map((g) => (
              <li key={g.id}><span className={`fz-mark is-${marks[g.id] ?? "none"}`} aria-label={marks[g.id] ?? "not tried"} /><span className="fz-muted">{g.topic}</span> {g.q}</li>
            ))}
          </ul>
        </div>
      </div>
    );
  }

  const q = deck[i];
  if (!q) {
    const got = deck.filter((d) => marks[d.id] === "got").length;
    return (
      <div className="fz-card fz-grill-done">
        <h3>Round done: {got} of {deck.length} solid</h3>
        <p className="fz-muted">The shaky and missed ones lead the next round.</p>
        <div className="fz-step-actions">
          <button type="button" className="button is-primary" onClick={() => start()}>Another round</button>
          <button type="button" className="button" onClick={() => setDeck(null)}>Back to the list</button>
        </div>
      </div>
    );
  }
  return (
    <div className="fz-card fz-grill-card">
      <div className="fz-grill-meta">
        <span className="fz-tag">{q.topic}</span>
        <span className="fz-muted">{"●".repeat(q.level)}{"○".repeat(3 - q.level)} · {i + 1} of {deck.length}</span>
        <button type="button" className="button is-link" onClick={() => setDeck(null)}>End round</button>
      </div>
      <h2 className="fz-grill-q">{q.q}</h2>
      {!shown ? (
        <button type="button" className="button is-primary" onClick={() => setShown(true)}>I’ve said it, show the answer</button>
      ) : (
        <>
          <p className="fz-grill-a">{q.a}</p>
          <div className="fz-step-actions" role="group" aria-label="How did it go?">
            <button type="button" className="button fz-mark-button is-missed" onClick={() => mark(q, "missed")}>Missed it</button>
            <button type="button" className="button fz-mark-button is-shaky" onClick={() => mark(q, "shaky")}>Shaky</button>
            <button type="button" className="button fz-mark-button is-got" onClick={() => mark(q, "got")}>Solid</button>
          </div>
        </>
      )}
    </div>
  );
}
