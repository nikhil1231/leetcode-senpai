---
id: kafka-exactly-once
category: kafka
skill: kafka
title: Transactions and exactly-once
minutes: 18
summary: Kafka's exactly-once means that in a read-process-write loop from Kafka to Kafka, each input's effect appears in the output once, even across crashes. It's built from the idempotent producer, transactions that write output records and input offsets together, and read_committed consumers that skip aborted records. A transactional.id fences off a zombie instance. The guarantee stops at Kafka's edge; writing to a database needs an idempotent write or a sink that takes part in the transaction.
objectives:
  - Explain how producer ids, epochs and sequence numbers remove duplicates
  - Walk through a Kafka transaction, including offsets, markers and the last stable offset
  - Explain zombie fencing with transactional.id
  - Say where exactly-once ends and how to extend it to external sinks
sources:
  - ['KIP-98: Exactly once delivery and transactional messaging', 'https://cwiki.apache.org/confluence/display/KAFKA/KIP-98+-+Exactly+Once+Delivery+and+Transactional+Messaging']
  - ['KIP-447: Producer scalability for exactly once semantics', 'https://cwiki.apache.org/confluence/display/KAFKA/KIP-447%3A+Producer+scalability+for+exactly+once+semantics']
  - ['Apache Kafka documentation: Semantics', 'https://kafka.apache.org/documentation/#semantics']
---

> [!story] Fees charged twice
> Ripple's fee service reads `payments`, computes the fee, and writes to `fees`. It committed its input offsets after producing. During a broker upgrade one instance crashed between producing a batch of fees and committing, restarted from the old offset, and produced the same 2,300 fees again. A downstream job charged merchants for both. The fix wasn't more retries; it was writing the fees and the input offsets in one Kafka transaction.

## Three kinds of duplicate

A read-process-write job has three places a record can be duplicated:

1. **Producer retries.** The broker wrote a batch but the acknowledgement was lost. The idempotent producer fixes this (the producers lesson).
2. **Reprocessing after a crash.** The job produced output, crashed before committing the input offset, and redid the input. Idempotence doesn't help: the restarted job is a new producer session.
3. **External effects.** The job wrote to a database, sent an email or called an API. Kafka can't undo or deduplicate any of that.

Kafka transactions solve the second, for jobs whose input and output are both Kafka.

## How a transaction works

A transactional producer has a **`transactional.id`**, a stable name for "this logical instance of the job", for example `fees-7`. Under it:

1. `initTransactions()` registers with the **transaction coordinator** (a broker, chosen by hashing the id onto the internal `__transaction_state` topic). The coordinator bumps the producer's **epoch** and finishes or aborts anything the previous holder of this id left open.
2. `beginTransaction()`, then the job produces output records as normal. The coordinator records which partitions the transaction has touched.
3. `sendOffsetsToTransaction(offsets, groupMetadata)` adds the consumer's input offsets to the same transaction. They're written to `__consumer_offsets` as part of it.
4. `commitTransaction()`: the coordinator writes "prepare commit" to its log, then writes a **commit marker** into every partition the transaction touched, including the offsets partition. `abortTransaction()` writes abort markers instead.

Output records and the input offset commit become visible together, or not at all. A crash before the commit means the transaction is aborted, the offsets weren't committed, and the reprocessed output is the only copy that commits.

```timeline
title: A crash in the middle of a transaction
lanes: [Fee job, Coordinator, 'fees topic', 'Consumer (read_committed)']
state: {committedInput: '1000', visibleFees: '0'}
steps:
  - {lane: Fee job, to: Coordinator, text: 'beginTransaction, then produce fees for payments 1000 to 1099'}
  - {lane: Fee job, to: fees topic, text: '100 fee records appended, not yet committed'}
  - {lane: Fee job, to: Fee job, text: 'Crashes before sendOffsetsToTransaction and commit'}
  - {lane: Fee job, to: Coordinator, text: 'Restarts with the same transactional.id; initTransactions bumps the epoch and aborts the open transaction'}
  - {lane: Coordinator, to: fees topic, text: 'Abort marker written after the 100 records'}
  - {lane: Fee job, to: fees topic, text: 'Reprocesses 1000 to 1099 in a new transaction and commits it with offset 1100', set: {committedInput: '1100', visibleFees: '100'}}
  - {lane: fees topic, to: 'Consumer (read_committed)', text: 'Delivers the second 100 fees and skips the aborted ones'}
find:
  prompt: Which step stops the first 100 fee records ever being read by a read_committed consumer?
  answer: 4
  explain: |
    The aborted records stay in the log; nothing deletes them. The abort marker is what tells a read_committed consumer to skip them. A read_uncommitted consumer would still see both copies, which is why every downstream reader must use read_committed.
```

