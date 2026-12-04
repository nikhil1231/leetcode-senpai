---
id: design-cdc-lakehouse
category: design
skill: design
title: 'Pipeline design: database changes into a lakehouse'
minutes: 20
summary: '"Replicate our production databases into the lakehouse so analysts can query them within minutes" is the most common data platform design question. The answer is log-based CDC with Debezium into Kafka, a schema registry, and a writer (Flink or a sink connector) that merges changes into Iceberg tables keyed by primary key with merge-on-read, plus a raw change log kept as bronze. The hard parts are the initial snapshot alongside streaming, ordering and deletes, schema changes, small files and compaction, and proving the copy matches the source.'
objectives:
  - Clarify sources, freshness, history needs, scale and who reads the tables
  - Design CDC capture, transport, and an upserting lakehouse writer with a raw change log
  - Handle snapshots, ordering, deletes, schema evolution and small files
  - Verify correctness against the source and roll the pipeline out table by table
sources:
  - ['Debezium documentation: PostgreSQL connector', 'https://debezium.io/documentation/reference/stable/connectors/postgresql.html']
  - ['Apache Iceberg documentation: Flink writes (upsert mode)', 'https://iceberg.apache.org/docs/latest/flink-writes/']
  - ['Netflix Tech Blog: DBLog, a generic change-data-capture framework', 'https://netflixtechblog.com/dblog-a-generic-change-data-capture-framework-69351fb9099b']
---

## 1. Clarify

- **Sources**: 30 Postgres databases behind Ripple's services, about 400 tables. The largest, `payments`, has 2 billion rows and takes 3,000 writes a second at peak.
- **Freshness**: analysts and the finance dashboards want data within about 5 minutes. Nobody needs seconds.
- **History**: analysts want current state ("the payments table"), and audit wants every change ("what did this row look like on 3 November?").
- **Readers**: Trino and Spark over Iceberg, dbt models building silver and gold tables.
- **Constraints**: no load on the primaries beyond reading the WAL; PII columns masked for most readers; deletes in the source must become deletes in the lakehouse (erasure requests).

## 2. Architecture

```arch
title: CDC from Postgres into Iceberg
nodes:
  - {id: pg, label: 'Postgres primaries (logical replication slots)', kind: db, x: 0, y: 1}
  - {id: dbz, label: 'Debezium on Kafka Connect', kind: worker, x: 1, y: 1}
  - {id: sr, label: 'Schema Registry', kind: service, x: 1, y: 0}
  - {id: kafka, label: 'Kafka: one topic per table, keyed by primary key', kind: stream, x: 2, y: 1}
  - {id: flink, label: 'Flink: upsert writer per table group', kind: worker, x: 3, y: 1}
  - {id: bronze, label: 'Bronze: raw change log (Iceberg, append)', kind: storage, x: 3, y: 2}
  - {id: silver, label: 'Mirror tables (Iceberg, merge-on-read)', kind: storage, x: 4, y: 1}
  - {id: maint, label: 'Compaction and snapshot expiry', kind: worker, x: 4, y: 2}
  - {id: trino, label: 'Trino, Spark, dbt', kind: client, x: 5, y: 1}
edges:
  - [pg, dbz, WAL]
  - [dbz, sr, register schemas]
  - [dbz, kafka, change events]
  - [kafka, flink, read_committed]
  - [flink, bronze, every change]
  - [flink, silver, 'upsert by key, commit per checkpoint']
  - [maint, silver, rewrite small files]
  - [silver, trino, queries]
caption: Debezium turns each table's WAL changes into keyed events. Flink writes every change to a bronze change log for audit, and upserts the current row into a mirror table that analysts query.
```

**Capture.** Debezium reads each database's WAL through a logical replication slot and publishes one topic per table, keyed by primary key, with before and after images and the source LSN and transaction id. Deletes produce a delete event and a tombstone. Avro with Schema Registry, `BACKWARD_TRANSITIVE`.

**Transport.** Kafka with replication factor 3, 7 days' retention, enough partitions per hot table for the writer's parallelism. Keying by primary key keeps each row's changes in order.

**Writing.** A Flink job reads the change topics and does two things:

- Appends every change event to a **bronze change log** table, partitioned by day: the audit history and the replay source.
- **Upserts** into a **mirror table** per source table, an Iceberg v2 table with the primary key as identifier field, in upsert mode. Each change becomes an equality delete plus an insert (merge-on-read); deletes become deletes. It commits on every checkpoint, every 2 minutes.

Iceberg Flink upserts work through equality deletes; Kafka Connect's Iceberg sink is a simpler alternative for tables without heavy update rates.

**Maintenance.** Hourly compaction for hot tables rewrites small files and folds in deletes; nightly for the rest. Snapshots expire after 3 days on mirrors (bronze is the long history), and orphan files are removed weekly.

