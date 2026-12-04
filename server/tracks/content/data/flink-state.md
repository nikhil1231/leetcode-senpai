---
id: flink-state
category: flink
skill: flink
title: State, checkpoints and exactly-once in Flink
minutes: 18
summary: Flink operators keep state per key, held on the heap or in RocksDB on local disk. Checkpoints snapshot all of it consistently by sending barriers through the stream, and recovery restores the last checkpoint and rewinds the sources. Big state needs incremental checkpoints, and slow or backpressured inputs need unaligned ones. Savepoints let you upgrade and rescale. Exactly-once output to Kafka or files works through two-phase-commit sinks, which only publish data when a checkpoint completes.
objectives:
  - Describe keyed state, the heap and RocksDB backends, and state TTL
  - Explain checkpoint barriers, alignment and recovery
  - Choose incremental and unaligned checkpoints and tune the checkpoint interval
  - Explain savepoints, rescaling and two-phase-commit sinks
sources:
  - ['Apache Flink documentation: Stateful stream processing', 'https://nightlies.apache.org/flink/flink-docs-stable/docs/concepts/stateful-stream-processing/']
  - ['Apache Flink documentation: Checkpointing under backpressure', 'https://nightlies.apache.org/flink/flink-docs-stable/docs/ops/state/checkpointing_under_backpressure/']
  - ['Apache Flink documentation: State backends', 'https://nightlies.apache.org/flink/flink-docs-stable/docs/ops/state/state_backends/']
  - ['Carbone et al., Lightweight asynchronous snapshots for distributed dataflows (2015)', 'https://arxiv.org/abs/1506.08603']
---

> [!story] The checkpoint that never finished
> Ripple's fraud features job keeps 400 GB of per-card history in RocksDB. After a busy week its checkpoints, every minute, started taking eleven minutes and then timing out at ten. Each failed checkpoint left the job with an older and older recovery point, and the transactional Kafka sink couldn't commit, so downstream consumers saw no new features for 40 minutes. Turning on incremental checkpoints took each one from 400 GB to about 30 GB uploaded.

## Keyed state

Inside a keyed operator, state is scoped to the current key: `ValueState`, `ListState`, `MapState`, plus reducing and aggregating variants. You read and write it as if there were one value; Flink keeps one per key, in the key group that owns the key.

Where it lives is the **state backend**:

- **HashMap** (heap): state as Java objects in the TaskManager's heap. Fastest, but limited by memory, and big heaps mean long GC pauses.
- **RocksDB** (embedded): state serialised in RocksDB on local disk, with a memory cache. Holds state far larger than memory, at the cost of serialising on every access. The usual choice above a few GB per TaskManager. It uses memory outside the JVM heap, which matters on Kubernetes (the platform area).

State that's never cleared grows forever. **State TTL** (`StateTtlConfig`) expires entries a set time after they were written or read. Flink SQL has `table.exec.state.ttl` for joins and aggregations.

## Checkpoints

A **checkpoint** is a consistent snapshot of every operator's state plus the source positions (the Kafka offsets), written to durable storage such as S3. Flink takes it without stopping the job, using the asynchronous barrier snapshot algorithm (Chandy-Lamport style):

1. The JobManager tells the sources to start checkpoint *n*. Each records its offsets and sends a **barrier** down the stream, in line with the records.
2. An operator with several inputs waits until barrier *n* has arrived on **every** input, processing records from the inputs whose barrier hasn't come yet, and buffering the ones from inputs that have. This is **alignment**.
3. Once aligned, it snapshots its state (asynchronously, so processing continues) and forwards the barrier.
4. When every sink has acknowledged, the checkpoint is **complete**.

On failure, Flink restores every operator from the last complete checkpoint and rewinds the sources to its offsets. Each record's effect on state is counted once: **exactly-once state**. Output to external systems is a separate question, covered below.

## Big state and slow barriers

Two things make checkpoints slow:

