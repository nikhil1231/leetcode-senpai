// The Postgres schema as Flyway creates it (core/src/main/resources/db/migration V1, V2), with what each table is
// for, who writes it, and the queries that read it.

export interface Column { name: string; type: string; pk?: boolean; nullable?: boolean; note?: string }
export interface Table {
  name: string; kind: "raw" | "derived"; row: string; writer: string; readers: string;
  columns: Column[]; indexes?: string[]; notes: string[]; sql?: { label: string; text: string }[];
}

const venueAccount: Column[] = [
  { name: "venue", type: "text", pk: true, note: "hyperliquid" },
  { name: "account", type: "text", pk: true, note: "the wallet, lower-case 0x…" },
];

export const TABLES: Table[] = [
  {
    name: "fill", kind: "raw", row: "One perp fill as the venue reported it.",
    writer: "ReconstructingFillIngest.insertNew (fills topic), insert … on conflict do nothing",
    readers: "reconstruction (replay a market from a time), the residual (fills between two snapshots), /backfill",
    columns: [
      ...venueAccount,
      { name: "fill_id", type: "text", pk: true, note: "Hyperliquid's tid. Not the hash, which repeats across makers" },
      { name: "margin_account", type: "text", note: "main or the HIP-3 dex (xyz); set by the connector so core never parses coin names" },
      { name: "instrument", type: "text", note: "BTC, xyz:TSLA" },
      { name: "size", type: "numeric", note: "signed: B is +, A is −" },
      { name: "price", type: "numeric" },
      { name: "fee", type: "numeric", note: "negative for a maker rebate" },
      { name: "fee_currency", type: "text", note: "USDC" },
      { name: "realized_pnl", type: "numeric", note: "the venue's closedPnl" },
      { name: "position_before", type: "numeric", nullable: true, note: "startPosition; null for a venue without it" },
      { name: "exchange_time", type: "timestamptz", note: "the venue's time, millisecond precision" },
      { name: "observed_at", type: "timestamptz", note: "when the connector received it" },
      { name: "connector_id", type: "text", note: "hyperliquid-1" },
      { name: "ingested_at", type: "timestamptz", note: "default now(): when core stored it (the Q5 'as of' column)" },
    ],
    indexes: [
      "(venue, account, instrument, exchange_time): replay one market from a time; the first fill held",
      "(venue, account, margin_account, exchange_time): fills in (previous snapshot, this one] for the residual",
    ],
    notes: [
      "Never updated or deleted. A duplicate (redelivery, overlap, a second connector) hits the primary key and is skipped.",
      "A correction that reused a fill id would be dropped too: a limitation, fixed by superseding rows.",
      "Holds every stored fill: about 13,600 to 16,500 for this wallet's window, more over a long run.",
    ],
    sql: [{ label: "Insert", text: "insert into fill (venue, account, margin_account, instrument, fill_id, size, price, fee,\n                  fee_currency, realized_pnl, position_before, exchange_time, observed_at, connector_id)\nvalues (…)\non conflict do nothing" }],
  },
  {
    name: "account_state", kind: "raw", row: "The exchange's account value for one margin account at one instant.",
    writer: "the account-states handler in Core.java via JdbiAccountStateStore, on conflict do nothing",
    readers: "/reported, /checks, drift series, the residual",
    columns: [
      ...venueAccount,
      { name: "margin_account", type: "text", pk: true },
      { name: "exchange_time", type: "timestamptz", pk: true, note: "the dex's own time in the push" },
      { name: "account_value", type: "numeric", note: "marginSummary.accountValue" },
      { name: "observed_at", type: "timestamptz" },
      { name: "connector_id", type: "text" },
    ],
    notes: [
      "About one per margin account every 5 s, so the largest raw table over a long run. Empty margin accounts are published once a run.",
      "Venue history exists only from when the system started watching: no endpoint returns past states.",
    ],
    sql: [{ label: "Latest state per margin account at T", text: "select distinct on (margin_account) *\nfrom account_state\nwhere venue = :venue and account = :account and exchange_time <= :time\norder by margin_account, exchange_time desc" }],
  },
  {
    name: "reported_position", kind: "raw", row: "One position inside a snapshot: the exchange's size, entry price and unrealised PnL.",
    writer: "JdbiAccountStateStore, alongside its account_state",
    readers: "drift (reported size), the residual (Δ unrealised PnL)",
    columns: [
      ...venueAccount,
      { name: "margin_account", type: "text", pk: true },
      { name: "exchange_time", type: "timestamptz", pk: true },
      { name: "instrument", type: "text", pk: true },
      { name: "size", type: "numeric", note: "szi, rounded to 5 dp" },
      { name: "entry_price", type: "numeric", note: "entryPx, displayed to about six significant figures" },
      { name: "unrealized_pnl", type: "numeric" },
    ],
    notes: ["A market missing from a snapshot means flat: the reported-size query left-joins and coalesces to 0, which is why queries take the margin account."],
  },
  {
    name: "cash_flow", kind: "raw", row: "A funding payment or a transfer, per margin account.",
    writer: "the cash-flows handler via JdbiCashFlowStore, on conflict do nothing",
    readers: "the residual",
    columns: [
      ...venueAccount,
      { name: "flow_id", type: "text", pk: true, note: "funding|time|coin or hash|marginAccount|direction" },
      { name: "margin_account", type: "text" },
      { name: "kind", type: "text", note: "FUNDING or TRANSFER" },
      { name: "amount", type: "numeric", note: "signed, into the margin account is +" },
      { name: "instrument", type: "text", nullable: true, note: "set for funding" },
      { name: "exchange_time", type: "timestamptz" },
      { name: "observed_at", type: "timestamptz" },
      { name: "connector_id", type: "text" },
    ],
    notes: ["Nothing checks it for completeness. A missed payment shows only in the residual."],
  },
  {
    name: "watermark", kind: "raw", row: "The latest fills watermark for an account. Latest only, overwritten.",
    writer: "FillsTopicHandler, after the batch's fills; upsert with greatest()",
    readers: "drift classification (break or pending), /watermark, the charts",
    columns: [...venueAccount, { name: "watermark", type: "timestamptz" }],
    notes: [
      "greatest() means it never goes backwards and two connectors' marks resolve to the later one.",
      "One overwritten row: 'the watermark as of D' is not kept, which is one reason the Q5 bitemporal query isn't free.",
    ],
    sql: [{ label: "Advance", text: "insert into watermark (venue, account, watermark)\nvalues (:venue, :account, :watermark)\non conflict (venue, account) do update\nset watermark = greatest(watermark.watermark, excluded.watermark)" }],
  },
  {
    name: "position_point", kind: "derived", row: "The reconstructed position at the end of a millisecond in which the market traded.",
    writer: "ReconstructingFillIngest: replaceFrom(from) deletes points at or after from and inserts the new ones",
    readers: "every position query, drift, the series chart",
    columns: [
      ...venueAccount,
      { name: "instrument", type: "text", pk: true },
      { name: "time", type: "timestamptz", pk: true, note: "end of a traded millisecond" },
      { name: "margin_account", type: "text" },
      { name: "size", type: "numeric" },
    ],
    notes: [
      "A step function: the position at T is the latest point at or before T. One backward scan of the primary key, 0.18 ms on 17,000 fills.",
      "One row per traded millisecond, not per fill: order within a millisecond is unknowable and the end is the same in any order.",
      "No point before the opening: the position there is UNKNOWN, not 0.",
    ],
    sql: [
      { label: "Position at T", text: "select *\nfrom position_point\nwhere venue = :venue and account = :account and instrument = :instrument\n  and time <= :time\norder by time desc\nlimit 1" },
      { label: "Recompute from a time", text: "delete from position_point\nwhere venue = :venue and account = :account and instrument = :instrument\n  and time >= :from;\n-- then insert the replayed points" },
    ],
  },
  {
    name: "position_opening", kind: "derived", row: "Where a market's series starts: the first millisecond whose fills form one chain, and the position just before it.",
    writer: "ReconstructingFillIngest.rebuild",
    readers: "reconstruction (extend or rebuild?), position status (coverage.knownFrom)",
    columns: [
      ...venueAccount,
      { name: "instrument", type: "text", pk: true },
      { name: "anchored_at", type: "timestamptz", note: "that millisecond" },
      { name: "size", type: "numeric", note: "its start (startPosition)" },
    ],
    notes: [
      "Added in V2. Before it, the opening was inferred from the first point, which couldn't tell 'anchored' from 'fell back to 0' and depended on batch boundaries.",
      "Doesn't record where the opening came from (which fill or source): a missing piece of provenance named in question 4.",
    ],
  },
  {
    name: "gap", kind: "derived", row: "A break in the positionBefore chain between two milliseconds.",
    writer: "the chain detector, via ReconstructingFillIngest: delete gaps after the recheck point, insert what it finds",
    readers: "position status (INCOMPLETE), /gaps, the charts",
    columns: [
      ...venueAccount,
      { name: "instrument", type: "text", pk: true },
      { name: "before_time", type: "timestamptz", pk: true, note: "the millisecond whose start disagreed" },
      { name: "after_time", type: "timestamptz", note: "the last millisecond known good" },
      { name: "expected", type: "numeric", note: "where the chain should have started" },
      { name: "reported", type: "numeric", note: "where the venue says it started" },
    ],
    notes: [
      "reported − expected is the net size of what is missing, somewhere in (after_time, before_time).",
      "Replaced, not appended: a recovered fill makes its gap disappear.",
    ],
  },
];

