---
id: kafka-consumers
category: kafka
skill: kafka
title: Consumer groups, rebalancing and lag
minutes: 18
summary: Consumers in a group share a topic's partitions, one owner per partition, and commit offsets to say how far they've got. When members join, leave or stall, the group rebalances and partitions move. Eager rebalancing stops the whole group; cooperative rebalancing and static membership keep most partitions flowing. Where and when you commit decides whether a crash means duplicates or lost records. Lag, measured per partition, is the number that says whether the group keeps up.
objectives:
  - Explain how a consumer group assigns partitions and why consumers beyond the partition count sit idle
  - Describe the poll loop, max.poll.interval.ms and session.timeout.ms, and what triggers a rebalance
  - Compare eager and cooperative rebalancing, static membership and the KIP-848 protocol
  - Choose a commit strategy and read consumer lag correctly
sources:
  - ['Apache Kafka documentation: Consumer configs', 'https://kafka.apache.org/documentation/#consumerconfigs']
  - ['KIP-429: Kafka consumer incremental rebalance protocol', 'https://cwiki.apache.org/confluence/display/KAFKA/KIP-429%3A+Kafka+Consumer+Incremental+Rebalance+Protocol']
  - ['KIP-345: Static membership', 'https://cwiki.apache.org/confluence/display/KAFKA/KIP-345%3A+Introduce+static+membership+protocol+to+reduce+consumer+rebalances']
  - ['KIP-848: The next generation of the consumer rebalance protocol', 'https://cwiki.apache.org/confluence/display/KAFKA/KIP-848%3A+The+Next+Generation+of+the+Consumer+Rebalance+Protocol']
---

> [!story] Every deploy, a stall
> Ripple's ledger projector runs as 24 consumers on a 48-partition `payments` topic. Each deploy restarts them one at a time, and each restart caused two rebalances, each stopping all 48 partitions for several seconds. A deploy took eight minutes, and for most of it the ledger was behind. Then one consumer hit a slow database query, took six minutes over a batch, was thrown out of the group, and its partitions were reprocessed from the last commit: 40,000 payment events applied twice.

## Groups and partitions

Consumers with the same `group.id` form a **consumer group**. The group shares the topic: each partition is owned by exactly one consumer in the group, and a consumer can own several. That's how Kafka scales reading, and it keeps per-partition order, because one consumer handles a partition's records in sequence.

Two consequences matter in interviews:

- **Parallelism is capped by partitions.** A topic with 12 partitions can use at most 12 consumers in a group; a 13th gets nothing and sits idle. Choose the partition count for your peak consumer parallelism up front.
- **Different groups are independent.** The ledger projector, the fraud scorer and the warehouse loader each have their own group and their own offsets, and each reads every record.

One broker acts as the group's **coordinator**. It tracks members and committed offsets, which it stores in the internal `__consumer_offsets` topic, a compacted topic keyed by group, topic and partition.

## The poll loop and what removes a member

A consumer calls `poll()` in a loop, gets up to `max.poll.records` (500 by default), processes them, and polls again. Two timers decide when the coordinator thinks a consumer is gone:

- **`session.timeout.ms`** (45 seconds by default): a background thread sends heartbeats. If none arrive in this time, the process is presumed dead.
- **`max.poll.interval.ms`** (5 minutes by default): the longest gap allowed between `poll()` calls. A consumer whose processing takes longer is presumed stuck and leaves the group, even though its heartbeats are fine.

The second one catches people out. A batch of 500 records at 1 second each is over 8 minutes. The fixes are smaller batches (`max.poll.records`), a longer interval, or doing slow work asynchronously while pausing the partition.

Any change in membership or subscribed partitions triggers a **rebalance**: a member joins, leaves, crashes or misses `max.poll.interval.ms`, or partitions are added.

## Eager, cooperative and static

In the original **eager** protocol, every member revokes **all** its partitions, the group rejoins, a leader computes a new assignment, and everyone starts again. Nothing is consumed during the rebalance, even partitions that end up with the same owner.

**Cooperative sticky** rebalancing (KIP-429) does it in two rounds: members keep their partitions while the new assignment is worked out, then revoke only the ones that move. Most of the group never stops.

