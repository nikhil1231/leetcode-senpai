---
id: batch-vs-stream
category: spark
skill: spark
title: Choosing batch, streaming or both
minutes: 15
summary: Streaming gives fresher results at a higher cost in complexity, operations and money; batch is simpler, cheaper per byte and easy to rerun. The Lambda architecture ran both and reconciled them; Kappa keeps one streaming path and replays the log to recompute. Micro-batching and incremental processing sit in between. Most modern platforms stream raw data into a lakehouse and build layered tables from it (bronze, silver, gold), choosing per table how fresh it needs to be.
objectives:
  - Compare batch and streaming on latency, cost, correctness and operations
  - Explain the Lambda and Kappa architectures and why Kappa became common
  - Describe micro-batching, incremental processing and streaming into a lakehouse
  - Choose the freshness per dataset and design a medallion layout
sources:
  - ['Jay Kreps, Questioning the Lambda architecture (2014)', 'https://www.oreilly.com/radar/questioning-the-lambda-architecture/']
  - ['Akidau et al., The Dataflow model (VLDB 2015)', 'https://research.google/pubs/the-dataflow-model-a-practical-approach-to-balancing-correctness-latency-and-cost-in-massive-scale-unbounded-out-of-order-data-processing/']
  - ['Apache Spark documentation: Structured Streaming programming guide', 'https://spark.apache.org/docs/latest/streaming/index.html']
---

> [!story] Real-time for a report read on Mondays
> A Ripple team built a Flink pipeline to keep merchant revenue up to date within seconds: three jobs, a Kafka cluster's worth of topics, on-call for both. Six months later someone checked the dashboard's usage: finance opened it on Monday mornings and at month end. A nightly Spark job would have given the same answers for a fraction of the cost and none of the pages at 3am. Meanwhile, the fraud team, who did need seconds, were still on an hourly batch.

## What each costs

| | Batch | Streaming |
|---|---|---|
| Freshness | Minutes to a day | Seconds |
| Cost | Compute runs only when scheduled; cheap per byte | Always-on resources, sized for peak |
| Correctness | Sees complete inputs; reruns are trivial | Must handle late and out-of-order data with watermarks; reruns mean replaying |
| Operations | A failed run retries; nobody pages at 3am for a delayed report | State, checkpoints, rebalances, lag alerts, on-call |
| Changing logic | Rerun history with the new code | Replay the log, or migrate state with savepoints |

Ask what decision the data drives and how fast that decision has to be. Fraud scoring, alerts on payments, live inventory, and user-facing features need seconds. Finance reporting, model training data and most analytics don't.

## Lambda and Kappa

The **Lambda architecture** ran a batch layer (complete, correct, slow) and a speed layer (approximate, fast) side by side, and merged their results in a serving layer. It works, but the same logic is written twice, in two frameworks, and the two disagree in subtle ways.

The **Kappa architecture** (Jay Kreps, 2014) keeps one streaming path. To recompute, after a bug fix or a logic change, start a new version of the job reading the log from the beginning (or from a long-retention topic or the lakehouse), let it catch up, then switch readers to its output. That relies on the log keeping enough history, and on the streaming engine handling event time correctly so a replay gives the same answer as live processing.

The Dataflow model, behind Apache Beam and much of Flink's design, framed it as one question: **batch is a bounded stream**. The same event-time logic should give the same answer on either.

```predict
prompt: A Kappa pipeline's enrichment logic had a bug for three weeks. Kafka keeps 7 days; the raw events are also in the lakehouse's bronze table. How do you recompute the three weeks?
choices:
  - Run the fixed job over bronze for the three weeks, then switch to Kafka
  - Replay Kafka from the earliest offset, which recovers all three weeks of events
  - It can't be recomputed in a Kappa architecture
  - Rerun the old job once for each of the three weeks
answer: 0
reveal: |
  Kafka only has 7 days. The lakehouse has everything, so the same job runs in bounded mode over the bronze table (Flink and Spark can read Iceberg or Delta as a source) and hands off to the live stream. That's why many platforms land raw events in the lakehouse first: it's the long-term replay log.
```

## In between: micro-batches and incremental processing

Not everything is either nightly or sub-second:

