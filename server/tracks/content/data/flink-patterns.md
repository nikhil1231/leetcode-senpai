---
id: flink-patterns
category: flink
skill: flink
title: Streaming joins, dedup and enrichment patterns
minutes: 18
summary: Most real stream jobs are a handful of patterns. Flink SQL expresses them as queries over dynamic tables that produce append or changelog streams. Joins come in four kinds, chosen by how much state they can afford: regular, interval, temporal and lookup. Deduplication and Top-N use ROW_NUMBER. Enrichment uses broadcast state or async I/O. CEP and MATCH_RECOGNIZE find sequences. Each pattern's state, and whether it emits updates, decides what can sit downstream.
objectives:
  - Explain dynamic tables and the difference between append and changelog (update) streams
  - Choose between regular, interval, temporal and lookup joins by their state and semantics
  - Write deduplication and Top-N with ROW_NUMBER and say what state they keep
  - Use broadcast state, async I/O and pattern matching for enrichment and sequence detection
sources:
  - ['Apache Flink documentation: Joins in continuous queries', 'https://nightlies.apache.org/flink/flink-docs-stable/docs/dev/table/sql/queries/joins/']
  - ['Apache Flink documentation: Dynamic tables', 'https://nightlies.apache.org/flink/flink-docs-stable/docs/dev/table/concepts/dynamic_tables/']
  - ['Apache Flink documentation: Deduplication', 'https://nightlies.apache.org/flink/flink-docs-stable/docs/dev/table/sql/queries/deduplication/']
  - ['Apache Flink documentation: Async I/O', 'https://nightlies.apache.org/flink/flink-docs-stable/docs/dev/datastream/operators/asyncio/']
---

> [!story] A join that ate the cluster
> Ripple's analytics team wrote a Flink SQL job joining `payments` to `refunds` on `payment_id`, to count refunded volume. It was one line of SQL. Three weeks later the TaskManagers had 2 TB of RocksDB state and checkpoints were failing. A regular join keeps every row from both sides forever, in case a matching row turns up one day. Refunds arrive within 120 days, so an interval join with that bound would have kept a fraction of it.

## Dynamic tables and changelogs

Flink SQL treats a stream as a **dynamic table** that changes over time, and a query over it as a **continuous query** whose result is also a dynamic table. What matters is the kind of stream the result is:

