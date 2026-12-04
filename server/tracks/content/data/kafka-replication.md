---
id: kafka-replication
category: kafka
skill: kafka
title: Replication, ISR and what acks promises
minutes: 18
summary: Every partition has a leader and followers that copy it. The followers that are caught up form the in-sync replica set (ISR), and a record counts as committed once every member of the ISR has it. acks=all waits for that, min.insync.replicas stops the ISR shrinking to one broker without anyone noticing, and unclean leader election decides whether a partition with no in-sync replica stays offline or comes back without data. Rack awareness spreads replicas across zones, and the controller (KRaft since Kafka 4.0) runs leader elections.
objectives:
  - Explain leaders, followers, the ISR and the high watermark
  - Say exactly what acks=0, 1 and all promise, and what min.insync.replicas adds
  - Choose between availability and durability with unclean leader election
  - Spread replicas across failure domains and name the metrics that warn you before data is at risk
sources:
  - ['Apache Kafka documentation: Replication', 'https://kafka.apache.org/documentation/#replication']
  - ['Apache Kafka documentation: Broker and producer configs', 'https://kafka.apache.org/documentation/#brokerconfigs']
  - ['KIP-101: Alter replication protocol to use leader epoch', 'https://cwiki.apache.org/confluence/display/KAFKA/KIP-101+-+Alter+Replication+Protocol+to+use+Leader+Epoch+rather+than+High+Watermark+for+Truncation']
  - ['KIP-500: Replace ZooKeeper with a self-managed metadata quorum', 'https://cwiki.apache.org/confluence/display/KAFKA/KIP-500%3A+Replace+ZooKeeper+with+a+Self-Managed+Metadata+Quorum']
---

> [!story] Acknowledged, then gone
> Ripple's payments team set `acks=1` years ago to shave a few milliseconds off produce latency. One afternoon a broker's host died seconds after a busy minute. The new leader for three partitions was a follower that hadn't fetched the last batches yet, and when the old broker came back its extra records were truncated to match. Forty payment events that producers had been told were safely written were gone. Nothing in the logs said so; the ledger found the gap two days later.

## Leaders, followers and the ISR

Each partition has a **replication factor**, usually 3: one **leader** replica and two **followers**, on different brokers. Producers write to the leader and consumers normally read from it. Followers send fetch requests to the leader, exactly like consumers, and append what they get to their own copy.

A follower is **in sync** while it keeps up: if it hasn't caught up to the leader's end within `replica.lag.time.max.ms` (30 seconds by default), the leader drops it from the **in-sync replica set (ISR)**. It rejoins when it catches up. The ISR is what the cluster trusts: only an in-sync replica is a safe choice for the next leader.

The leader tracks the **high watermark**: the highest offset that every ISR member has copied. Records up to the high watermark are **committed**. Consumers can only read up to it, so a consumer never sees a record that a leader failover could take away.

When a leader dies, the **controller** picks a new leader from the ISR. The new leader's log is the truth; any follower (including the old leader when it returns) that has records beyond it **truncates** them. Since KIP-101, each leader term has a **leader epoch**, and replicas use it to find exactly where their logs diverge, so truncation removes only what was never committed.

## What acks promises

The producer's `acks` setting says when the leader answers:

| `acks` | The leader answers when | A leader crash right after can lose |
|---|---|---|
| `0` | Never; the producer doesn't wait | Anything, and the producer never knows |
| `1` | The record is in the leader's log | Records the followers hadn't fetched yet |
| `all` (`-1`) | Every member of the **current ISR** has it | Nothing, as long as the ISR has more than one member |

`acks=all` has been the default since Kafka 3.0. Notice "every member of the current ISR". If both followers fall out of sync, the ISR is just the leader, and `acks=all` is no stronger than `acks=1`. That's what **`min.insync.replicas`** is for: with `acks=all`, the leader rejects writes with `NotEnoughReplicas` when the ISR is smaller than this number. The standard durable setup is replication factor 3, `min.insync.replicas=2`, `acks=all`: any one broker can fail and writes continue with two copies; if two fail, writes stop rather than continuing with one copy.

"Has it" means in each replica's page cache, not necessarily on disk. Kafka relies on copies on separate machines rather than `fsync`. Losing all of them at once (a whole data centre losing power) is the case rack awareness is for.