```calc
title: Delete files from upserts
prompt: The payments mirror receives 3,000 updates a second at peak, and each update writes one equality delete row. Flink commits every 2 minutes with 12 writer subtasks, each producing one delete file and one data file per commit. How many files does the table gain per hour?
answer: 720
unit: files
range: [720, 720]
steps: |
  30 commits an hour × 12 subtasks × 2 files = **720 files an hour**, holding about 10.8 million delete rows. Readers must apply every delete file to matching data files, so query time grows with each hour since compaction. That's why hot tables compact hourly.
```

## 3. Correctness

**Initial snapshot with streaming.** A table already has 2 billion rows when capture starts. Debezium's **incremental snapshot** reads the table in primary-key chunks while streaming, and resolves races between a chunk and concurrent changes with watermarks in the stream (the DBLog approach), so no row is missed or rolled back. Snapshot rows and change rows go through the same upsert path.

**Ordering.** Per-key order is preserved by keying topics on the primary key and keeping one writer subtask per key. Changing a table's partition count remaps keys, so it's planned like a migration. The writer orders by source LSN if it ever sees two versions of a key out of order.

**Transactions.** A source transaction touching several tables arrives as events in several topics. Mirrors are eventually consistent across tables; readers who need a cross-table consistent view use the bronze log's transaction ids or query a snapshot after a known LSN.

**Schema changes.** Adding a nullable column flows through: Debezium emits the new schema, the registry accepts it, the writer evolves the Iceberg schema by column id. Dropping or retyping a column is caught by the compatibility check and needs a coordinated change. A renamed column is a drop plus add to CDC, so service teams are asked to avoid renames on replicated tables.

**Deletes and erasure.** Source deletes become Iceberg deletes in the mirror. The bronze change log also holds the deleted values, so erasure requests run a rewrite on bronze for that key, and snapshot expiry then removes the old files. PII columns are masked in the mirror views for most readers.

**Proving it matches.** A nightly reconciliation job compares, per table, row counts and a hash of key columns between a read replica snapshot at a known LSN and the mirror table as of the commit covering that LSN. Mismatches page the owning team.

```sort
prompt: Which part of the design deals with each risk?
buckets: ['Incremental snapshot', 'Primary-key partitioning', 'Schema Registry compatibility', 'Nightly reconciliation']
items:
  - {text: 'A row changes while its chunk of the initial load is being read', bucket: 0, why: 'Watermarks in the stream resolve the race.'}
  - {text: 'Two updates to the same payment are applied in the wrong order', bucket: 1, why: 'One partition and one writer per key keep order.'}
  - {text: 'A service drops a column that dbt models still read', bucket: 2, why: 'The change is rejected before it ships.'}
  - {text: 'A bug in the writer silently skipped some deletes', bucket: 3, why: 'Counts and hashes against the source catch it.'}
```

```incident
title: Monday, the payments mirror is 3 hours behind
start: s0
nodes:
  s0:
    text: 'Analysts report the payments mirror is three hours stale. Kafka lag for the writer is low. Debezium shows the payments connector RUNNING, but the replication slot''s confirmed LSN hasn''t moved since 06:10, and retained WAL is 90 GB and growing. What do you check first?'
    options:
      - {label: 'The connector task''s logs and status for errors, and whether events are reaching the topic', next: s1, quality: good, note: 'The slot not advancing puts the problem at capture.'}
      - {label: 'Restart the Flink writer', next: bad, quality: bad, note: 'Its lag is low; it''s waiting for events.'}
      - {label: 'Drop and recreate the slot to clear the WAL', next: drop, quality: bad, note: 'Loses changes and forces a full re-snapshot.'}
  s1:
    text: 'The task is stuck retrying a record that fails Avro serialisation: a new enum value the registry''s schema doesn''t allow. Errors aren''t tolerated, so the task blocks on that record.'
    options:
      - {label: 'Register the evolved schema (or route the record to the dead-letter topic) and restart the task', next: good, quality: good, note: 'Unblocks capture without losing changes.'}
      - {label: 'Skip ahead by resetting the connector offset to the current LSN', next: drop, quality: bad, note: 'Loses three hours of changes.'}
  bad:
    text: 'The writer restarts and sits idle; nothing new is in Kafka. Meanwhile the WAL keeps growing on the primary.'
    verdict: bad
  drop:
    text: 'The disk pressure is gone, but three hours of payment changes never reached Kafka. The table needs a full incremental re-snapshot and a reconciliation, and analysts saw wrong totals all morning.'
    verdict: bad
  good:
    text: 'The connector resumes from its last confirmed LSN, publishes the backlog in minutes, the slot advances and the WAL is released. Nothing was lost. You add an alert on slot lag in seconds and on connector task errors.'
    verdict: good
debrief: Staleness is located by following the position markers: slot LSN, topic end offsets, writer lag, table commit time. Here capture was stuck on one bad record, and the fix kept the slot's position instead of discarding it.
```

## 4. Rollout

Start with five tables that have clear owners and volume across the range, including `payments`. Run the mirrors alongside the existing nightly dumps for two weeks with the reconciliation job comparing both, then move dashboards across. Onboard the remaining tables in batches through a config file per database, with alerts on slot lag, connector task errors, writer checkpoint failures, commit age per table, and file counts per table. Decommission the nightly dumps once each table's reconciliation has been clean for a month.