- **Append-only**: rows are only added. A filter, a projection, an event-time window aggregate (each window's result is final once emitted), an interval join.
- **Changelog** (updating): rows are inserted, updated and deleted. A non-windowed `GROUP BY` (each new payment updates the merchant's total), a regular join, deduplication keeping the last row.

An updating result needs a sink that understands updates: `upsert-kafka` (a compacted topic keyed by the primary key, with tombstones for deletes), a JDBC table with a primary key, or a lakehouse table that supports upserts. Writing a changelog into a plain append sink fails at planning time, which is better than duplicate rows.

## Four kinds of join

| Join | Matches | State kept | Output |
|---|---|---|---|
| **Regular** `a JOIN b ON ...` | Any rows ever, on both sides | Both sides, forever (unless state TTL) | Updates when either side changes |
| **Interval** `... AND b.ts BETWEEN a.ts AND a.ts + INTERVAL '1' HOUR` | Rows within a time range of each other | Only rows inside the interval; watermarks clear the rest | Append-only |
| **Temporal** `FOR SYSTEM_TIME AS OF a.ts` | Each row to the version of a versioned table at its event time | The latest versions of the versioned table, by key | Append-only |
| **Lookup** `FOR SYSTEM_TIME AS OF a.proc_time` | Each row to an external table queried when it arrives | None (an optional cache) | Append-only |

Rules of thumb:

- Two event streams that relate within a known time: **interval**. Payments and refunds, clicks and purchases, orders and shipments.
- A stream joined to slowly changing reference data in Kafka (CDC of `merchants`, FX rates): **temporal**, so each payment gets the rate that applied when it happened, and the result is repeatable on replay.
- Enriching from a database you can't stream: **lookup**, with a cache and async mode, accepting that the result depends on when it ran.
- **Regular** only with state TTL, or when both sides are small and bounded.

```predict
prompt: A temporal join enriches payments with FX rates from a CDC stream of the rates table. A rate for EUR changes at 10:00:05. A payment with event time 10:00:02 arrives at 10:00:09. Which rate does it get?
choices:
  - The rate in force at 10:00:02, the payment's event time
  - The new rate, because it's the latest one when the payment arrives
  - Neither; the payment is dropped as late
  - Both, as two output rows
answer: 0
reveal: |
  A temporal join keeps the versions of the rates table and picks the one valid at the probe row's event time, waiting for the watermark so it knows the version is settled. A lookup join would query the database at arrival and get the new rate, so a replay could give different results.
```

## Deduplication and Top-N

Both use `ROW_NUMBER()` over a partition, filtered to the first rows:

```
SELECT * FROM (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY event_id ORDER BY proc_time ASC) AS rn
  FROM payments)
WHERE rn = 1
```

- **Keep first** (`ORDER BY` time `ASC`): emits each event id once and is append-only. Its state is one entry per id, so set state TTL to the longest window in which duplicates can appear, say 24 hours, or it grows forever.
- **Keep last** (`DESC`): each later duplicate replaces the previous row, so the output is a changelog.
- **Top-N** (`WHERE rn <= 10` with `PARTITION BY merchant ORDER BY amount DESC`): keeps the current top rows per partition and emits updates as the ranking changes.

## Enrichment and patterns in the DataStream API

- **Broadcast state**: a low-volume stream (fraud rules, feature flags) is broadcast to every parallel instance of an operator, which stores it and applies it to the main keyed stream. Rule changes take effect without a redeploy.
- **Async I/O** (`AsyncDataStream.unorderedWait`): calls an external service for each record without blocking, with many requests in flight per subtask. A synchronous call at 5 ms caps a subtask at 200 records/s; async with 100 in flight does 20,000. Set a timeout and capacity, and choose ordered or unordered output.
- **CEP** and **`MATCH_RECOGNIZE`** find sequences per key: "three failed card authorisations followed by a success within 10 minutes", "a login from a new device then a payout above £1,000". The pattern's state is the partial matches, bounded by its time limit.

```calc
title: State kept by a dedup operator
prompt: A dedup job keeps the first copy of each event id, with state TTL 24 hours. 20,000 unique events arrive per second, and each state entry costs about 60 bytes in RocksDB. Roughly how much state is that, in GB?
answer: 103.68
unit: GB
range: [100, 108]
steps: |
  Ids kept: 20,000 × 86,400 = **1.728 billion**.

  × 60 bytes = 103,680,000,000 bytes, about **104 GB**, spread across the subtasks. Without TTL it would grow by that much every day.
```

```sort
prompt: Which join fits each case?
buckets: ['Interval', 'Temporal', 'Lookup', 'Regular with state TTL']
items:
  - {text: 'Match each refund to its payment; refunds arrive within 120 days', bucket: 0, why: 'Two event streams related within a known time range.'}
  - {text: 'Convert each payment with the FX rate valid at its event time, from a CDC topic of rates', bucket: 1, why: 'A versioned table looked up at event time.'}
  - {text: 'Add each merchant''s risk tier from a database you can only query', bucket: 2, why: 'An external table queried on arrival.'}
  - {text: 'Keep a live view of customers joined to their latest address, both small and changing', bucket: 3, why: 'Both sides update; TTL bounds the state.'}
```

```bug
title: Refunded volume per merchant, in Flink SQL
prompt: Which lines make state grow without bound or produce a stream the sink can't take?
lang: sql
code: |
  CREATE TABLE refunded (merchant STRING, total DECIMAL(18,2))
    WITH ('connector' = 'kafka', 'topic' = 'refunded', 'format' = 'json');
  INSERT INTO refunded
  SELECT p.merchant, SUM(r.amount)
  FROM payments p
  JOIN refunds r ON r.payment_id = p.payment_id
  GROUP BY p.merchant;
bug: [2, 6]
explain: |
  **Line 6** is a regular join, which keeps every payment and refund forever. Refunds come within 120 days, so an interval join bounds the state. **Line 2** declares an append-only Kafka sink, but `GROUP BY` without a window updates each merchant's total, a changelog; the planner rejects it. Use `upsert-kafka` with a primary key.
fix: |
  CREATE TABLE refunded (merchant STRING, total DECIMAL(18,2), PRIMARY KEY (merchant) NOT ENFORCED)
    WITH ('connector' = 'upsert-kafka', 'topic' = 'refunded', 'key.format' = 'json', 'value.format' = 'json');
  INSERT INTO refunded
  SELECT p.merchant, SUM(r.amount)
  FROM payments p
  JOIN refunds r ON r.payment_id = p.payment_id
    AND r.ts BETWEEN p.ts AND p.ts + INTERVAL '120' DAY(3)
  GROUP BY p.merchant;
```

```faded
title: Fill in the pattern facts
prompt: Fill each gap from memory.
text: |
  A non-windowed GROUP BY produces a [[changelog|append-only|broadcast]] stream, which needs an upsert sink.
  An [[interval|regular|lookup]] join keeps only rows within a time bound, cleared by watermarks.
  Dedup with ROW_NUMBER keeping the first row is append-only, and needs [[state TTL|a side output|a savepoint]] to stay bounded.
  [[Async I/O|Broadcast state|A keyBy]] lets one subtask have many external requests in flight.
explain: Changelog versus append, bounded joins, dedup state and async enrichment cover the common pattern questions.
```

```recall
prompt: An interviewer asks, "You need to enrich a payments stream with merchant data and FX rates, deduplicate it, and match refunds to payments. How would you build it in Flink?"
points:
  - Dedup with ROW_NUMBER keep-first on event id, with state TTL matching the duplicate window
  - Temporal join to CDC topics of merchants and FX rates, so each payment gets the version valid at its event time
  - Interval join for refunds within their known time range, not a regular join
  - Know which results are append-only versus changelog, and use upsert sinks for changelogs; async I/O for any external lookup
model: |
  I'd do it in Flink SQL. First dedup on event_id with ROW_NUMBER keeping the first row, append-only, with a 24-hour state TTL because that's how long producer retries can repeat an event. Merchants and FX rates come into Kafka by CDC, so I'd use temporal joins; each payment gets the merchant and rate versions valid at its event time, and a replay gives the same answer. Refunds use an interval join bounded to 120 days, so state is cleared as watermarks pass instead of growing forever like a regular join. The enriched payments are append-only; any running totals per merchant are changelogs, so they go to upsert-kafka or a keyed table. If something can only be looked up in a database, I'd use a lookup join with async mode and a cache.
```

```interview
say: |
  "The refunded-volume job blew up because a regular join keeps both sides forever. Refunds arrive within 120 days of the payment, so an interval join on that bound keeps only what can still match, and watermarks clear the rest. The per-merchant total is a non-windowed aggregate, so it's a changelog and goes to upsert-kafka keyed by merchant. Upstream, payments are deduplicated on event id with a 24-hour TTL, and FX conversion uses a temporal join on the rates CDC topic so it's repeatable. I'd check each operator's state size in the UI after a day to confirm it's flat."
followups:
  - q: When is a lookup join the right choice despite being non-deterministic?
    a: When the reference data lives only in a database or service you can't stream, and using the value current at processing time is acceptable. Cache it and use async mode.
  - q: How do you apply new fraud rules without redeploying?
    a: Publish rules to a topic and broadcast it; each subtask stores rules in broadcast state and applies them to every payment.
  - q: What does a Top-N query emit?
    a: Updates: when a new row enters the top N, the row it displaced is retracted and the new one inserted.
weak: |
  Writes a regular join and a GROUP BY into an append sink without thinking about state or updates.
strong: |
  Append versus changelog with matching sinks, the four joins chosen by state and semantics, ROW_NUMBER dedup with TTL, async I/O and broadcast state, and checking state growth.
```

```questions
- kind: check
  prompt: Why does a regular streaming join need state TTL or bounded inputs?
  choices:
    - text: It keeps every row from both sides, since a match could arrive later
      correct: true
    - text: It drops rows once the watermark passes them, so late matches are lost
      why: That's the interval join's behaviour.
    - text: It queries an external database for each row, which needs a cache
      why: That's a lookup join.
  explanation: Nothing tells it a row can no longer match.
- kind: check
  prompt: A query has GROUP BY merchant with no window. What kind of stream does it produce?
  choices:
    - text: A changelog, as each row updates a merchant's total
      correct: true
    - text: Append-only, one row per merchant whenever its total changes
      why: The total changes as payments arrive.
    - text: Nothing until the input ends and the job stops
      why: Continuous queries emit as they go.
  explanation: Use an upsert sink.
- kind: check
  prompt: Why prefer a temporal join on a CDC topic over a lookup join to a database for FX rates?
  choices:
    - text: Each payment gets the rate valid at its event time, even on replay
      correct: true
    - text: Lookup joins can't be cached, so every row hits the database
      why: They can.
    - text: Temporal joins keep no state at all, so they use less memory
      why: They keep the versions of the versioned table.
  explanation: Lookup joins use whatever the database says at processing time.
- kind: fire
  prompt: Which ROW_NUMBER ordering gives append-only dedup output?
  choices:
    - text: Keep the first row (ORDER BY time ASC, rn = 1)
      correct: true
    - text: Keep the last row (ORDER BY time DESC, rn = 1)
      why: Later duplicates replace earlier rows, a changelog.
    - text: Either; both give append-only output
      why: Keep-last emits updates.
  explanation: The first row never changes once emitted.
- kind: fire
  prompt: A synchronous 5 ms call per record limits a subtask to how many records per second?
  choices:
    - text: '200'
      correct: true
    - text: '5,000'
      why: That would be 0.2 ms per call.
    - text: '20'
      why: That would be 50 ms per call.
  explanation: One call at a time; async I/O removes the limit.
- kind: fire
  prompt: Which sink accepts a changelog stream?
  choices:
    - text: upsert-kafka with a primary key
      correct: true
    - text: The plain kafka connector with JSON format
      why: It's append-only.
    - text: A filesystem sink writing CSV
      why: Also append-only.
  explanation: Updates need a key to overwrite.
- kind: fire
  prompt: What is broadcast state for?
  choices:
    - text: Sending a small stream, like rules, to every parallel instance
      correct: true
    - text: Replicating keyed state to every TaskManager so failover is faster
      why: Checkpoints handle failover.
    - text: Joining two large streams on a shared key without shuffling either
      why: Broadcasting a large stream would copy it everywhere.
  explanation: Rules change without a redeploy.
```
