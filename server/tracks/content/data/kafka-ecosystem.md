---
id: kafka-ecosystem
category: kafka
skill: kafka
title: Connect, CDC, schemas and running Kafka
minutes: 18
summary: Most data reaches Kafka through Kafka Connect, and most database data through change data capture (CDC) with Debezium, which reads the database's own replication log. Schema Registry keeps producers and consumers agreeing on record formats as they change. Kafka Streams, Flink and ksqlDB all process streams, with different trade-offs. Running Kafka well means mirroring between clusters, moving partitions safely, and sizing for retention and throughput.
objectives:
  - Describe Kafka Connect's workers, connectors, tasks, transforms and dead-letter queues
  - Explain log-based CDC with Debezium, including snapshots and the risk of a stalled replication slot
  - Choose Schema Registry compatibility modes and explain the wire format
  - Compare Kafka Streams, Flink and ksqlDB, and describe MirrorMaker 2 and partition reassignment
sources:
  - ['Apache Kafka documentation: Kafka Connect', 'https://kafka.apache.org/documentation/#connect']
  - ['Debezium documentation: PostgreSQL connector', 'https://debezium.io/documentation/reference/stable/connectors/postgresql.html']
  - ['Confluent documentation: Schema evolution and compatibility', 'https://docs.confluent.io/platform/current/schema-registry/fundamentals/schema-evolution.html']
  - ['KIP-382: MirrorMaker 2.0', 'https://cwiki.apache.org/confluence/display/KAFKA/KIP-382%3A+MirrorMaker+2.0']
---

> [!story] The disk that filled on a Saturday
> Ripple streamed its Postgres `payments` table into Kafka with Debezium. On a Friday evening someone paused the connector to change its config and went home. Postgres kept every write-ahead log segment the connector hadn't confirmed. By Saturday afternoon the database disk was at 97% and payments were about to stop. Nothing about Kafka was broken; a paused reader of the database's log was holding the log hostage.

This lesson builds on the System Design lessons on event streams and on encoding and schema evolution.

## Kafka Connect

**Kafka Connect** runs integrations as configuration rather than code. A **source connector** reads from a system (a database, S3, an API) into Kafka; a **sink connector** writes from Kafka to a system (S3, Snowflake, Elasticsearch, a database).

- **Workers** are the JVM processes. In distributed mode they form a group, like consumers, and share the work. Config, offsets and status live in three internal Kafka topics, so workers are stateless and replaceable.
- A **connector** is one configured integration. It splits its work into **tasks** (`tasks.max`), which are what actually run on workers. A sink's tasks are a consumer group, so tasks beyond the partition count do nothing.
- **Single message transforms (SMTs)** do small per-record changes in flight: rename a field, route to a topic, mask a value. Anything needing joins or state belongs in a stream processor.
- **Converters** turn records to and from bytes: JSON, Avro or Protobuf with Schema Registry.
- **Errors**: `errors.tolerance=all` with `errors.deadletterqueue.topic.name` sends records that fail conversion or transformation to a dead-letter topic with headers saying why, instead of stopping the task. Without it, one bad record stops the connector.

## Change data capture with Debezium

Copying a table by polling `SELECT ... WHERE updated_at > ?` misses deletes, misses rows changed twice between polls, and loads the database. **Log-based CDC** reads the database's own replication stream instead: the Postgres write-ahead log through a **logical replication slot**, the MySQL binlog, the SQL Server change tables. Every insert, update and delete arrives, in commit order, with before and after values.

Debezium's Postgres connector:

1. Takes an initial **snapshot** of the tables (or an incremental one, in chunks, while streaming), so the topic starts with every existing row.
2. Streams changes from the slot, one topic per table, keyed by the primary key. A delete is an event followed by a **tombstone**, so a compacted topic drops the row.
3. Records its position (the log sequence number) in Connect's offsets, and confirms it back to Postgres.

The slot is the risk. Postgres keeps every WAL segment a slot hasn't confirmed, so a stopped or slow connector makes the database's disk grow without limit. Monitor the slot's retained WAL, set `max_slot_wal_keep_size` as a backstop (Postgres 13+), and have a heartbeat (`heartbeat.interval.ms`) so quiet tables don't hold the slot back either.