- **Lots of state.** A full snapshot uploads all of it each time. **Incremental checkpoints** with RocksDB upload only the new SST files since the last checkpoint, often a small fraction.
- **Slow barriers.** Under backpressure, barriers queue behind full buffers, and alignment waits for the slowest input. **Unaligned checkpoints** let barriers overtake buffered records; the in-flight records are stored as part of the checkpoint instead. Checkpoint time stops depending on backpressure, at the cost of bigger checkpoints and more I/O. `execution.checkpointing.aligned-checkpoint-timeout` uses aligned checkpoints until alignment takes too long, then switches.

The **interval** is a trade-off: frequent checkpoints mean less to replay after a failure and, for transactional sinks, fresher output; each one costs I/O. Set `min-pause-between-checkpoints` so a slow checkpoint doesn't start the next immediately.

```sim
name: checkpoints
title: Checkpoint a large stateful job
intro: 'A job keeps keyed state in RocksDB and uploads checkpoints at 400 MB/s. The timeout is 10 minutes. Change the interval, state size, the barrier delay from backpressure, and the checkpoint modes, and see how long checkpoints take and how fresh transactional output can be.'
challenges:
  - {text: 'Make checkpoints time out with full snapshots of big state', metric: failed, op: '==', value: 1, and: [{metric: incremental, op: '==', value: 0}]}
  - {text: 'With barriers delayed 5 minutes or more by backpressure, keep checkpoints under 2 minutes', metric: duration, op: '<', value: 120, and: [{metric: skew, op: '>=', value: 300}]}
  - {text: 'Make transactional output visible within 90 seconds', metric: visibility, op: '<=', value: 90}
takeaway: |
  Incremental checkpoints make cost follow the rate of change, not the state size. Unaligned checkpoints make duration independent of backpressure. With a two-phase-commit sink, output appears only when a checkpoint completes, so the interval plus the duration is the output's delay.
```

## Savepoints and rescaling

A **savepoint** is a checkpoint you trigger and own: it's in a portable format, and Flink never deletes it. Use one to upgrade the job's code, change Flink versions, or change parallelism: stop with a savepoint, start the new version from it. State is redistributed by key group, so new parallelism must not exceed max parallelism.

For state to map across code changes, give every stateful operator a stable **uid** (`.uid("card-history")`). Without one, Flink derives an id from the graph, and changing the graph breaks the mapping.

```predict
prompt: A team adds a filter step before the window operator and redeploys from a savepoint. The window operators have no uid set. What happens?
choices:
  - The window state can't be matched to the new graph, so the restore fails
  - The state is restored by matching each operator's name and position
  - Flink rebuilds the window state by replaying Kafka from the beginning
  - Nothing, because savepoints are independent of the graph
answer: 0
reveal: |
  Operator ids are generated from the graph structure when no uid is set, so adding a step changes them. The restore fails, or with --allowNonRestoredState it starts with empty state for those operators. Always set uid on stateful operators.
```

## Exactly-once output

Exactly-once state isn't exactly-once output. After a restore, the job reprocesses records since the checkpoint, and a sink that already wrote their results writes them again. Two ways out:

- **Idempotent sinks**: upserts by key. Replays overwrite.
- **Two-phase-commit sinks**: the sink writes into a pending transaction (a Kafka transaction, or files in a staging location). When the checkpoint completes, the JobManager notifies every sink, and they commit. On failure, uncommitted transactions are aborted. The Kafka sink with `DeliveryGuarantee.EXACTLY_ONCE` and the FileSink work this way.

The cost: output only appears on checkpoint completion. With a 60-second interval, downstream `read_committed` consumers see data up to a minute old, plus the checkpoint's duration. The Kafka transaction timeout must also be longer than the longest checkpoint plus restart time, or the broker aborts transactions Flink still intends to commit.

```calc
title: How much to replay after a failure
prompt: A job checkpoints every 2 minutes, each checkpoint taking about 20 seconds. Input is 50,000 events/s. On average, how many events are reprocessed after a failure? (Assume failures happen at a random point between checkpoints, so on average half an interval plus the checkpoint duration after the last completed one.)
answer: 4000000
unit: events
range: [3900000, 4100000]
steps: |
  Average time since the last completed checkpoint: 60 + 20 = **80 seconds**.

  80 × 50,000 = **4,000,000 events** reprocessed, on top of the time to restore state. Shorter intervals reduce this at the cost of more checkpoint I/O.
```