```interview
say: |
  "I'd use log-based CDC: Debezium reads each Postgres database's WAL through a replication slot, so there's no query load on the primaries, and publishes one Kafka topic per table keyed by primary key, in Avro with Schema Registry. A Flink job writes every change to a bronze change log for audit and replay, and upserts into an Iceberg mirror table per source table using the primary key, merge-on-read, committing every two minutes; that meets the five-minute freshness. Existing rows come in with Debezium's incremental snapshot, which runs alongside streaming without missing concurrent changes. Hot tables compact hourly, which matters because every upsert writes a delete. Deletes propagate, and erasure rewrites bronze. A nightly job reconciles counts and key hashes against a replica at a known LSN. Operationally the slot is the risk, so slot lag and retained WAL are alerted on, with max_slot_wal_keep_size as the backstop."
followups:
  - q: Why not just run a nightly SELECT * export?
    a: It loads the primaries, can't meet five-minute freshness, misses intermediate changes and deletes unless you diff, and gives no change history for audit.
  - q: Why keep a bronze change log as well as the mirror?
    a: The mirror only has current state. Bronze gives audit history, lets you rebuild a mirror after a bug by replaying, and outlives Kafka's 7-day retention.
  - q: How do you handle a table with no primary key?
    a: Ask the owner to add one. Without a key, updates and deletes can't be matched reliably; as a fallback, append-only into bronze with full row images, and no mirror.
weak: |
  Nightly dumps, or polling by updated_at, into Parquet files overwritten each night. No deletes, no history, no plan for schema changes or verification.
strong: |
  WAL-based CDC with keyed topics and a registry, incremental snapshot, an upserting Iceberg writer plus a bronze change log, merge-on-read with compaction, schema evolution rules, delete and erasure handling, reconciliation against the source, and slot monitoring.
```

```questions
- kind: check
  prompt: Why are the CDC topics keyed by the table's primary key?
  choices:
    - text: All of a row's changes land in one partition, in order
      correct: true
    - text: So the topics can be read without Schema Registry, using the key as the schema
      why: Keys and schemas are separate concerns.
    - text: To spread rows evenly across partitions, whatever order they arrive in
      why: Order per row is the point.
  explanation: Per-key ordering comes from partitioning by key.
- kind: check
  prompt: Why does the design keep a bronze change log in addition to the mirror tables?
  choices:
    - text: It holds every change for audit, and replays beyond Kafka's retention
      correct: true
    - text: Mirror tables can't be queried by Trino while Flink is writing to them
      why: They can.
    - text: Iceberg can't store current state, only a history of appended changes
      why: The mirror is exactly that.
  explanation: Current state and history serve different readers.
- kind: check
  prompt: Why do hot mirror tables need hourly compaction?
  choices:
    - text: Each upsert adds an equality delete that every reader must apply
      correct: true
    - text: Iceberg can't hold more than an hour of snapshots on a table with deletes
      why: Retention is configurable.
    - text: Compaction is what makes the latest changes visible to readers at all
      why: Commits make them visible.
  explanation: Merge-on-read shifts cost to readers until compaction.
- kind: check
  prompt: How does an incremental snapshot avoid missing changes that happen while a chunk is being read?
  choices:
    - text: Watermarks in the stream let concurrent changes override the chunk's rows
      correct: true
    - text: It locks the table during each chunk so no rows can change mid-read
      why: That would load the primary.
    - text: It skips rows changed during the snapshot and re-reads them in a final pass
      why: That would lose them.
  explanation: The DBLog watermark approach resolves the race.
- kind: fire
  prompt: What's the main operational risk to the source databases in this design?
  choices:
    - text: A stalled slot keeping WAL until the disk fills
      correct: true
    - text: Debezium's snapshot queries locking the busiest tables
      why: Streaming reads the WAL, not the tables.
    - text: Kafka writing offsets back into a table in Postgres
      why: Data flows one way.
  explanation: Alert on slot lag and retained WAL.
- kind: fire
  prompt: How is the mirror proved to match the source?
  choices:
    - text: Counts and key hashes against a replica at a known LSN
      correct: true
    - text: By checking that the writer's Kafka lag is zero every night
      why: Low lag doesn't prove the data is right.
    - text: By counting completed Flink checkpoints against Kafka offsets
      why: Checkpoints say nothing about content.
  explanation: Reconcile against the source of truth.
- kind: fire
  prompt: A service renames a column on a replicated table. What does CDC see?
  choices:
    - text: A dropped column and a new one, breaking the old name's readers
      correct: true
    - text: A rename, which Iceberg applies automatically downstream by column id
      why: The WAL schema change looks like drop plus add.
    - text: Nothing, until the next snapshot rereads the whole table
      why: Schema changes flow with the next event.
  explanation: Avoid renames on replicated tables.
```