```incident
title: Saturday, the payments database disk at 97%
start: s0
nodes:
  s0:
    text: 'Postgres disk is at 97% and climbing 2% an hour. pg_replication_slots shows the Debezium slot inactive with 380 GB of retained WAL. The connector was paused yesterday evening. What do you do first?'
    options:
      - {label: 'Resume the connector so it reads and confirms the WAL', next: s1, quality: good, note: 'It fixes the cause without losing anything, if it can catch up in time.'}
      - {label: 'Drop the replication slot to free the disk', next: drop, quality: ok, note: 'It saves the database, at the price of a re-snapshot.'}
      - {label: 'Delete old WAL files from pg_wal by hand', next: bad, quality: bad, note: 'Postgres still needs them.'}
  s1:
    text: 'The connector resumes and reads at about 60 GB an hour, but the disk will fill in about an hour and a half.'
    options:
      - {label: 'Add disk to the database volume now while the connector catches up', next: good, quality: good, note: 'Buys the hours the catch-up needs.'}
      - {label: 'Wait and watch', next: drop, quality: bad, note: 'The arithmetic says it fills first.'}
  drop:
    text: 'The disk is saved. The slot is gone, so the connector has no position; changes from the gap are lost to the stream, and the connector must take a new snapshot of every table, which takes six hours and republishes every row.'
    verdict: ok
  bad:
    text: 'Postgres crashes on restart because WAL it needs for recovery is missing. Payments are down until the database is restored from backup.'
    verdict: bad
  good:
    text: 'The volume grows, the connector catches up overnight, the slot releases the WAL, and nothing is lost or re-snapshotted. On Monday you add an alert on retained WAL and set max_slot_wal_keep_size.'
    verdict: good
debrief: A replication slot is a promise from the database to keep its log until the reader confirms it. Watch the retained size, cap it with max_slot_wal_keep_size, and never leave a CDC connector paused without someone watching the slot.
```

## Schemas and Schema Registry

Producers and consumers deploy separately, so the record format has to change without breaking either. **Schema Registry** stores versions of a schema (Avro, Protobuf or JSON Schema) per **subject**, usually `<topic>-value`. A producer registers or looks up its schema and writes the bytes with a small header: **a magic byte 0 and a 4-byte schema id**, then the encoded record. A consumer reads the id and fetches that exact schema to decode.

On registration, the registry checks the new schema against the old ones by the subject's **compatibility mode**:

| Mode | New schema can read | So upgrade first | Allowed |
|---|---|---|---|
| `BACKWARD` (default) | data written with the previous schema | consumers | delete fields, add optional fields with defaults |
| `FORWARD` | (old schema can read new data) | producers | add fields, delete optional fields |
| `FULL` | both directions | either | add or delete optional fields with defaults |

The `_TRANSITIVE` variants check against every earlier version, not just the last, which matters when consumers may replay old data from a long-retention topic.

```sim
name: encoding
title: Encoding the same record three ways
intro: Encode one payment event as JSON, Protocol Buffers and Avro, then change the schema and see which readers still work.
```

## Streams, Flink or ksqlDB

Three ways to process what's in Kafka:

- **Kafka Streams** is a library in your service. Its state lives in local RocksDB backed by changelog topics in Kafka; it scales by running more instances, up to the input partition count. No cluster to run, but it only reads and writes Kafka.
- **Apache Flink** is a cluster framework with its own scheduler, checkpoints to object storage, event-time windows, and connectors to many systems. More to operate, more capable at scale (the next area).
- **ksqlDB** runs SQL over Kafka Streams. Good for simple filters, joins and aggregations; limited when logic grows.

A reasonable rule: Streams for per-service stream logic whose input and output are Kafka; Flink for platform-level pipelines, big state, many sources and sinks, or SQL over streams at scale.

## Running Kafka across clusters

- **MirrorMaker 2** is built on Connect. It copies topics between clusters (renaming them `source.topic` by default), syncs topic configs, and translates consumer group offsets with checkpoints, so consumers can fail over to the other cluster near where they were. Offsets aren't identical across clusters, which is why translation exists.
- **Partition reassignment** moves replicas between brokers, for a new broker or to balance load. It copies whole partitions, so throttle it (`leader.replication.throttled.rate`) or it competes with production traffic. **Cruise Control** plans and runs rebalances from broker metrics.
- **Tiered storage** (KIP-405, production-ready in 3.9) keeps recent segments on broker disks and older ones in object storage, so long retention doesn't mean huge disks, and adding brokers doesn't mean copying all of history.