- **Micro-batching**: Spark Structured Streaming runs the query as a sequence of small batches (a trigger every few seconds or minutes), with checkpointed offsets and state. Latency of seconds to minutes, batch-like operations.
- **Scheduled incremental**: a job every 5–15 minutes processes only new data since the last run: Iceberg incremental reads, Delta change data feed, dbt incremental models. Often the sweet spot for "fresh-ish" dashboards.
- **Streaming into the lakehouse**: Flink or Spark write continuously to Iceberg or Delta tables, committing every checkpoint. Each commit adds files, so frequent commits mean many small files, and compaction becomes a permanent companion job.

```calc
title: Small files from a streaming writer
prompt: A Flink job writes to an Iceberg table with 32 parallel writers, committing on every checkpoint, once a minute. Each commit, each writer produces one file. How many data files does the table gain per day before compaction?
answer: 46080
unit: files
range: [46080, 46080]
steps: |
  32 files per commit × 60 commits an hour × 24 hours = **46,080 files a day**, each small. Without compaction, a month gives 1.4 million files. Longer checkpoint intervals, fewer writers (a rebalance by partition before the sink) and a scheduled compaction job keep it in check.
```

## The medallion layout

A common lakehouse structure, whatever the engine:

- **Bronze**: raw events and CDC, as received, append-only, kept long. The replay log.
- **Silver**: cleaned, deduplicated, typed, joined to reference data. One row per real entity or event.
- **Gold**: business-level aggregates and features: daily revenue, merchant risk features, dashboard tables.

Freshness is chosen per table. Bronze is often streamed. Silver might stream for the tables fraud needs and run incrementally every 15 minutes for the rest. Gold is mostly batch.

```arch
title: One platform, freshness chosen per table
nodes:
  - {id: apps, label: 'Services and Postgres (CDC)', kind: service, x: 0, y: 1}
  - {id: kafka, label: 'Kafka', kind: queue, x: 1, y: 1}
  - {id: flink, label: 'Flink: dedup, enrich, fraud features', kind: service, x: 2, y: 0}
  - {id: bronze, label: 'Bronze (Iceberg, streamed)', kind: storage, x: 2, y: 2}
  - {id: online, label: 'Online feature store', kind: db, x: 3, y: 0}
  - {id: spark, label: 'Spark and dbt, scheduled', kind: service, x: 3, y: 2}
  - {id: gold, label: 'Silver and gold tables', kind: storage, x: 4, y: 2}
edges:
  - [apps, kafka, events and CDC]
  - [kafka, flink, seconds]
  - [kafka, bronze, 'sink, every minute']
  - [flink, online, features]
  - [bronze, spark, incremental reads]
  - [spark, gold, 'every 15 min or nightly']
caption: The fraud path streams end to end because its decisions take seconds. Everything else lands in bronze and is built by scheduled jobs, which are cheaper and easy to rerun.
```

```sort
prompt: Batch or streaming for each?
buckets: ['Streaming', 'Scheduled batch or incremental']
items:
  - {text: 'Blocking a card payment that matches a fraud pattern', bucket: 0, why: 'The decision is made within the payment request.'}
  - {text: 'Monthly merchant statements', bucket: 1, why: 'Complete data for a closed period matters more than speed.'}
  - {text: 'Training data for next week''s model retrain', bucket: 1, why: 'Hours of freshness are plenty.'}
  - {text: 'Alerting a merchant that payouts have failed', bucket: 0, why: 'They need to act quickly.'}
  - {text: 'A finance dashboard opened on Monday mornings', bucket: 1, why: 'Nightly data is fresh enough.'}
```

```faded
title: Fill in the architecture facts
prompt: Fill each gap from memory.
text: |
  The [[Lambda|Kappa|Medallion]] architecture runs a batch layer and a speed layer side by side.
  Kappa recomputes by [[replaying the log through a new job version|running a nightly batch|merging two outputs]].
  In the medallion layout, raw events land in [[bronze|silver|gold]].
  Committing a streaming sink every minute with many writers creates many [[small files|snapshots to merge|partitions]].
explain: Lambda versus Kappa, how Kappa recomputes, the medallion layers and the small-files cost of streaming sinks.
```

