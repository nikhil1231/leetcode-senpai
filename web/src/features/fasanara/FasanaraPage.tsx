"use client";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useHeading } from "@/lib/heading";
import { ArchitectureView } from "./Architecture";
import { FlowsView } from "./Flows";
import { AlgorithmsView } from "./Labs";
import { CodeMapView, DataModelView, DemoView, KafkaView, NumbersView } from "./Reference";
import { allDecisions, DecisionsView, DesignQsView, LimitsView, PitfallsView } from "./Defend";
import { GrillView } from "./Grill";
import { FasanaraQuiz } from "./Quiz";
import { SyllabusView } from "./Syllabus";
import { GRILL, PITCH } from "./data/practice";
import { DESIGN_QS } from "./data/defend";
import { FLOWS } from "./data/flows";

// Everything about the Fasanara take-home, a Hyperliquid position tracker in Java, that the interview can ask about.
// /companies/fasanara/<view>; the content is static, in ./data. The view list is shared with the palette (lib/companies).
const BASE = "/companies/fasanara";

interface View { id: string; label: string; sub: string; render: () => ReactNode }

const GROUPS: { name: string; views: View[] }[] = [
  { name: "Understand", views: [
    { id: "overview", label: "Overview", sub: "The take-home on one page", render: () => <Overview /> },
    { id: "syllabus", label: "Syllabus", sub: "What to study, most important first", render: () => <SyllabusView /> },
    { id: "architecture", label: "Architecture", sub: "Select any part for its details", render: () => <ArchitectureView /> },
    { id: "data", label: "Data model", sub: "Tables, keys, indexes and queries", render: () => <DataModelView /> },
    { id: "kafka", label: "Kafka", sub: "Topics, keys, config and delivery", render: () => <KafkaView /> },
    { id: "flows", label: "Scenarios", sub: "Step through starts and failures", render: () => <FlowsView /> },
    { id: "algorithms", label: "Algorithms", sub: "Chain, watermark and residual labs", render: () => <AlgorithmsView /> },
    { id: "code", label: "Code map", sub: "Modules, packages and tests", render: () => <CodeMapView /> },
  ] },
  { name: "Defend", views: [
    { id: "decisions", label: "Decisions", sub: "What was chosen, why, and what lost", render: () => <DecisionsView /> },
    { id: "questions", label: "Design questions", sub: "The five written answers", render: () => <DesignQsView /> },
    { id: "limits", label: "Limits and cuts", sub: "What it can't do, and what's next", render: () => <LimitsView /> },
    { id: "pitfalls", label: "AI pitfalls", sub: "What the AI got wrong and how it was caught", render: () => <PitfallsView /> },
    { id: "numbers", label: "Numbers", sub: "Measured figures to have to hand", render: () => <NumbersView /> },
  ] },
  { name: "Practise", views: [
    { id: "grill", label: "Grill me", sub: "Open questions, answered out loud", render: () => <GrillView /> },
    { id: "demo", label: "Demo script", sub: "Run it live, step by step", render: () => <DemoView /> },
    { id: "quiz", label: "Multiple choice", sub: "Multiple choice on the take-home", render: () => <FasanaraQuiz /> },
  ] },
];
export const FASANARA_VIEWS = GROUPS.flatMap((g) => g.views.map((v) => ({ id: v.id, label: v.label, group: g.name })));