```calc
title: Disk for a week of retention
prompt: A cluster takes 80 MB/s of producer traffic (after compression), with replication factor 3 and 7 days of retention. You want disks no more than 60% full. How many terabytes of disk does the cluster need in total? (1 TB = 1,000,000 MB)
answer: 241.92
unit: TB
range: [235, 250]
steps: |
  One copy of a week: 80 × 86,400 × 7 = **48,384,000 MB**, about 48.4 TB.

  Three replicas: **145.2 TB**. At 60% full: 145.2 / 0.6 = **241.9 TB**, so about 242 TB across the cluster, or 20 TB per broker on 12 brokers. Tiered storage would keep only a day or two of that on brokers.
```

```order
prompt: Put a Debezium-to-lakehouse pipeline for the payments table in data-flow order.
items:
  - Postgres writes the change to its write-ahead log
  - The logical replication slot hands the change to the Debezium source task
  - The converter registers the schema and serialises the record with its schema id
  - The record lands in the payments.public.payments topic, keyed by primary key
  - A sink connector or Flink job reads it and writes to the lakehouse table
explain: |
  CDC starts in the database's own log, which is why it sees every change in commit order. The schema id goes into the bytes before they reach Kafka, so every reader downstream can decode them.
```

```sort
prompt: Which tool fits each job?
buckets: ['Kafka Connect', 'Debezium', 'Schema Registry', 'MirrorMaker 2']
items:
  - {text: 'Land every topic in S3 as Parquet without writing code', bucket: 0, why: 'A sink connector does this from config.'}
  - {text: 'Capture every update and delete from a Postgres table, in commit order', bucket: 1, why: 'It reads the WAL through a replication slot.'}
  - {text: 'Stop a producer deploying a change that would break existing consumers', bucket: 2, why: 'Compatibility checks run on registration.'}
  - {text: 'Keep a standby cluster in another region with translated consumer offsets', bucket: 3, why: 'It replicates topics and checkpoints offsets.'}
```

```faded
title: Fill in the ecosystem facts
prompt: Fill each gap from memory.
text: |
  A connector's work is split into [[tasks|workers|converters]], which run on workers.
  Postgres keeps WAL that a [[replication slot|consumer group|checkpoint]] hasn't confirmed.
  The registry's default compatibility mode is [[BACKWARD|FORWARD|FULL]], so you upgrade [[consumers|producers|brokers]] first.
  The Confluent wire format starts with a magic byte and a [[4-byte schema id|full copy of the schema|topic name]].
explain: Tasks, slots, compatibility and the wire format are what ecosystem questions reach for.
```

```recall
prompt: An interviewer asks, "How would you get changes from our Postgres database into Kafka reliably, and keep the format from breaking consumers?"
points:
  - Log-based CDC with Debezium on Kafka Connect, reading the WAL through a logical replication slot, with an initial snapshot
  - Topics per table keyed by primary key; deletes become tombstones so compaction works
  - Monitor retained WAL on the slot, cap it with max_slot_wal_keep_size, and use heartbeats
  - Avro or Protobuf with Schema Registry, BACKWARD (or BACKWARD_TRANSITIVE) compatibility, and a dead-letter topic for bad records
model: |
  I'd use Debezium on Kafka Connect, which reads Postgres's write-ahead log through a logical replication slot, so it sees every insert, update and delete in commit order without querying the tables. It snapshots existing rows first, then streams changes into one topic per table, keyed by primary key, with tombstones after deletes so those topics can be compacted. The main operational risk is the slot: Postgres keeps WAL until the connector confirms it, so I'd alert on retained WAL and set max_slot_wal_keep_size. For formats, Avro or Protobuf with Schema Registry, where each record carries a schema id and the registry rejects changes that break the compatibility mode, BACKWARD_TRANSITIVE if consumers replay old data. Bad records go to a dead-letter topic instead of stopping the connector.
```