**Static membership** (KIP-345) gives each consumer a fixed `group.instance.id`. When it restarts and returns within `session.timeout.ms`, the coordinator gives it the same partitions without a rebalance at all. The trade-off: while it restarts, its partitions wait for it instead of moving to someone else, so set the session timeout just above a normal restart.

Kafka 4.0 made the new consumer protocol from **KIP-848** generally available (`group.protocol=consumer`). The coordinator computes assignments itself and hands them out incrementally, so there's no group-wide synchronisation barrier, and one slow member no longer holds up everyone else.

```sim
name: rebalance
title: Rebalances in a 12-partition group
intro: 'A group reads a 12-partition topic. Choose what happens and how the group is set up, and see how many rebalances it causes, how long partitions stop, and what gets processed twice.'
challenges:
  - {text: 'Get through a rolling restart with no rebalances at all', metric: rebalances, op: '==', value: 0, and: [{metric: restart, op: '==', value: 1}]}
  - {text: 'Add a consumer while pausing no more than 12 partition-seconds', metric: paused, op: '<=', value: 12, and: [{metric: join, op: '==', value: 1}]}
  - {text: 'When a batch overruns max.poll.interval.ms, keep the reprocessed records under 500', metric: duplicates, op: '<', value: 500, and: [{metric: slowpoll, op: '==', value: 1}]}
takeaway: |
  Eager rebalancing stops every partition each time membership changes. Cooperative rebalancing pauses only what moves, static membership avoids rebalances on restarts, and committing more often limits what a lost owner has to redo.
```

## Committing offsets

The committed offset is where the group resumes after a rebalance or restart. When you commit, relative to when you process, decides the failure mode:

| Commit | A crash between the two means |
|---|---|
| Before processing | Records committed but not processed are **lost** (at most once) |
| After processing | Records processed but not committed are **processed again** (at least once) |

`enable.auto.commit=true` (the default) commits the offsets returned by the previous `poll()` every 5 seconds, from inside `poll()`. As long as you finish processing before calling `poll()` again, that's at least once. It breaks when processing is handed to other threads: the next poll commits records those threads haven't finished.

Most pipelines run **at least once** and make processing **idempotent**: an upsert keyed on the event id, or a processed-ids table in the same database transaction as the effect. The exactly-once lesson covers when Kafka transactions can do better.

```predict
prompt: A consumer has enable.auto.commit=true. It polls 500 records and puts them on an in-memory queue for a worker pool, then immediately polls again. The process is killed. What happens to the records still in the queue?
choices:
  - They're lost, because the next poll already committed their offsets
  - They're redelivered, because auto commit waits for processing to finish
  - They're redelivered, because killed consumers never commit
  - They're kept by the coordinator until the consumer returns
answer: 0
reveal: |
  Auto commit commits whatever the last poll returned, on the next poll. It has no idea a worker pool exists. Records handed off and committed before processing are lost on a crash. Commit manually, only offsets whose records are done, or process before polling again.
```

## Lag

**Consumer lag** for a partition is the log end offset minus the group's committed offset: how many records are waiting. Watch it per partition, because a total can hide one stuck partition behind many healthy ones. Lag in records is hard to act on; **time lag** (how old the oldest unprocessed record is) is what an SLO can say, and tools like Burrow or the exporter for your metrics stack compute it.

Growing lag on every partition means the group is too slow: add consumers (up to the partition count) or make processing faster. Lag on one partition means a hot key or one stuck consumer.

`auto.offset.reset` decides where a group with no committed offset starts: `latest` (the default, only new records) or `earliest` (everything retained). A new group that should backfill needs `earliest`; offsets that expired (after `offsets.retention.minutes`, 7 days, of an empty group) also fall back to it.

```calc
title: How many consumers?
prompt: A topic receives 30,000 records/s at peak. One consumer instance can process 1,200 records/s. You want to clear a backlog of 18 million records within 20 minutes while peak traffic continues. How many consumers do you need (round up)?
answer: 38
unit: consumers
range: [38, 38]
steps: |
  Keeping up needs 30,000 / 1,200 = **25** consumers.

  Clearing 18,000,000 records in 1,200 seconds needs an extra 18,000,000 / 1,200 = **15,000 records/s**, so 45,000 records/s in total: 45,000 / 1,200 = 37.5, so **38** consumers. The topic must have at least 38 partitions, or the extra consumers will sit idle.
```