```recall
prompt: An interviewer asks, "When would you choose streaming over batch for a pipeline?"
points:
  - Choose by how fast the decision driven by the data must be, not by preference; streaming costs more in money, complexity and on-call
  - Lambda runs both and duplicates logic; Kappa keeps one streaming path and replays the log, which needs long retention and correct event-time handling
  - Micro-batch and scheduled incremental processing cover the middle ground
  - In a lakehouse, land raw data in bronze (often streamed) and choose freshness per table downstream; streaming sinks need compaction
model: |
  I'd start from the decision the data drives. If it's made within seconds, like blocking a fraudulent payment or alerting on failed payouts, it needs streaming. If it's a report, a statement or training data, a scheduled job is cheaper, simpler to operate and trivial to rerun. Streaming brings always-on cost, state and checkpoints, late data handling and on-call. I'd avoid Lambda's two codebases; with event-time processing the same job can run over a bounded history or the live stream, which is Kappa, as long as the history is kept, usually in the lakehouse rather than Kafka. In between, micro-batches or 15-minute incremental jobs are often the right answer. So: raw events streamed into bronze, streaming only for the few paths that need seconds, and scheduled builds for silver and gold, with compaction for the streamed tables.
```

```interview
say: |
  "I'd decide per dataset. The fraud features need to be seconds fresh because they're used inside a payment request, so that path is Flink from Kafka to the online feature store. Everything else lands in an Iceberg bronze table, streamed every minute with compaction, and is built into silver and gold by Spark and dbt on schedules that match their readers: 15 minutes for the operations dashboard, nightly for finance. When logic changes, the streaming job is rerun over bronze in bounded mode and then switched over, so we never maintain two versions of the same logic."
followups:
  - q: Why not stream everything to keep one architecture?
    a: It costs more to run and operate, and most consumers don't need it. Streaming jobs need state management, checkpoints and on-call; a nightly job that fails just retries.
  - q: What makes a Kappa replay give the same answer as live processing?
    a: Event-time windows and watermarks, deterministic joins (temporal rather than lookup), and idempotent or transactional sinks.
  - q: How fresh is a micro-batch pipeline?
    a: Seconds to minutes, depending on the trigger interval and how long each batch takes.
weak: |
  "Streaming is always better because it's real-time." No cost, operational or correctness trade-off.
strong: |
  Freshness tied to decisions, the cost table, Lambda versus Kappa and what replay requires, micro-batch and incremental options, and a medallion layout with per-table freshness.
```

```questions
- kind: check
  prompt: What's the main drawback of the Lambda architecture?
  choices:
    - text: The same logic lives in two code bases, which drift apart
      correct: true
    - text: It can't produce real-time results, only nightly ones
      why: Its speed layer does.
    - text: It can't recompute history once the raw events have been processed
      why: The batch layer does exactly that.
  explanation: Kappa removes the second codebase.
- kind: check
  prompt: How does a Kappa architecture recompute results after a logic change?
  choices:
    - text: A new job version replays history, then readers switch to it
      correct: true
    - text: A nightly batch job overwrites the stream's results with corrected ones
      why: That's Lambda.
    - text: It can't; once processed, the history is lost
      why: Replay is the whole idea.
  explanation: It relies on keeping the history somewhere replayable.
- kind: check
  prompt: Which dataset most clearly needs streaming?
  choices:
    - text: Fraud features used to authorise a card payment
      correct: true
    - text: Monthly merchant statements sent on the first of the month
      why: Completeness matters more than speed.
    - text: A weekly product analytics report for the leadership team
      why: A daily batch is fresh enough.
  explanation: The decision happens in seconds.
- kind: fire
  prompt: In the medallion layout, which layer holds raw events as received?
  choices:
    - text: Bronze
      correct: true
    - text: Silver
      why: Silver is cleaned and deduplicated.
    - text: Gold
      why: Gold is aggregated for business use.
  explanation: Bronze is the replay log.
- kind: fire
  prompt: How does Spark Structured Streaming process data by default?
  choices:
    - text: As micro-batches, with offsets and state checkpointed
      correct: true
    - text: One record at a time, with no state kept between records
      why: It keeps state and processes in batches.
    - text: Only once a day, when the trigger fires at midnight
      why: Triggers run continuously or every few seconds.
  explanation: Latency of seconds to minutes.
- kind: fire
  prompt: What does a streaming sink committing every minute to a lakehouse table require alongside it?
  choices:
    - text: Regular compaction of the small files
      correct: true
    - text: Disabling snapshots so commits don't pile up
      why: Snapshots are how commits work.
    - text: A Lambda batch layer that recomputes each day
      why: Compaction is enough.
  explanation: Each commit adds small files.
```