## What readers see

Consumers choose with `isolation.level`:

- **`read_uncommitted`** (the default): every record, including ones from transactions that were later aborted or are still open.
- **`read_committed`**: only committed records. The broker serves up to the **last stable offset (LSO)**, the first offset of the oldest open transaction. A transaction left open holds every read_committed consumer on that partition behind it, which is why `transaction.timeout.ms` (1 minute by default) aborts transactions that stay open too long.

Turn it on for every consumer downstream of a transactional producer. It's the setting people forget.

```sim
name: eos
title: Make a consume-transform-produce job exactly once
intro: 'A job reads order events and produces results. Choose a fault and the protections, and count the duplicates that readers or the database end up with.'
challenges:
  - {text: 'With a crash and no transactions, see the reprocessed results duplicated', metric: dups, op: '>', value: 0, and: [{metric: crash, op: '==', value: 1}, {metric: tx, op: '==', value: 0}]}
  - {text: 'Survive the crash with no duplicates for readers, even though the aborted records stay in the log', metric: dups, op: '==', value: 0, and: [{metric: crash, op: '==', value: 1}, {metric: logDups, op: '>', value: 0}]}
  - {text: 'Get zero duplicates when the job writes to Postgres instead of Kafka', metric: dups, op: '==', value: 0, and: [{metric: db, op: '==', value: 1}, {metric: crash, op: '==', value: 1}]}
takeaway: |
  The idempotent producer handles retries. Transactions handle crashes, but only together with read_committed readers, because aborted records stay in the log. Once the output is a database, Kafka's guarantee is gone and the write itself must be idempotent.
```

## Fencing zombies

A **zombie** is an instance everyone thinks is dead that is still running: a long GC pause, a network partition, a pod that wasn't killed. If it wakes up and commits a transaction, its output doubles the replacement's.

`initTransactions()` from the new instance bumped the epoch for that `transactional.id`. When the zombie tries to produce or commit with the old epoch, the brokers reject it with `ProducerFencedException`. That's why the `transactional.id` must be stable per logical instance, not random per process start.

Before Kafka 2.5, each input partition needed its own transactional producer for fencing to work, which meant thousands of producers in big jobs. **KIP-447** (`exactly_once_v2`) fences using the consumer group's generation as well, so one producer per instance is enough. Kafka Streams uses it with `processing.guarantee=exactly_once_v2`.

```predict
prompt: A Kafka Streams app reads from Kafka with exactly_once_v2 and writes each result to a Postgres table with plain INSERTs. A crash happens after an insert but before the transaction commits. What happens?
choices:
  - The row is inserted again when the input is reprocessed
  - Kafka rolls back the Postgres insert when it aborts the transaction
  - The insert is skipped because the input offset is marked processed
  - Streams buffers database writes until the Kafka transaction commits
answer: 0
reveal: |
  Kafka transactions cover Kafka partitions and offsets only. The insert already committed in Postgres, the Kafka transaction aborted, and reprocessing inserts again. Use an upsert keyed on the event id, store the Kafka offset in the same Postgres transaction as the row and seek to it on start, or use a sink that commits in two phases (Flink's two-phase-commit sinks, the state lesson).
```

## Exactly-once beyond Kafka

At the edge, the options are:

- **Idempotent writes**: upsert on a natural key or the event id. The simplest and most common.
- **Offsets with the data**: store the consumed offset in the same database transaction as the result, and on start seek to the stored offset instead of using Kafka's committed one. Kafka Connect's JDBC and many sinks work like this.
- **Two-phase commit sinks**: pre-commit to the external system and finalise only when the job's checkpoint completes (Flink's `TwoPhaseCommitSinkFunction` pattern, Kafka sink with transactions).