```bug
title: A ledger projector's poll loop
prompt: Which lines cause lost records, duplicate effects or members being thrown out of the group?
lang: java
code: |
  props.put("enable.auto.commit", "false");
  props.put("max.poll.records", "2000");
  while (running) {
      var records = consumer.poll(Duration.ofMillis(500));
      consumer.commitSync();
      for (var r : records) {
          ledger.insert(r.value());        // ~150 ms each
      }
  }
bug: [2, 5, 7]
explain: |
  **Line 2**: 2,000 records at about 150 ms each is 5 minutes, right at `max.poll.interval.ms`, so the member gets removed and its partitions reprocessed. **Line 5** commits before processing, so a crash in the loop loses records (at most once). **Line 7** is a plain insert, so the redelivery that a rebalance causes creates duplicate ledger rows.
fix: |
  props.put("enable.auto.commit", "false");
  props.put("max.poll.records", "200");                // ~30 s of work per poll
  while (running) {
      var records = consumer.poll(Duration.ofMillis(500));
      for (var r : records) {
          ledger.upsertByEventId(r.value());              // replays are harmless
      }
      consumer.commitSync();                            // after the work is done
  }
```

```sort
prompt: What does each change fix?
buckets: ['Fewer or shorter stalls', 'No lost records', 'No duplicate effects', 'More throughput']
items:
  - {text: 'Switch to the cooperative sticky assignor', bucket: 0, why: 'Only partitions that move are paused.'}
  - {text: 'Set group.instance.id on each consumer', bucket: 0, why: 'A quick restart keeps its partitions without a rebalance.'}
  - {text: 'Commit only after the records are processed', bucket: 1, why: 'A crash then causes redelivery rather than loss.'}
  - {text: 'Write with an upsert keyed on the event id', bucket: 2, why: 'Redelivered records overwrite the same row.'}
  - {text: 'Add partitions and consumers together', bucket: 3, why: 'Consumers beyond the partition count are idle.'}
```

```faded
title: Fill in the consumer facts
prompt: Fill each gap from memory.
text: |
  A group can use at most as many consumers as the topic has [[partitions|brokers|replicas]].
  A consumer that doesn't call poll() within [[max.poll.interval.ms|session.timeout.ms|linger.ms]] is removed even though it heartbeats.
  Committing after processing gives [[at least once|at most once|exactly once]].
  [[Static membership|The eager protocol|Auto commit]] lets a restarted consumer keep its partitions without a rebalance.
  Lag is the log end offset minus the [[committed offset|high watermark|leader epoch]].
explain: Partition-capped parallelism, the two timers, commit order, static membership and the definition of lag cover most consumer questions.
```

```recall
prompt: An interviewer asks, "Your consumer group falls behind every time you deploy, and sometimes processes records twice. What's going on and what would you change?"
points:
  - Each restart leaves and rejoins the group, and with eager rebalancing every rebalance stops all partitions
  - Cooperative sticky assignment pauses only moving partitions; static membership avoids rebalances on quick restarts; KIP-848 removes the group-wide barrier
  - Duplicates come from reprocessing since the last commit after a rebalance, worse when batches overrun max.poll.interval.ms
  - Commit after processing, make processing idempotent, size max.poll.records to stay well inside the poll interval, and watch per-partition time lag
model: |
  A rolling deploy makes each consumer leave and rejoin, so a group of 24 sees about 48 rebalances, and with the eager protocol each one stops every partition. I'd switch to the cooperative sticky assignor so only moving partitions pause, and give each consumer a group.instance.id so a restart within the session timeout doesn't rebalance at all; on Kafka 4 the new consumer protocol from KIP-848 helps further. The duplicates come from partitions changing owner and resuming from the last committed offset. That's normal for at-least-once, so the write should be idempotent, an upsert on the event id. I'd also check batch size against max.poll.interval.ms: a batch that overruns it gets the member thrown out and redone. And I'd alert on time lag per partition, not total records.
```