```interview
say: |
  "For the payments table I'd use Debezium on Kafka Connect rather than polling, because it reads the WAL, catches deletes and every intermediate update, and doesn't load the database with queries. Each table gets a topic keyed by primary key, compacted, so a new consumer can rebuild current state. Records are Avro with Schema Registry under BACKWARD_TRANSITIVE compatibility, since the topic is long-lived and replayed. I'd run three Connect workers so a task moves if one dies, send failing records to a dead-letter topic, and alert on the replication slot's retained WAL with max_slot_wal_keep_size as the last line of defence, because a paused connector can fill the database disk."
followups:
  - q: What happens if the slot is dropped?
    a: The connector loses its position. Changes in the gap aren't in the stream, so it must re-snapshot, republishing every row, and consumers must tolerate that.
  - q: Kafka Streams or Flink for enriching these events?
    a: Streams if it's one service's logic with Kafka in and out and modest state. Flink if it's shared platform work with large state, many sinks, or SQL users.
  - q: How do consumers fail over to the other region with MirrorMaker 2?
    a: MM2 checkpoints translated offsets per group; on failover, consumers start from the translated offsets in the target cluster, reading the renamed topics.
weak: |
  "Poll the table every minute and publish JSON." Misses deletes and intermediate updates, and has no plan for format changes.
strong: |
  WAL-based CDC with snapshot and keys, tombstones and compaction, the slot retention risk and its guard, Schema Registry compatibility with the wire format, and dead-letter handling.
```

```questions
- kind: check
  prompt: Why does a paused Debezium connector threaten the Postgres database?
  choices:
    - text: Postgres keeps all WAL the slot hasn't confirmed, filling the disk
      correct: true
    - text: Debezium locks the tables it's capturing while paused
      why: Streaming takes no table locks.
    - text: The snapshot restarts and reads every captured table again each hour
      why: Pausing doesn't trigger snapshots.
  explanation: The slot holds the log until the reader confirms it.
- kind: check
  prompt: Under BACKWARD compatibility, which do you upgrade first, and why?
  choices:
    - text: Consumers, because the new schema must read data in the old one
      correct: true
    - text: Producers, because consumers can always read data written with newer schemas
      why: That's FORWARD.
    - text: Either, because both directions are checked
      why: That's FULL.
  explanation: BACKWARD means new readers handle old data.
- kind: check
  prompt: What's the advantage of log-based CDC over polling with updated_at?
  choices:
    - text: It sees deletes and every change, in commit order, with no queries
      correct: true
    - text: It needs no permissions on the database
      why: It needs replication permissions.
    - text: It guarantees exactly-once delivery to every sink connector downstream
      why: Delivery downstream is a separate concern.
  explanation: The WAL records everything that committed.
- kind: fire
  prompt: What does a Confluent-serialised Avro record start with?
  choices:
    - text: A magic byte and a 4-byte schema id
      correct: true
    - text: The full Avro schema as JSON
      why: That's the Avro file format, not the Kafka wire format.
    - text: The topic name and partition it was written to
      why: Those aren't in the record bytes.
  explanation: Consumers look up the schema by id.
- kind: fire
  prompt: Where does Kafka Connect in distributed mode keep connector configs and offsets?
  choices:
    - text: In internal Kafka topics
      correct: true
    - text: On the worker's local disk
      why: That's standalone mode.
    - text: In ZooKeeper
      why: Connect never used ZooKeeper for this.
  explanation: That's what makes workers replaceable.
- kind: fire
  prompt: What does MirrorMaker 2 do that plain topic copying doesn't?
  choices:
    - text: Translates group offsets so consumers fail over near their position
      correct: true
    - text: Keeps every record's offset identical in both clusters
      why: Offsets differ; that's why translation is needed.
    - text: Makes both clusters writable for the same topic with no conflicts
      why: It replicates; it doesn't merge writes.
  explanation: Checkpoints map source offsets to target offsets.
- kind: fire
  prompt: A Kafka Streams app keeps its state where?
  choices:
    - text: In local RocksDB, backed by changelog topics
      correct: true
    - text: In an external database that each instance has to be given
      why: It brings its own local store.
    - text: In object storage checkpoints taken every minute
      why: That's Flink's approach.
  explanation: Changelogs let another instance rebuild the store.
```