Effects that can't be repeated or rolled back, like an email or a card charge, need an idempotency key the receiving system honours.

```sort
prompt: Which mechanism prevents each duplicate?
buckets: ['Idempotent producer', 'Transactions and read_committed', 'transactional.id fencing', 'Idempotent write at the sink']
items:
  - {text: 'A batch is retried after its acknowledgement was lost', bucket: 0, why: 'Sequence numbers let the broker drop the repeat.'}
  - {text: 'The job crashes after producing output but before committing its input offsets', bucket: 1, why: 'Output and offsets commit together or the output is aborted.'}
  - {text: 'An instance frozen in a GC pause wakes and tries to commit after its replacement started', bucket: 2, why: 'Its epoch is old, so the brokers reject it.'}
  - {text: 'A Streams app writes rows to Postgres and reprocesses after a crash', bucket: 3, why: 'Postgres is outside the Kafka transaction.'}
```

```bug
title: A transactional fee job
prompt: Which lines break exactly-once?
lang: java
code: |
  props.put("transactional.id", "fees-" + UUID.randomUUID());
  producer.initTransactions();
  while (true) {
      var records = consumer.poll(Duration.ofMillis(200));
      producer.beginTransaction();
      for (var r : records) producer.send(feeFor(r));
      producer.commitTransaction();
      consumer.commitSync();
  }
  // downstream: props.put("isolation.level", "read_uncommitted");
bug: [1, 7, 8, 10]
explain: |
  **Line 1**: a random id per start means a restarted instance can't fence its zombie predecessor. **Lines 7 and 8**: the input offsets are committed outside the transaction, after it, so a crash between them reprocesses committed output. They belong in `sendOffsetsToTransaction` before the commit. **Line 10**: downstream readers see aborted records.
fix: |
  props.put("transactional.id", "fees-" + instanceNumber);   // stable per logical instance
  producer.initTransactions();
  while (true) {
      var records = consumer.poll(Duration.ofMillis(200));
      producer.beginTransaction();
      for (var r : records) producer.send(feeFor(r));
      producer.sendOffsetsToTransaction(nextOffsets(records), consumer.groupMetadata());
      producer.commitTransaction();
  }
  // downstream: props.put("isolation.level", "read_committed");
```

```faded
title: Fill in the transaction facts
prompt: Fill each gap from memory.
text: |
  Input offsets join a transaction through [[sendOffsetsToTransaction|commitSync|seekToEnd]].
  A read_committed consumer reads up to the [[last stable offset|high watermark|log start offset]].
  A restarted instance with the same transactional.id gets a new [[epoch|partition|group id]], which fences the old one.
  Aborted records [[stay in the log behind an abort marker|are deleted by the coordinator|are moved to a dead-letter topic]].
explain: Offsets in the transaction, the LSO, epoch fencing and markers are the four moving parts.
```

```recall
prompt: An interviewer asks, "Does Kafka really give exactly-once? Explain what it covers and what it doesn't."
points:
  - The idempotent producer removes retry duplicates using producer ids and sequence numbers
  - Transactions write output records and input offsets atomically; commit or abort markers decide visibility
  - Readers must use read_committed; a stable transactional.id fences zombies by epoch
  - It covers Kafka-to-Kafka only; external sinks need idempotent writes, offsets stored with the data, or two-phase commit
model: |
  Exactly-once in Kafka means the effect of each input record shows up once in the output, for a job that reads from and writes to Kafka. The idempotent producer removes retry duplicates using a producer id and per-partition sequence numbers. Transactions cover crashes: the job writes its output and its input offsets in one transaction, and commit or abort markers decide whether all of it becomes visible. Readers need read_committed, which serves up to the last stable offset and skips aborted records. A stable transactional.id per instance lets the coordinator bump the epoch on restart, so a zombie's late commit is rejected. It stops at Kafka: a database or an API call isn't in the transaction, so there I'd use an upsert on the event id, store offsets with the data, or a two-phase-commit sink.
```