```interview
say: |
  "The projector needs at-least-once with idempotent writes: commit after the ledger write, and make the write an upsert on the event id so redelivery is harmless. The deploy stalls come from rebalancing. With 24 consumers, a rolling restart is about 48 rebalances, and the eager protocol stops all 48 partitions each time. I'd move to cooperative sticky assignment and static membership with a session timeout just above our restart time, so restarts don't rebalance at all. I'd also cut max.poll.records so a slow batch can't exceed max.poll.interval.ms, and alert on per-partition time lag rather than total records."
followups:
  - q: You add a 49th consumer to the 48-partition topic. What happens?
    a: It joins and gets no partitions. To scale past 48 you'd need more partitions, which changes key-to-partition mapping, so plan for it or create a new topic.
  - q: Where are committed offsets stored?
    a: In the internal compacted topic __consumer_offsets, managed by the group coordinator broker.
  - q: When would you pause a partition instead of processing inline?
    a: When a record needs slow work, such as an external call. pause() lets the consumer keep polling (and stay in the group) while the work completes, then resume().
weak: |
  "Add more consumers" without the partition cap, commits before processing, and doesn't know why deploys cause rebalances.
strong: |
  Partition-capped parallelism, both timers, eager versus cooperative and static membership, commit order and idempotent writes, poll batch sizing, and per-partition time lag.
```

```questions
- kind: check
  prompt: A topic has 12 partitions and the group runs 16 consumers. What happens?
  choices:
    - text: 12 consumers each own one partition and 4 sit idle
      correct: true
    - text: Partitions are split so each consumer reads part of one
      why: A partition has exactly one owner in a group.
    - text: The coordinator rejects the extra consumers
      why: They join, but receive no partitions.
  explanation: Parallelism within a group is capped by the partition count.
- kind: check
  prompt: A consumer's heartbeats arrive on time, but processing one batch takes 7 minutes. What happens with default settings?
  choices:
    - text: It passes max.poll.interval.ms and is removed from the group
      correct: true
    - text: Nothing, because its heartbeats show the broker it's still alive
      why: Heartbeats only cover session.timeout.ms; the poll interval is checked separately.
    - text: The broker extends the timeout automatically
      why: Nothing extends it.
  explanation: Five minutes between polls is the default limit.
- kind: check
  prompt: What does cooperative sticky rebalancing change compared with eager?
  choices:
    - text: Members revoke only the partitions that move
      correct: true
    - text: It avoids rebalances entirely when a member restarts
      why: That's static membership.
    - text: It lets two consumers own the same partition briefly during the move
      why: A partition still has one owner.
  explanation: Only the moving partitions pause.
- kind: check
  prompt: A pipeline commits offsets after writing each record's effect. What does a crash between the write and the commit cause?
  choices:
    - text: The record is processed again after restart
      correct: true
    - text: The record is lost
      why: Its offset wasn't committed, so it's read again.
    - text: Nothing, because the write and commit are atomic
      why: They're two separate systems.
  explanation: Commit after processing gives at least once, so the write should be idempotent.
- kind: fire
  prompt: Consumer lag is defined as
  choices:
    - text: Log end offset minus the committed offset, per partition
      correct: true
    - text: The time since the consumer's last heartbeat
      why: That's liveness, not lag.
    - text: The high watermark minus the leader's log end offset, per partition
      why: That's about replication.
  explanation: How many records are waiting for this group.
- kind: fire
  prompt: What does group.instance.id enable?
  choices:
    - text: "Static membership: a quick restart keeps its partitions"
      correct: true
    - text: Reading from a follower replica in the consumer's own zone
      why: That's client.rack.
    - text: Exactly-once processing across restarts of the group
      why: It's about membership, not delivery.
  explanation: Static members are recognised when they return within the session timeout.
- kind: fire
  prompt: A brand new consumer group should read everything the topic still retains. Which setting?
  choices:
    - text: auto.offset.reset=earliest
      correct: true
    - text: auto.offset.reset=latest
      why: That's the default, and it starts with new records only.
    - text: enable.auto.commit=false on every member
      why: That controls committing, not where a new group starts.
  explanation: Without a committed offset, the reset policy decides.
```
