"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { DETAILS, NODES } from "./data/architecture";
import type { Detail } from "./data/types";
import { Diagram } from "./Diagram";
import { Reveal } from "./bits";

const BASE = "/companies/fasanara";

export function DetailBody({ d }: { d: Detail }) {
  return (
    <>
      <p className="fz-lede">{d.summary}</p>
      {d.facts && (
        <dl className="fz-facts">
          {d.facts.map((f) => <div key={f.k}><dt>{f.k.replaceAll("_", "_\u200b").replaceAll(".", ".\u200b")}</dt><dd>{f.v}</dd></div>)}
        </dl>
      )}
      {d.sections?.map((s) => (
        <section key={s.heading} className="fz-block">
          <h4>{s.heading}</h4>
          <ul>{s.items.map((i) => <li key={i}>{i}</li>)}</ul>
        </section>
      ))}
      {d.decisions && (
        <section className="fz-block">
          <h4>Decisions</h4>
          {d.decisions.map((x) => (
            <div key={x.what} className="fz-decision">
              <strong>{x.what}</strong>
              <p>{x.why}</p>
              {x.rejected && <p className="fz-rejected"><span>Rejected</span> {x.rejected}</p>}
            </div>
          ))}
        </section>
      )}
      {d.gotchas && (
        <section className="fz-block is-warn">
          <h4>Gotchas</h4>
          <ul>{d.gotchas.map((g) => <li key={g}>{g}</li>)}</ul>
        </section>
      )}
      {d.ask && (
        <section className="fz-block">
          <h4>They might ask</h4>
          {d.ask.map((a) => <Reveal key={a.q} q={a.q} a={a.a} />)}
        </section>
      )}
      {d.code && (
        <section className="fz-block">
          <h4>In the code</h4>
          <div className="fz-chips">{d.code.map((c) => <code key={c} className="fz-chip">{c}</code>)}</div>
        </section>
      )}
      {d.more && <p><Link className="button is-link" href={`${BASE}/${d.more.view}`}>{d.more.label} →</Link></p>}
    </>
  );
}

export function Drawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const d = id ? DETAILS[id] : null;
  const closeRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!d) return;
    closeRef.current?.focus({ preventScroll: true });
    bodyRef.current?.scrollTo?.({ top: 0 });
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [d, onClose]);
  if (!d) return null;
  return (
    <aside className="fz-drawer" role="dialog" aria-modal="false" aria-labelledby="fz-drawer-title">
      <header className="fz-drawer-head">
        <div>
          <div className="fz-kicker">{d.kicker}</div>
          <h3 id="fz-drawer-title">{d.title}</h3>
        </div>
        <button ref={closeRef} className="fz-icon-button" type="button" aria-label="Close details" onClick={onClose}>×</button>
      </header>
      <div className="fz-drawer-body" ref={bodyRef}><DetailBody d={d} /></div>
    </aside>
  );
}

export function ArchitectureView() {
  const [selected, setSelected] = useState<string | null>(null);
  const close = useCallback(() => setSelected(null), []);
  return (
    <div className={`fz-arch${selected ? " has-drawer" : ""}`}>
      <p className="fz-intro">The system as compose runs it, left to right in the order data flows. Select any box (a service, a class, a topic, the database or the venue) for its configuration, the decisions behind it, its gotchas and the questions it invites.</p>
      <div className="fz-card fz-diagram-card" onClick={close}>
        <Diagram selected={selected} onSelect={setSelected} />
        <div className="fz-legend" aria-hidden="true">
          <span><i className="is-venue" />venue</span><span><i className="is-node" />class or job</span><span><i className="is-topic" />topic (6 partitions; this wallet uses one)</span>
          <span><i className="is-store" />raw table</span><span><i className="is-derived" />derived table</span><span><i className="is-dashed" />start-up or optional</span>
        </div>
      </div>
      <div className="fz-index">
        {["Hyperliquid", "Connector", "Kafka", "Core", "Storage"].map((group, gi) => {
          const ids = [["venue", "rest", "ws"], ["connector", "loop", "backfiller", "ratelimit", "stream", "tracker", "mapper", "publisher", "connector2"], ["kafka", "topicsinit", "t-fills", "t-states", "t-flows"], ["core", "ingest", "reconstruct", "gaps", "drift", "residual", "api"], ["postgres", "browser"]][gi];
          return (
            <div key={group} className="fz-index-group">
              <h4>{group}</h4>
              {ids.map((id) => (
                <button key={id} type="button" className={`fz-index-item${selected === id ? " is-active" : ""}`} onClick={() => setSelected(id)}>
                  {NODES.find((n) => n.id === id)?.label}
                </button>
              ))}
            </div>
          );
        })}
      </div>
      <Drawer id={selected} onClose={close} />
    </div>
  );
}