```sort
prompt: Which setting addresses each problem?
buckets: ['Incremental checkpoints', 'Unaligned checkpoints', 'State TTL', 'Operator uid']
items:
  - {text: 'Checkpoints upload 400 GB every minute although only 5% of it changes', bucket: 0, why: 'Only new RocksDB files are uploaded.'}
  - {text: 'Checkpoints take 15 minutes only when the job is backpressured', bucket: 1, why: 'Barriers overtake buffered records.'}
  - {text: 'A dedup operator''s state grows every day and never shrinks', bucket: 2, why: 'Old keys expire.'}
  - {text: 'A redeploy from a savepoint can''t find the window''s state', bucket: 3, why: 'Stable ids map state across graph changes.'}
```

```bug
title: Checkpoint configuration for the fraud job
prompt: Which lines cause failed checkpoints, lost state or stalled output?
lang: yaml
code: |
  state.backend.type: hashmap
  execution.checkpointing.interval: 10s
  execution.checkpointing.timeout: 10min
  execution.checkpointing.min-pause: 0
  state.backend.incremental: true
  # Kafka sink: EXACTLY_ONCE, transaction.timeout.ms = 60000
bug: [1, 4, 6]
explain: |
  **Line 1**: 400 GB of state can't live on the heap, and incremental checkpoints (line 5) only apply to RocksDB. **Line 4**: with no pause, a slow checkpoint is followed at once by the next, so the job spends its life checkpointing. **Line 6**: a 60-second Kafka transaction timeout is shorter than a checkpoint that may take up to 10 minutes, so the broker aborts transactions before Flink commits them, losing output.
fix: |
  state.backend.type: rocksdb
  execution.checkpointing.interval: 60s
  execution.checkpointing.timeout: 10min
  execution.checkpointing.min-pause: 30s
  state.backend.incremental: true
  # Kafka sink: EXACTLY_ONCE, transaction.timeout.ms = 900000 (broker max raised to match)
```

```faded
title: Fill in the state facts
prompt: Fill each gap from memory.
text: |
  State larger than memory belongs in the [[RocksDB|HashMap|JobManager]] backend.
  A multi-input operator waiting for a barrier on every input is doing [[alignment|compaction|rescaling]].
  [[Unaligned|Incremental|Retained]] checkpoints store in-flight records so barriers can overtake them.
  A two-phase-commit sink commits when the [[checkpoint completes|record is written|job stops]].
explain: Backends, alignment, the two checkpoint modes and when transactional sinks publish are the core of state questions.
```

```recall
prompt: An interviewer asks, "How does Flink give exactly-once results after a failure, and what do you do when checkpoints get slow?"
points:
  - Barriers flow with the data; operators align and snapshot state; sources record offsets; a checkpoint is complete when every sink acknowledges
  - Recovery restores the last checkpoint and rewinds sources, so state is exactly once
  - Output needs idempotent sinks or two-phase-commit sinks that commit on checkpoint completion, which adds latency
  - Slow checkpoints: incremental for big state, unaligned for backpressure, min pause, and a transaction timeout longer than the worst checkpoint
model: |
  Flink injects barriers at the sources, which record their Kafka offsets. Barriers flow with the records; an operator with several inputs aligns them, snapshots its state asynchronously and forwards the barrier, and the checkpoint is complete when every sink has acknowledged. After a failure it restores every operator's state from the last complete checkpoint and rewinds the sources, so each record affects state once. For output, I'd use an idempotent upsert sink or a two-phase-commit sink like the Kafka sink in exactly-once mode, which only commits when the checkpoint completes, so output lags by the interval. When checkpoints slow down, I'd look at state size and backpressure: incremental RocksDB checkpoints for big state, unaligned checkpoints when barriers are stuck behind full buffers, a min pause between checkpoints, and a Kafka transaction timeout longer than the worst checkpoint.
```