```sim
name: isr
title: Kill a broker under different settings
intro: 'One partition, replication factor 3, leader B1. Pick what goes wrong and the producer and topic settings, and see what was acknowledged, lost or refused.'
challenges:
  - {text: 'Lose acknowledged messages with acks=1 when the leader dies', metric: lost, op: '>', value: 0, and: [{metric: leaderDies, op: '==', value: 1}]}
  - {text: 'See writes rejected instead of risked', metric: rejected, op: '>', value: 0}
  - {text: 'Find settings that never lose an acknowledged message in any of the three cases', metric: safe, op: '==', value: 1}
takeaway: |
  `acks=all` waits for the current ISR, which can shrink to just the leader. `min.insync.replicas=2` turns that silent risk into rejected writes, and unclean leader election off turns "no in-sync replica" into an offline partition rather than lost data.
```

## Unclean leader election

Sometimes no in-sync replica is alive: the ISR shrank to the leader, then the leader died. The cluster has two choices:

- **Wait** for an ISR member to return. The partition is **offline**: no reads, no writes. Nothing committed is lost. This is the default (`unclean.leader.election.enable=false`).
- **Elect an out-of-sync replica.** The partition comes back at once, without the records that replica was missing. When the old leader returns, it truncates them.

For payments or anything you can't recompute, keep it off. For metrics or logs where a gap matters less than an outage, some teams turn it on per topic.

```predict
prompt: A topic has replication factor 3, min.insync.replicas=2, and producers use acks=all. Two of its three brokers are down for maintenance. What happens to writes?
choices:
  - They fail with NotEnoughReplicas until a second replica is back in sync
  - They succeed with one copy, and are replicated when the brokers return
  - They succeed, because acks=all only waits for the replicas that are alive
  - They are buffered by the controller until the ISR is back to three
answer: 0
reveal: |
  With one replica in the ISR, the leader refuses acks=all writes because the ISR is smaller than min.insync.replicas. Producers retry until delivery.timeout.ms, then fail. That's the point: the alternative is acknowledging writes that a single disk holds. Reads still work. Planned maintenance should take one broker at a time.
```

## Spreading replicas across failures

Three replicas on three brokers in the same rack, or the same cloud availability zone, can all go at once. Give each broker a `broker.rack` (the zone name on AWS), and Kafka places a partition's replicas in different racks. With three zones and replication factor 3, losing a whole zone leaves two copies and the topic stays writable with `min.insync.replicas=2`.

It isn't free: on AWS, every byte produced is copied to two other zones, and cross-zone traffic is billed. With rack awareness, consumers can also fetch from a follower in their own zone (`client.rack` with `replica.selector.class` set to the rack-aware selector, KIP-392) instead of crossing zones to the leader.

```calc
title: Cross-zone replication traffic
prompt: Producers write 150 MB/s into topics with replication factor 3, one replica per zone across three zones. How much replication traffic crosses zones, in MB/s? (Ignore producer and consumer traffic.)
answer: 300
unit: MB/s
range: [290, 310]
steps: |
  Each record arrives at its leader in one zone, and **two followers in the other two zones** each fetch a copy: 2 × 150 = **300 MB/s** crossing zones.

  At about $0.02 per GB crossing zones on AWS (charged on both sides), 300 MB/s is about 26 TB a day, roughly **$500 a day**, just for replication. That's why teams use follower fetching for consumers and compress at the producer.
```

## The controller and KRaft

One broker-side role, the **controller**, keeps the cluster's metadata (topics, partitions, leaders, ISRs) and runs leader elections. Kafka used to keep that metadata in ZooKeeper. With **KRaft** (KIP-500), a small quorum of controller nodes keeps it in an internal Raft-replicated log, and brokers follow that log. KRaft has been the only mode since **Kafka 4.0** (2025). Failover of the controller takes seconds instead of minutes, and clusters can hold far more partitions.

## Watching for danger

Four broker metrics tell you replication is at risk before data is:

- **UnderReplicatedPartitions**: partitions whose ISR is smaller than the replica count. Non-zero means a broker is down or a follower can't keep up.
- **UnderMinIsrPartitionCount**: partitions where `acks=all` writes are being rejected right now.
- **OfflinePartitionsCount**: partitions with no leader. Any value above zero is an outage.
- **IsrShrinksPerSec** and **IsrExpandsPerSec**: replicas flapping in and out, often from a slow disk, GC pauses or a saturated network.

