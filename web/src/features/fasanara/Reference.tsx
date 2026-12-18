"use client";
import { useState } from "react";
import { DRIFT_SQL, PSQL_QUERIES, SCHEMA_DECISIONS, TABLES } from "./data/schema";
import { BROKER_CONFIG, CONSUMER_CONFIG, DELIVERY, KAFKA_COMMANDS, KAFKA_QA, PRODUCER_CONFIG, TOPICS, TOPIC_CONFIG } from "./data/kafka";
import { CODE_MAP, DEMO, KEY_TESTS } from "./data/practice";
import { NUMBERS } from "./data/defend";
import type { Fact } from "./data/types";
import { CodeBlock, Reveal, SectionTitle } from "./bits";

function Facts({ items }: { items: Fact[] }) {
  return <dl className="fz-facts">{items.map((f) => <div key={f.k}><dt>{f.k.replaceAll("_", "_\u200b").replaceAll(".", ".\u200b")}</dt><dd>{f.v}</dd></div>)}</dl>;
}

export function DataModelView() {
  const [name, setName] = useState(TABLES[0].name);
  const t = TABLES.find((x) => x.name === name)!;
  return (
    <div className="fz-stack">
      <p className="fz-intro">Eight tables in plain Postgres 17, created by Flyway when core starts. Raw tables hold what the connector published, inserted once and never changed; derived tables are computed from fill and rewritten when a fill arrives, so a replay rebuilds them.</p>
      <div className="fz-schema">
        <nav className="fz-schema-list" aria-label="Tables">
          {(["raw", "derived"] as const).map((kind) => (
            <div key={kind}>
              <h4>{kind === "raw" ? "Raw: insert-only" : "Derived: rebuilt from fill"}</h4>
              {TABLES.filter((x) => x.kind === kind).map((x) => (
                <button key={x.name} type="button" className={`fz-schema-item${x.name === name ? " is-active" : ""}`} aria-pressed={x.name === name} onClick={() => setName(x.name)}>
                  <code>{x.name}</code>
                  <span>({x.columns.filter((c) => c.pk).map((c) => c.name).join(", ")})</span>
                </button>
              ))}
            </div>
          ))}
        </nav>
        <article className="fz-card fz-table-card">
          <header className="fz-table-head">
            <div>
              <div className="fz-kicker">{t.kind === "raw" ? "Raw table" : "Derived table"}</div>
              <h3><code>{t.name}</code></h3>
              <p>{t.row}</p>
            </div>
          </header>
          <div className="fz-table-wrap">
            <table className="fz-table is-schema">
              <thead><tr><th>Column</th><th>Type</th><th>Notes</th></tr></thead>
              <tbody>
                {t.columns.map((c) => (
                  <tr key={c.name} className={c.pk ? "is-pk" : ""}>
                    <td><code>{c.name}</code>{c.pk && <span className="fz-badge">PK</span>}{c.nullable && <span className="fz-badge is-muted">null</span>}</td>
                    <td><code className="fz-type">{c.type}</code></td>
                    <td>{c.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <dl className="fz-facts is-tight">
            <div><dt>Primary key</dt><dd><code>({t.columns.filter((c) => c.pk).map((c) => c.name).join(", ")})</code></dd></div>
            {t.indexes && <div><dt>Indexes</dt><dd className="fz-dd-list">{t.indexes.map((i) => <div key={i}>{i}</div>)}</dd></div>}
            <div><dt>Written by</dt><dd>{t.writer}</dd></div>
            <div><dt>Read by</dt><dd>{t.readers}</dd></div>
          </dl>
          <ul className="fz-bullets">{t.notes.map((n) => <li key={n}>{n}</li>)}</ul>
          {t.sql?.map((q) => <CodeBlock key={q.label} label={q.label} text={q.text} />)}
        </article>
      </div>
      <div className="fz-card">
        <SectionTitle title="Why it looks like this" />
        <div className="fz-decision-grid">
          {SCHEMA_DECISIONS.map((d) => <div key={d.what} className="fz-decision"><strong>{d.what}</strong><p>{d.why}</p></div>)}
        </div>
      </div>
      <div className="fz-two">
        <div className="fz-card">
          <SectionTitle title="The drift query" sub="From the notes: reported against reconstructed at every snapshot of one market." />
          <CodeBlock text={DRIFT_SQL} />
          <p className="fz-muted">cross join lateral runs the inner query once per snapshot: the latest point at or before its time, a backward index scan each.</p>
        </div>
        <div className="fz-card">
          <SectionTitle title="Queries to have ready" sub="psql postgresql://tracker:tracker@localhost:5432/tracker" />
          {PSQL_QUERIES.map((q) => <CodeBlock key={q.label} label={q.label} text={q.text} />)}
        </div>
      </div>
    </div>
  );
}

export function KafkaView() {
  return (
    <div className="fz-stack">
      <p className="fz-intro">One KRaft broker, three topics, at-least-once delivery made safe by keyed, idempotent writes. Keys are chosen for the one ordering the design relies on: an account's watermark arrives after its fills.</p>
      <div className="fz-topics">
        {TOPICS.map((t) => (
          <article key={t.name} className="fz-card fz-topic">
            <div className="fz-kicker">Topic</div>
            <h3><code>{t.name}</code></h3>
            <dl className="fz-facts is-tight">
              <div><dt>Key</dt><dd><code>{t.key.replaceAll("|", "|\u200b")}</code></dd></div>
              <div><dt>Values</dt><dd>{t.values}</dd></div>
              <div><dt>Consumer group</dt><dd><code>{t.group}</code></dd></div>
            </dl>
            <p>{t.why}</p>
            <details className="fz-details"><summary>Example record</summary><CodeBlock text={t.example} /></details>
          </article>
        ))}
      </div>
      <div className="fz-two">
        <div className="fz-card"><SectionTitle title="Topics" sub="kafka/create-topics.sh" /><Facts items={TOPIC_CONFIG} /></div>
        <div className="fz-card"><SectionTitle title="Broker" sub="compose.yaml, service kafka" /><Facts items={BROKER_CONFIG} /></div>
        <div className="fz-card"><SectionTitle title="Producer" sub="KafkaPublisher in connectors/common" /><Facts items={PRODUCER_CONFIG} /></div>
        <div className="fz-card"><SectionTitle title="Consumers" sub="KafkaConsumers and KafkaIngestLoop in core" /><Facts items={CONSUMER_CONFIG} /></div>
      </div>
      <div className="fz-card">
        <SectionTitle title="Delivery and ordering" />
        <div className="fz-decision-grid">
          {DELIVERY.map((d) => <div key={d.heading} className="fz-block"><h4>{d.heading}</h4><ul>{d.items.map((i) => <li key={i}>{i}</li>)}</ul></div>)}
        </div>
      </div>
      <div className="fz-card">
        <SectionTitle title="Questions on Kafka" sub="Say the answer first, then open it." />
        {KAFKA_QA.map((q) => <Reveal key={q.q} q={q.q} a={q.a} />)}
      </div>
      <div className="fz-card">
        <SectionTitle title="Commands" />
        {KAFKA_COMMANDS.map((c) => <CodeBlock key={c.label} label={c.label} text={c.text} />)}
      </div>
    </div>
  );
}

export function CodeMapView() {
  return (
    <div className="fz-stack">
      <p className="fz-intro">A Gradle multi-module build (Kotlin DSL), Java 21. Four modules, and the compiler keeps venue code out of the common connector and out of core.</p>
      <div className="fz-modules">
        {CODE_MAP.map((m) => (
          <article key={m.name} className="fz-card fz-module">
            <div className="fz-kicker">Gradle module</div>
            <h3><code>{m.path}</code></h3>
            <p>{m.role}</p>
            {m.packages.map((p) => (
              <div key={p.name} className="fz-package">
                <code className="fz-package-name">{p.name}</code>
                <div className="fz-chips">{p.classes.map((c) => <span key={c} className="fz-chip">{c}</span>)}</div>
              </div>
            ))}
          </article>
        ))}
      </div>
      <div className="fz-card">
        <SectionTitle title="Tests worth naming" sub="228 JUnit 5 tests in 36 classes; AssertJ; Testcontainers for real Kafka and Postgres." />
        <div className="fz-table-wrap">
          <table className="fz-table">
            <thead><tr><th>Class</th><th>Tests</th><th>What it shows</th></tr></thead>
            <tbody>{KEY_TESTS.map((t) => <tr key={t.cls}><td><code>{t.cls}</code></td><td>{t.n}</td><td>{t.proves}</td></tr>)}</tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function NumbersView() {
  return (
    <div className="fz-stack">
      <p className="fz-intro">The numbers worth having to hand, each measured on the live venue or the running system, with the day where it matters.</p>
      <div className="fz-numbers">
        {NUMBERS.map((g) => (
          <section key={g.group} className="fz-card">
            <SectionTitle title={g.group} />
            <div className="fz-number-list">
              {g.rows.map((r) => <div key={r.n + r.what} className="fz-number"><strong>{r.n}</strong><span>{r.what}</span></div>)}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

export function DemoView() {
  const [done, setDone] = useState<number[]>([]);
  return (
    <div className="fz-stack">
      <p className="fz-intro">If they ask you to run it, this is the order that shows the most in the least time. Each step has what to say and the command. Tick them off as you rehearse.</p>
      <ol className="fz-demo">
        {DEMO.map((d, i) => (
          <li key={d.title} className={`fz-card fz-demo-step${done.includes(i) ? " is-done" : ""}`}>
            <div className="fz-demo-head">
              <span className="fz-demo-n">{i + 1}</span>
              <h3>{d.title}</h3>
              <label className="fz-check"><input type="checkbox" checked={done.includes(i)} onChange={() => setDone(done.includes(i) ? done.filter((x) => x !== i) : [...done, i])} /> Rehearsed</label>
            </div>
            <p>{d.say}</p>
            {d.cmd && <CodeBlock text={d.cmd} />}
          </li>
        ))}
      </ol>
    </div>
  );
}