export const SCHEMA_DECISIONS = [
  { what: "Raw versus derived", why: "Raw tables are the source of truth, insert-only. Derived tables are a function of fill and can be dropped and rebuilt by replaying Kafka. A replay of every topic left fill, position_point, position_opening and gap identical." },
  { what: "numeric for every amount", why: "Hyperliquid sends decimal strings. BigDecimal in Java and numeric in Postgres keep them exact; a double would have added the kind of float noise the WLD positions already carry." },
  { what: "timestamptz, three times per event", why: "exchange_time for the venue's clock (what positions use), observed_at for when the connector got it (latency, as-of for snapshots), ingested_at for when core stored it (as-of for fills)." },
  { what: "Every key starts with (venue, account)", why: "Many wallets on many venues in one schema; every query filters by both, so the primary keys double as the main indexes." },
  { what: "No foreign keys", why: "Rows arrive from three independent topics in any order (a reported_position never waits for a fill). Integrity comes from idempotent keyed inserts." },
  { what: "Drift is not a table", why: "Computed at read time from reported_position, position_point and watermark, so a late fill or a moved watermark corrects it immediately." },
];

export const DRIFT_SQL = `-- reported against reconstructed at every snapshot of one market
select r.exchange_time, r.size as reported, p.size as reconstructed, r.size - p.size as drift
from reported_position r
cross join lateral (select size from position_point p
                    where p.venue = r.venue and p.account = r.account and p.instrument = r.instrument
                      and p.time <= r.exchange_time
                    order by p.time desc limit 1) p
where r.instrument = 'BTC'
order by r.exchange_time;`;

export const PSQL_QUERIES: { label: string; text: string }[] = [
  { label: "How many fills, and over what span", text: "select count(*), min(exchange_time), max(exchange_time) from fill;" },
  { label: "Positions now, by market", text: "select distinct on (instrument) instrument, time, size\nfrom position_point\norder by instrument, time desc;" },
  { label: "Every gap found", text: "select instrument, after_time, before_time, expected, reported, reported - expected as missing\nfrom gap order by before_time;" },
  { label: "The watermark and how far behind it is", text: "select watermark, now() - watermark as lag from watermark;" },
  { label: "Markets that can't be reconstructed", text: "select distinct r.instrument\nfrom reported_position r\nwhere not exists (select 1 from position_opening o where o.instrument = r.instrument);" },
  { label: "Fills sharing a millisecond", text: "select exchange_time, instrument, count(*)\nfrom fill group by 1, 2 having count(*) > 1\norder by 3 desc limit 10;" },
  { label: "Ingest latency", text: "select percentile_cont(0.5) within group (order by ingested_at - exchange_time)\nfrom fill where ingested_at > now() - interval '10 minutes';" },
];
