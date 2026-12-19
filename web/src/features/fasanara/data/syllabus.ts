// What to study for the final round, most important first. `id` is what the saved confidence is keyed on, so it never
// changes once used, whatever happens to the title or the order. `view` is the study page that covers the topic.
export interface Topic { id: string; topic: string; subtopics: string; view?: string }
export interface Tier { name: string; note: string; topics: Topic[] }

const t = (id: string, topic: string, subtopics: string, view?: string): Topic => ({ id, topic, subtopics, view });

export const SYLLABUS: Tier[] = [
  { name: "Must know", note: "Be able to explain each of these without notes.", topics: [
    t("what-it-does", "What the system does", "one wallet’s perps, backfill, live, positions at time T, reconcile", "overview"),
    t("data-flow", "The path of one fill", "REST and WebSocket, connector, Kafka, core, Postgres, API", "flows"),
    t("components", "Main components", "events, common connector, Hyperliquid connector, core, charts", "architecture"),
    t("domain-terms", "Domain terms", "fill, position, perp, long and short, snapshot, reconciliation, funding"),
    t("rebuilding-positions", "Rebuilding positions from fills", "startPosition, chain, opening, gaps, unknown", "algorithms"),
    t("reconciliation", "Reconciliation", "exchange size vs ours, drift, pending vs break", "algorithms"),
    t("restart-recovery", "Restarts and recovery", "empty database, resume, backfill overlap, stored once", "flows"),
    t("design-decisions", "Main design decisions and why", "Kafka, Postgres, raw vs derived tables, venue-neutral events", "decisions"),
    t("design-questions", "The five design questions", "12 hours down, two sites, 100 wallets, proof, late fill", "questions"),
    t("ai-use", "How you used AI", "Claude wrote the code, how you checked it, five worst mistakes", "pitfalls"),
  ] },
  { name: "Should know", note: "The details a walkthrough is likely to go into.", topics: [
    t("ordering-duplicates", "Ordering and duplicates", "tid, shared milliseconds, fill identity, insert once", "data"),
    t("reconnects-gaps", "Reconnects and gaps", "silence timeout, backoff, stream before REST, lost fills", "flows"),
    t("watermark", "The watermark", "what it claims, when it moves, safety margin, limits", "algorithms"),
    t("locking-transactions", "Transactions and per-market locking", "advisory lock, one transaction, recompute from earliest, late fills", "decisions"),
    t("kafka-delivery", "Kafka delivery", "topics, keys, partitions, acks=all, commit after write", "kafka"),
    t("postgres-schema", "Postgres schema", "tables, primary keys, indexes, position at time T", "data"),
    t("drift-rules", "How it decides something is wrong", "snapshot time, watermark, position statuses, checks", "algorithms"),
    t("account-residual", "Account value residual", "PnL, fees, funding, transfers, closedPnl rounding", "algorithms"),
    t("failures", "Crashes and outages", "core crash, Kafka down, Postgres down, bad record, health", "flows"),
    t("rest-api", "REST API", "positions, checks, series, gaps, residuals, backfill"),
    t("code-map", "Finding your way round the code", "connector loop, ingest loop, fill ingest, position query", "code"),
    t("demo", "Running it live", "compose up, health, charts, break something, config", "demo"),
  ] },
  { name: "Good to know", note: "Likely follow-ups once the system is clear.", topics: [
    t("limitations", "Known limitations and cuts", "fill window, unknown positions, stuck record, what’s next", "limits"),
    t("testing", "Testing", "unit, Testcontainers, batch splits, racing workers, what’s untested", "code"),
    t("scaling", "Scaling", "bursts, recompute cost, partitions, two datacentres", "questions"),
    t("more-venues", "More venues and wallets", "no startPosition, sequence numbers, rate limits, interfaces", "questions"),
    t("operations", "Operations and monitoring", "health, alerts, logs, replay, single-host deployment", "flows"),
    t("rate-limits", "REST paging and rate limits", "2,000 a page, request weight, sliding window, errors"),
    t("measured-numbers", "Measured numbers", "fill counts, backfill time, query time, residual size", "numbers"),
    t("fasanara-context", "What Fasanara Digital does", "delta-neutral, 15+ venues, 24/7, why positions matter"),
  ] },
  { name: "If there’s time", note: "Background beyond the take-home.", topics: [
    t("middle-office", "Real-time accounting", "realised and unrealised PnL, cost basis, funding, fees"),
    t("risk-collateral", "Risk and collateral", "margin accounts, liquidation, moving collateral, exposure across venues"),
    t("java-internals", "Java internals", "virtual threads, memory model, volatile, BigDecimal, sealed types"),
    t("kafka-internals", "Kafka internals", "rebalances, in-sync replicas, idempotent producer, compaction"),
    t("postgres-internals", "Postgres internals", "MVCC, isolation levels, query plans, TimescaleDB"),
    t("as-of-history", "History as it was believed", "bitemporal tables, replay by ingest time, corrections", "questions"),
  ] },
];