```sort
prompt: Which setting or practice addresses each risk?
buckets: ['acks=all', 'min.insync.replicas=2', 'unclean leader election off', 'broker.rack across zones']
items:
  - {text: 'The leader acknowledges a write and dies before any follower copies it', bucket: 0, why: 'acks=all waits for the ISR before answering.'}
  - {text: 'Both followers have dropped out of sync and nobody notices; writes carry on with one copy', bucket: 1, why: 'The leader refuses acks=all writes when the ISR is below the minimum.'}
  - {text: 'After the only in-sync replica dies, a stale follower takes over without the newest records', bucket: 2, why: 'With unclean election off, the partition waits for an in-sync replica.'}
  - {text: 'A zone outage takes out all three replicas of a partition at once', bucket: 3, why: 'Rack awareness places replicas in different zones.'}
```

```bug
title: A producer for payment events
prompt: Which settings make acknowledged payment events losable, or the topic unsafe?
lang: properties
code: |
  # producer
  acks=1
  enable.idempotence=false
  retries=2147483647
  # topic payments: replication.factor=3
  min.insync.replicas=1
  unclean.leader.election.enable=true
bug: [2, 6, 7]
explain: |
  **Line 2**: `acks=1` loses whatever the followers hadn't fetched when the leader dies, Ripple's incident. **Line 6**: with `min.insync.replicas=1`, even `acks=all` accepts writes held by one broker. **Line 7**: unclean election brings a partition back without its newest records. Line 3 matters too (retries without idempotence can duplicate), but it's a duplication risk, not loss.
fix: |
  # producer
  acks=all
  enable.idempotence=true
  retries=2147483647
  # topic payments: replication.factor=3
  min.insync.replicas=2
  unclean.leader.election.enable=false
```

```faded
title: Fill in the replication facts
prompt: Fill each gap from memory.
text: |
  A follower leaves the ISR when it is behind for longer than [[replica.lag.time.max.ms|session.timeout.ms|linger.ms]].
  Consumers can only read up to the [[high watermark|log end offset|last stable offset]], the offset every ISR member has.
  The durable default is replication factor 3, min.insync.replicas [[2|1|3]] and acks=[[all|1|0]].
  With unclean leader election off, a partition with no in-sync replica is [[offline|writable with one copy|read-only]].
explain: The ISR, the high watermark, the 3/2/all setup and the offline-versus-lossy choice are the core of every replication question.
```

```recall
prompt: An interviewer asks, "What does it mean for a Kafka write to be durable, and how would you configure a topic for payment events?"
points:
  - Leader and followers; the ISR is the set of replicas caught up within replica.lag.time.max.ms
  - A record is committed when every ISR member has it (the high watermark); consumers read only committed records
  - acks=all waits for the current ISR, so min.insync.replicas=2 is needed to stop the ISR shrinking to one silently
  - Unclean leader election off, rack awareness across zones, and alerting on under-replicated and under-min-ISR partitions
model: |
  Each partition has a leader and followers that fetch from it, and the followers that are caught up form the in-sync replica set. A record is committed once every ISR member has it; that's the high watermark, and consumers only see records below it, so a failover can't take back something a consumer has read. For payments I'd use replication factor 3 with one replica per availability zone, producers with acks=all and idempotence on, and min.insync.replicas=2, because acks=all only waits for whoever is currently in the ISR and that can shrink to the leader alone. With min ISR 2, losing two brokers stops writes rather than accepting single-copy data. I'd keep unclean leader election off so a partition waits for an in-sync replica instead of coming back without its newest records, and alert on under-replicated, under-min-ISR and offline partitions.
```