function Overview() {
  const cards: { view: string; title: string; text: string }[] = [
    { view: "architecture", title: "Architecture", text: "The whole system as a diagram. Select Kafka for its topics, keys and config, Postgres for its tables and keys, any class for its decisions." },
    { view: "flows", title: `${FLOWS.length} scenarios`, text: "Cold start, one fill end to end, WebSocket drop, restart, a crash mid-batch, a poison record, two connectors, a late fill, Kafka and Postgres down, replay." },
    { view: "algorithms", title: "Labs", text: "Lose fills and watch the chain find them; move the watermark and see breaks turn to pending; work a residual interval." },
    { view: "questions", title: "Design questions", text: `All ${DESIGN_QS.length}: twelve hours down, live-live, 100 wallets, proving correctness, late fills. Short answer, full argument, follow-ups.` },
    { view: "decisions", title: `${allDecisions().length} decisions`, text: "Searchable, each with the reason and the alternative it beat." },
    { view: "grill", title: `Grill me: ${GRILL.length} questions`, text: "Answer out loud, reveal, mark yourself. The weak ones come back first." },
  ];
  return (
    <div className="fz-stack">
      <section className="fz-hero fz-card">
        <div className="fz-kicker">Java engineering take-home · Hyperliquid position tracker</div>
        <h2>{PITCH.oneLiner}</h2>
        <ol className="fz-pitch">{PITCH.thirty.map((p) => <li key={p}>{p}</li>)}</ol>
        <div className="fz-stack-tags" aria-label="Stack">
          {["Java 21", "virtual threads", "Kafka 4.1 KRaft", "PostgreSQL 17", "Javalin", "JDBI", "Flyway", "HikariCP", "Testcontainers", "uPlot", "Docker Compose"].map((t) => <span key={t} className="fz-chip">{t}</span>)}
        </div>
      </section>
      <Link href={`${BASE}/syllabus`} className="fz-card fz-overview-card">
        <h3>Syllabus: what to study <span aria-hidden="true">→</span></h3>
        <p>Every topic in order of importance, basics first, with your confidence against each.</p>
      </Link>
      <div className="fz-pillars">
        {PITCH.pillars.map((p) => <div key={p.title} className="fz-card fz-pillar"><h3>{p.title}</h3><p>{p.text}</p></div>)}
      </div>
      <div className="fz-overview-cards">
        {cards.map((c) => (
          <Link key={c.view} href={`${BASE}/${c.view}`} className="fz-card fz-overview-card">
            <h3>{c.title} <span aria-hidden="true">→</span></h3>
            <p>{c.text}</p>
          </Link>
        ))}
      </div>
      <div className="fz-card fz-overview-flow">
        <h3 className="fz-h3">The pipeline in one line each</h3>
        <ol className="fz-pipeline">
          <li><strong>Hyperliquid</strong><span>REST for history (2,000 fills a page, rolling window of ~16,000), WebSocket for live fills, snapshots every ~5 s, funding and ledger.</span></li>
          <li><strong>Connector</strong><span>Opens the WebSocket, backfills over REST from its watermark, follows live; maps to venue-neutral events; publishes with acks=all; no local state.</span></li>
          <li><strong>Kafka</strong><span>fills (key venue|account, with watermarks), account-states and cash-flows (key venue|account|marginAccount). 6 partitions, 30 days.</span></li>
          <li><strong>Core</strong><span>One consumer loop per topic, commit after write. Rebuilds each market under an advisory lock from its opening; records chain gaps; classifies drift; computes residuals.</span></li>
          <li><strong>Postgres</strong><span>Five raw insert-only tables, three derived ones rebuilt from fill. Position at T is one index seek.</span></li>
          <li><strong>API and charts</strong><span>Positions now or at T with an honest status; checks, series, gaps, residuals; /health that goes red.</span></li>
        </ol>
      </div>
    </div>
  );
}

// On a phone the sixteen links would fill the screen, so they fold behind one button in the top bar, beside the coach.
function ViewPicker({ current }: { current: View }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => { setSlot(document.getElementById("topbar-slot")); }, []);
  useEffect(() => { setOpen(false); }, [current.id]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!slot?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); slot?.querySelector("button")?.focus(); } };
    document.addEventListener("click", away);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("click", away); document.removeEventListener("keydown", key); };
  }, [open, slot]);
  if (!slot) return null;
  return createPortal(
    <div className="fz-picker">
      <button type="button" className="fz-picker-button" aria-expanded={open} aria-controls="fz-picker-menu" onClick={() => setOpen(!open)}>
        <span className="fz-picker-company">Fasanara</span><span className="fz-picker-view">{current.label}</span>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m8 10 4 4 4-4" /></svg>
      </button>
      {open && (
        <nav id="fz-picker-menu" className="fz-picker-menu" aria-label="Fasanara pages">
          {GROUPS.map((g) => (
            <div key={g.name} className="fz-picker-group">
              <span className="fz-nav-label">{g.name}</span>
              {g.views.map((v) => (
                <Link key={v.id} href={`${BASE}/${v.id}`} onClick={() => setOpen(false)} className={`fz-nav-link${v.id === current.id ? " is-active" : ""}`} aria-current={v.id === current.id ? "page" : undefined}>{v.label}</Link>
              ))}
            </div>
          ))}
          <Link href="/companies" className="fz-picker-all">All companies</Link>
        </nav>
      )}
    </div>, slot);
}

export function FasanaraPage({ view }: { view?: string }) {
  const all = GROUPS.flatMap((g) => g.views);
  const current = all.find((v) => v.id === view) ?? all[0];
  useHeading("Fasanara", current.sub);
  return (
    <div className="fz-page">
      <ViewPicker current={current} />
      <nav className="fz-nav" aria-label="Fasanara sections">
        {GROUPS.map((g) => (
          <div key={g.name} className="fz-nav-group">
            <span className="fz-nav-label">{g.name}</span>
            {g.views.map((v) => (
              <Link key={v.id} href={`${BASE}/${v.id}`} className={`fz-nav-link${v.id === current.id ? " is-active" : ""}`} aria-current={v.id === current.id ? "page" : undefined}>{v.label}</Link>
            ))}
          </div>
        ))}
      </nav>
      <div className="fz-view" key={current.id}>{current.render()}</div>
    </div>
  );
}