```interview
say: |
  "The fee job reads payments and writes fees, both in Kafka, so it can be exactly once. I'd give each instance a stable transactional.id, and in each loop begin a transaction, produce the fees, add the input offsets with sendOffsetsToTransaction, and commit. A crash aborts the open transaction, so the redone fees are the only committed copy, and a zombie with an old epoch gets fenced. Every downstream consumer reads with read_committed. The merchant-charging job that writes to the billing database is outside that guarantee, so its writes are upserts keyed on the fee id. The cost is a little latency per commit, so I'd commit every few hundred milliseconds rather than per record."
followups:
  - q: What does a long-open transaction do to readers?
    a: read_committed consumers can't read past its first offset, the LSO, so every partition it touched stalls for them until it commits, aborts or hits transaction.timeout.ms.
  - q: Why isn't the idempotent producer alone enough?
    a: It deduplicates retries within one producer session. A crash and restart is a new session that reprocesses input and writes output again.
  - q: What did KIP-447 change?
    a: Fencing also uses the consumer group generation, so one transactional producer per instance is enough, instead of one per input partition.
weak: |
  "Turn on exactly-once and duplicates can't happen." No mention of read_committed, offsets in the transaction, or the database boundary.
strong: |
  The three kinds of duplicate, the transaction steps with offsets and markers, read_committed and the LSO, epoch fencing, and how to extend the guarantee to an external sink.
```

```questions
- kind: check
  prompt: In a Kafka read-process-write job, what makes the output and the input progress commit together?
  choices:
    - text: Committing the offsets inside the transaction (sendOffsetsToTransaction)
      correct: true
    - text: Calling commitSync on the consumer right after commitTransaction returns
      why: That's two separate commits; a crash between them reprocesses.
    - text: Using acks=all on the producer
      why: That's about durability, not atomicity.
  explanation: Offsets written inside the transaction become visible with the output, or not at all.
- kind: check
  prompt: A transaction is aborted. What happens to the records it wrote?
  choices:
    - text: They stay in the log, and an abort marker makes read_committed consumers skip them
      correct: true
    - text: The transaction coordinator deletes them from each partition it touched
      why: The log is append-only; nothing is removed.
    - text: They're moved to the internal __transaction_state topic until expiry
      why: That topic holds coordinator state, not records.
  explanation: Visibility is decided by markers.
- kind: check
  prompt: Why must the transactional.id be stable for a logical instance?
  choices:
    - text: So a restarted instance can fence its zombie predecessor
      correct: true
    - text: So the broker can deduplicate records by transactional id across all topics
      why: Deduplication uses producer ids and sequence numbers per partition.
    - text: So consumers can find the producer's records
      why: Consumers don't use it.
  explanation: Fencing works per transactional.id.
- kind: fire
  prompt: What isolation level should consumers of a transactional producer's topic use?
  choices:
    - text: read_committed
      correct: true
    - text: read_uncommitted
      why: That's the default and it shows aborted records.
    - text: serializable
      why: That isn't a Kafka setting.
  explanation: Otherwise aborted output is visible.
- kind: fire
  prompt: A Streams app with exactly_once_v2 writes to Postgres with plain INSERTs. After a crash, what can happen?
  choices:
    - text: Duplicate rows, as Postgres is outside the Kafka transaction
      correct: true
    - text: Nothing, because Streams rolls back the inserts along with the transaction
      why: Kafka can't roll back another system.
    - text: Lost rows, because offsets are committed first
      why: Offsets commit with the Kafka transaction, after processing.
  explanation: Exactly-once stops at Kafka's edge.
- kind: fire
  prompt: What is the last stable offset?
  choices:
    - text: The first offset of the oldest open transaction
      correct: true
    - text: The highest offset that every in-sync replica has copied
      why: That's the high watermark.
    - text: The last offset a consumer group committed
      why: That's the committed offset.
  explanation: Open transactions hold read_committed readers back.
- kind: fire
  prompt: What does a zombie producer get when it tries to commit after its replacement has called initTransactions?
  choices:
    - text: ProducerFencedException
      correct: true
    - text: NotEnoughReplicasException
      why: That's about the ISR.
    - text: A successful commit that is later aborted
      why: The broker rejects it outright.
  explanation: Its epoch is older than the current one.
```
