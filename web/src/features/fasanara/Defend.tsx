"use client";
import { useMemo, useState } from "react";
import { DETAILS } from "./data/architecture";
import { CUTS, DESIGN_QS, GENERAL_DECISIONS, LIMITS, PITFALLS } from "./data/defend";
import { SCHEMA_DECISIONS } from "./data/schema";
import { Chips, Reveal, SectionTitle } from "./bits";

interface Row { area: string; what: string; why: string; rejected?: string }

const AREA_OF: Record<string, string> = {
  venue: "Venue", rest: "Venue", ws: "Venue", connector: "Connector", backfiller: "Connector", ratelimit: "Connector", loop: "Connector", stream: "Connector",
  tracker: "Watermark", mapper: "Connector", publisher: "Kafka", connector2: "Connector", kafka: "Kafka", topicsinit: "Kafka", "t-fills": "Kafka", "t-states": "Kafka",
  "t-flows": "Kafka", core: "Core", ingest: "Core", reconstruct: "Reconstruction", gaps: "Reconstruction", drift: "Reconciliation", residual: "Reconciliation",
  api: "Core", postgres: "Storage", browser: "Core",
};

export function allDecisions(): Row[] {
  const fromComponents = Object.values(DETAILS).flatMap((d) => (d.decisions ?? []).map((x) => ({ area: AREA_OF[d.id] ?? "Core", ...x })));
  return [...fromComponents, ...SCHEMA_DECISIONS.map((d) => ({ area: "Storage", ...d })), ...GENERAL_DECISIONS];
}

export function DecisionsView() {
  const rows = useMemo(allDecisions, []);
  const areas = useMemo(() => [...new Set(rows.map((r) => r.area))], [rows]);
  const [area, setArea] = useState("All");
  const [q, setQ] = useState("");
  const shown = rows.filter((r) => (area === "All" || r.area === area) && (!q || `${r.what} ${r.why} ${r.rejected ?? ""}`.toLowerCase().includes(q.toLowerCase())));
  return (
    <div className="fz-stack">
      <p className="fz-intro">Every design decision worth defending, with why and what was rejected. For any of them, be ready to give the alternative and the reason it lost.</p>
      <div className="fz-toolbar">
        <Chips options={areas} value={area} onChange={setArea} label="Filter by area" />
        <input className="input fz-search" type="search" placeholder="Search decisions" aria-label="Search decisions" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <p className="fz-muted">{shown.length} of {rows.length}</p>
      <div className="fz-decision-list">
        {shown.map((r) => (
          <article key={r.area + r.what} className="fz-card fz-decision-card">
            <span className="fz-tag">{r.area}</span>
            <h3>{r.what}</h3>
            <p>{r.why}</p>
            {r.rejected && <p className="fz-rejected"><span>Rejected</span> {r.rejected}</p>}
          </article>
        ))}
        {!shown.length && <p className="empty">No decision matches that search.</p>}
      </div>
    </div>
  );
}

export function DesignQsView() {
  const [n, setN] = useState(1);
  const [full, setFull] = useState(false);
  const d = DESIGN_QS.find((x) => x.n === n)!;
  return (
    <div className="fz-stack">
      <p className="fz-intro">The brief's five written questions. Each has the short answer to open with, the full argument point by point, and the follow-ups it invites.</p>
      <div className="fz-flow-picker" role="tablist" aria-label="Design questions">
        {DESIGN_QS.map((x) => (
          <button key={x.n} type="button" role="tab" aria-selected={x.n === n} className={`fz-flow-tab${x.n === n ? " is-active" : ""}`} onClick={() => { setN(x.n); setFull(false); }}>
            <span className="fz-q-n">{x.n}</span>{x.title}
          </button>
        ))}
      </div>
      <article className="fz-card fz-dq">
        <div className="fz-kicker">Question {d.n}</div>
        <h3>{d.asked}</h3>
        <div className="fz-short"><span>Open with</span><p>{d.short}</p></div>
        {!full ? (
          <button type="button" className="button" onClick={() => setFull(true)}>Show the full answer</button>
        ) : (
          <div className="fz-points">
            {d.points.map((p) => <div key={p.heading} className="fz-point"><h4>{p.heading}</h4><p>{p.text}</p></div>)}
          </div>
        )}
      </article>
      <div className="fz-card">
        <SectionTitle title="Follow-ups" sub="Answer out loud, then open." />
        {d.followups.map((f) => <Reveal key={f.q} q={f.q} a={f.a} />)}
      </div>
    </div>
  );
}

export function LimitsView() {
  return (
    <div className="fz-stack">
      <p className="fz-intro">What the system can't do, as the notes put it, and what was cut in priority order. Saying these before you're asked is stronger than being caught by them.</p>
      <div className="fz-card">
        <SectionTitle title="What was cut" sub="In priority order: the first is what you'd build next." />
        <ol className="fz-cuts">
          {CUTS.map((c) => (
            <li key={c.n}>
              <span className="fz-demo-n">{c.n}</span>
              <div><h4>{c.title}</h4><p>{c.what}</p><p className="fz-rejected"><span>Why cut</span> {c.why}</p></div>
            </li>
          ))}
        </ol>
        <p className="fz-muted">The per-market lock and the INCOMPLETE status were on this list in an earlier draft; both are built.</p>
      </div>
      <div className="fz-limit-grid">
        {LIMITS.map((l) => <article key={l.title} className="fz-card fz-limit"><h4>{l.title}</h4><p>{l.text}</p></article>)}
      </div>
    </div>
  );
}

const SEVERITY: Record<string, string> = { data: "Would have lost data or given wrong positions", health: "Health signals that lied", claims: "Wrong claims about the API and data", design: "Wrong claims about the design", quality: "Code, tests and notes" };

export function PitfallsView() {
  const [sev, setSev] = useState("All");
  const labels = Object.values(SEVERITY);
  const shown = PITFALLS.filter((p) => sev === "All" || SEVERITY[p.severity] === sev);
  return (
    <div className="fz-stack">
      <p className="fz-intro">Where the AI said or built something untrue, found by reading the code, breaking the live system and two independent reviews by a second model. Expect to be asked how you caught them and what you learned.</p>
      <Chips options={labels} value={sev} onChange={setSev} label="Filter by kind" />
      <div className="fz-pitfalls">
        {shown.map((p) => (
          <article key={p.title} className={`fz-card fz-pitfall is-${p.severity}`}>
            <span className="fz-tag">{SEVERITY[p.severity]}</span>
            <h3>{p.title}</h3>
            <p>{p.text}</p>
            {p.lesson && <p className="fz-lesson"><span>Lesson</span> {p.lesson}</p>}
          </article>
        ))}
      </div>
    </div>
  );
}