```interview
say: |
  "For payment events I'd want an acknowledged write to survive any single broker or zone failure. So: replication factor 3 with broker.rack set to the availability zone, producers with acks=all and idempotence, and min.insync.replicas=2 on the topic. acks=all waits for the current in-sync set, and min ISR 2 means that set can't quietly be one broker. If two brokers are down, producers get NotEnoughReplicas and retry; that's the behaviour I want for money. Unclean leader election stays off, so a partition with no in-sync replica waits rather than losing records. And I'd alert on under-min-ISR partitions, because that's the moment writes are failing."
followups:
  - q: Does acks=all mean the data is on disk on three machines?
    a: It means it's in the page cache of every ISR member. Kafka doesn't fsync per write; it relies on copies on separate machines and failure domains. A simultaneous power loss across all replicas could lose recent records, which is what spreading across zones guards against.
  - q: What's the latency cost of acks=all?
    a: The produce waits for the slowest in-sync follower's next fetch, typically a few milliseconds within a region, more across zones. Batching hides most of it for throughput.
  - q: How does a returning old leader avoid keeping records the new leader never had?
    a: It asks the new leader where its leader epoch ended and truncates its log to that offset (KIP-101), then fetches from there.
weak: |
  "acks=all means it's written to all replicas." Doesn't mention that the ISR can shrink, or min.insync.replicas, and confuses replication with consumer acknowledgement.
strong: |
  ISR and high watermark, acks=all waiting for the current ISR, min ISR 2 with RF 3 and what happens when two fail, unclean election as availability versus data, rack awareness, and the metrics that warn before loss.
```

```questions
- kind: check
  prompt: A topic has replication factor 3 and min.insync.replicas=2, and producers use acks=all. One broker dies. What happens?
  choices:
    - text: Writes continue, on the two remaining brokers
      correct: true
    - text: Writes fail until the third broker is back
      why: The ISR of two still meets the minimum of two.
    - text: Writes continue with acks=1 behaviour until the broker returns
      why: acks=all still waits for both remaining replicas.
  explanation: RF 3 with min ISR 2 tolerates one failure without risking single-copy writes.
- kind: check
  prompt: Why can a consumer never read a record that a leader failover later removes?
  choices:
    - text: Consumers only read up to the high watermark
      correct: true
    - text: Consumers read from followers, which are always behind the leader
      why: Consumers usually read from the leader; the high watermark is what protects them.
    - text: The controller replays removed records to consumers after the failover
      why: Uncommitted records are truncated, not replayed.
  explanation: Only committed records, below the high watermark, are visible to consumers.
- kind: check
  prompt: The only in-sync replica of a partition dies, and unclean leader election is off. What happens?
  choices:
    - text: The partition is offline until an in-sync replica comes back
      correct: true
    - text: A follower becomes leader and the missing records are fetched from producers
      why: Producers don't keep copies to resend.
    - text: The partition stays writable on the controller until a broker returns
      why: The controller holds metadata, not partition data.
  explanation: Off means "wait for a replica that has everything", which costs availability.
- kind: fire
  prompt: What does acks=1 risk?
  choices:
    - text: Losing acknowledged records if the leader dies
      correct: true
    - text: Duplicates in the log whenever the producer retries a batch
      why: That's a lack of idempotence, not acks=1.
    - text: Reordering of records within a partition after a retry
      why: Ordering is about retries and in-flight requests.
  explanation: The leader answers before the followers have the record.
- kind: fire
  prompt: What removes a follower from the ISR?
  choices:
    - text: Lagging the leader for longer than replica.lag.time.max.ms
      correct: true
    - text: Being more than replica.lag.max.messages (1,000) behind the leader
      why: The rule has been time-based since Kafka 0.9.
    - text: A consumer group reading from it instead of the leader
      why: Consumers don't affect the ISR.
  explanation: It's time-based, 30 seconds by default.
- kind: fire
  prompt: Since Kafka 4.0, where is cluster metadata such as partition leaders kept?
  choices:
    - text: In a Raft-replicated log on the KRaft controllers
      correct: true
    - text: In a ZooKeeper ensemble beside the brokers
      why: ZooKeeper support was removed in 4.0.
    - text: In each topic's first partition, replicated like any other data
      why: Metadata has its own log, managed by the controllers.
  explanation: KRaft replaced ZooKeeper.
- kind: fire
  prompt: Which metric means acks=all writes are being rejected right now?
  choices:
    - text: UnderMinIsrPartitionCount
      correct: true
    - text: UnderReplicatedPartitions
      why: That can be non-zero while writes still succeed, if the ISR still meets the minimum.
    - text: Consumer lag on the payments group
      why: Lag is about readers, not writers.
  explanation: Under the minimum ISR, the leader refuses acks=all produces.
```