```interview
say: |
  "The fraud job keeps 400 GB of per-card state, so it runs on RocksDB with incremental checkpoints every minute; each one uploads only the files changed since the last, tens of GB rather than 400. If backpressure during spikes delays barriers, unaligned checkpoints keep duration flat. Features go to Kafka through the exactly-once sink, which commits on checkpoint completion, so they're visible about a minute after the event; the transaction timeout is set well above our worst checkpoint plus restart time. Every stateful operator has a uid and the job has an explicit max parallelism, so we can upgrade and rescale from savepoints."
followups:
  - q: Why not checkpoint every second for fresher output?
    a: Each checkpoint costs I/O and coordination, and with RocksDB even incremental ones create files to upload. If freshness matters that much, use an idempotent upsert sink, which doesn't wait for checkpoints.
  - q: What's the difference between a checkpoint and a savepoint?
    a: Checkpoints are automatic, for recovery, owned by Flink and may be in a backend-specific format. Savepoints are triggered by you, portable, and kept until you delete them, for upgrades and rescaling.
  - q: What happens to state when you rescale from 8 to 12 subtasks?
    a: Key groups are reassigned in ranges to the 12 subtasks, and each loads the key groups it now owns from the savepoint.
weak: |
  "Flink checkpoints so it's exactly-once." Can't explain barriers, thinks external output is automatically exactly once, and has no answer for slow checkpoints.
strong: |
  Backends and TTL, barriers and alignment, recovery, incremental and unaligned checkpoints, savepoints with uids and rescaling, and two-phase-commit sinks with their latency and timeout.
```

```questions
- kind: check
  prompt: What does a Flink checkpoint contain?
  choices:
    - text: Every operator's state and the source offsets, at one consistent point
      correct: true
    - text: Every record processed since the last checkpoint, so they can be replayed
      why: Records are replayed from Kafka, not stored (except in-flight ones for unaligned checkpoints).
    - text: The job's code, configuration and the job graph's current layout
      why: Those come from the deployment.
  explanation: State and offsets together make recovery consistent.
- kind: check
  prompt: A job's checkpoints are slow only when it's backpressured. What helps most?
  choices:
    - text: Unaligned checkpoints
      correct: true
    - text: Incremental checkpoints
      why: They help when state is big, not when barriers are stuck behind buffers.
    - text: A shorter checkpoint interval
      why: More frequent checkpoints won't make each one faster.
  explanation: Barriers can overtake buffered records.
- kind: check
  prompt: With the Kafka sink in exactly-once mode and a 60 s checkpoint interval, when do read_committed consumers see output?
  choices:
    - text: When the checkpoint covering it completes, up to a minute later
      correct: true
    - text: Immediately, as each record is written into the open Kafka transaction
      why: The records are in an open transaction until the checkpoint completes.
    - text: Only when the job stops or takes a savepoint
      why: Transactions commit at every checkpoint.
  explanation: Two-phase commit trades latency for exactly-once output.
- kind: check
  prompt: Why set a uid on every stateful operator?
  choices:
    - text: So savepoint state maps to the right operator after graph changes
      correct: true
    - text: So the operator can be scaled independently of the rest of the job
      why: Parallelism is set separately.
    - text: So its state is stored in RocksDB rather than on the heap
      why: The backend is chosen in configuration.
  explanation: Generated ids change when the graph does.
- kind: fire
  prompt: When should you choose RocksDB over the HashMap backend?
  choices:
    - text: When state is larger than fits comfortably in memory
      correct: true
    - text: When you need the lowest per-access latency
      why: HashMap is faster per access.
    - text: When you don't need checkpoints and accept losing state on failure
      why: Both backends checkpoint.
  explanation: RocksDB trades speed for capacity.
- kind: fire
  prompt: What do incremental checkpoints upload?
  choices:
    - text: The RocksDB files created since the last checkpoint
      correct: true
    - text: Only the keys that changed, written as a changelog of puts and deletes
      why: That's the separate changelog backend, not incremental RocksDB checkpoints.
    - text: A full copy every other checkpoint, and nothing in between
      why: They're always incremental after the first.
  explanation: Cost follows the rate of change.
- kind: fire
  prompt: What does state TTL do?
  choices:
    - text: Expires state entries a set time after they were last written
      correct: true
    - text: Limits how long a checkpoint can take before it's declared failed
      why: That's the checkpoint timeout.
    - text: Deletes old savepoints and checkpoints from object storage
      why: Savepoints are kept until you delete them.
  explanation: It stops state growing forever.
```
