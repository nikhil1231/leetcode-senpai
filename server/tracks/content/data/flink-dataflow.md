---
id: flink-dataflow
category: flink
skill: flink
title: How a Flink job runs
minutes: 16
summary: A Flink job is a graph of operators that the JobManager turns into parallel subtasks and schedules into slots on TaskManagers. Operators that don't need to exchange data are chained into one task; keyBy redistributes records by key hash across key groups. Records flow through network buffers with credit-based flow control, so a slow operator makes everything upstream slow down rather than run out of memory. Reading the busy and backpressured metrics finds the real bottleneck, and parallelism only helps if the work isn't stuck on one hot key.
objectives:
  - Describe the JobManager, TaskManagers, slots and how a job graph becomes parallel subtasks
  - Explain operator chaining, keyBy, key groups and maximum parallelism
  - Explain credit-based flow control and how backpressure spreads upstream
  - Find a job's bottleneck from busy and backpressured metrics and choose the right fix
sources:
  - ['Apache Flink documentation: Flink architecture', 'https://nightlies.apache.org/flink/flink-docs-stable/docs/concepts/flink-architecture/']
  - ['Apache Flink documentation: Monitoring back pressure', 'https://nightlies.apache.org/flink/flink-docs-stable/docs/ops/monitoring/back_pressure/']
  - ['Apache Flink blog: A deep dive into Flink''s network stack', 'https://flink.apache.org/2019/06/05/a-deep-dive-into-flinks-network-stack/']
---

> [!story] More parallelism, same lag
> Ripple's merchant-metrics job counts payments per merchant per minute, reading from Kafka and writing to Postgres. During a sales event its consumer lag climbed past 20 minutes. The on-call engineer doubled the parallelism from 8 to 16. Lag kept climbing at the same rate. The Flink UI showed the source as backpressured and the Postgres sink as 100% busy writing one row at a time; the source had never been the problem.

This area assumes the System Design lesson on stream processing. Here we go into how Flink itself works.

## From program to running job

You write a pipeline: a Kafka source, a parse step, `keyBy(merchantId)`, a one-minute window, a sink. Flink turns it into a **job graph** of operators, and each operator runs as **parallelism** many **subtasks**, each a copy working on a share of the data.

- The **JobManager** coordinates: it schedules subtasks, triggers checkpoints, and restarts things on failure. In production you run it highly available, with a standby and leader election through Kubernetes or ZooKeeper.
- **TaskManagers** are the worker JVMs. Each offers a number of **task slots**, a fixed share of its managed memory. A slot can hold one subtask of every operator in the job (slot sharing), so a job with parallelism 16 needs 16 slots, not 16 times the number of operators.

## Chaining and keyBy

Operators connected one-to-one with the same parallelism, like source → parse → filter, are **chained**: they run in one thread, passing records by method call, with no serialisation or network. Chaining is one of the main reasons Flink is fast.

**`keyBy`** breaks the chain. Every record is hashed by its key and sent to the subtask responsible for that key, over the network. That's what lets keyed state and windows work: all of one merchant's records reach the same subtask.

Keys don't map straight to subtasks. They map to **key groups**, and key groups are assigned to subtasks in ranges. The number of key groups is the job's **maximum parallelism** (128 by default for small jobs, at least 128 and up to 32,768). You can rescale a job up to that number from a savepoint, because state moves in whole key groups. Set it explicitly on day one; changing it later means you can't restore the state.

## Flow control and backpressure

Between subtasks, records travel in **network buffers** (32 KB by default). Flink uses **credit-based flow control**: a receiver tells the sender how many buffers it has free (its credits), and the sender only sends that many. When a downstream subtask can't keep up, it stops granting credits, the sender's output buffers fill, the sender blocks, and so on back to the source, which stops reading from Kafka. The job slows down as a whole instead of buffering without limit, and lag builds up in Kafka, where it's safe.

The Flink UI reports, per subtask:

- **busyTimeMsPerSecond**: time spent processing. Near 1,000 means the subtask is the bottleneck.
- **backPressuredTimeMsPerSecond**: time spent blocked waiting for output buffers. High means something **downstream** is slow.
- **idleTimeMsPerSecond**: waiting for input.

To find the bottleneck, follow the backpressured operators downstream until you reach the first one that is busy rather than backpressured.

```sim
name: backpressure
title: Find the bottleneck in a merchant-metrics job
intro: 'A job reads payments from Kafka, parses them, counts per merchant in one-minute windows, and writes to a database. Change the input rate, parallelism, key skew and the sink, and see which operator limits throughput.'
challenges:
  - {text: 'Find the default job''s bottleneck: lag growing and the sink busy', metric: lag, op: '>', value: 0, and: [{metric: bottleneckSink, op: '==', value: 1}]}
  - {text: 'Clear the lag at 60,000 events/s without batching the sink', metric: lag, op: '==', value: 0, and: [{metric: batch, op: '==', value: 0}]}
  - {text: 'With 30% of events on one merchant, see lag that parallelism 16 or more can''t clear', metric: lag, op: '>', value: 0, and: [{metric: hot, op: '>=', value: 30}, {metric: parallelism, op: '>=', value: 16}, {metric: batch, op: '==', value: 1}]}
takeaway: |
  The first busy operator is the bottleneck; the backpressured ones upstream are only waiting. Parallelism helps when work spreads across keys. A hot key puts its records on one subtask, and only splitting the key's work (pre-aggregation, salting) helps there.
```

```predict
prompt: In a Flink job, the Kafka source and the parse operator show high backpressured time. The window operator shows 98% busy. The sink is mostly idle. Where's the problem?
choices:
  - The window operator, the first busy one after the backpressured ones
  - The Kafka source, because it's backpressured the most
  - The sink, because it's idle and not pulling records
  - The network between parse and the window, because buffers are full
answer: 0
reveal: |
  Backpressured operators are waiting for their output to drain. The source is a symptom. The window is busy and its consumers (the sink) are idle, so the window can't process fast enough. Look at its subtasks: if one is much busier than the rest, it's a hot key; if all are busy, raise parallelism or reduce the work per record.
```

## Fixing a bottleneck

- **Raise parallelism** of the slow operator when all its subtasks are busy. Up to the Kafka partition count for the source, up to max parallelism for keyed operators.
- **Batch external writes**: a sink writing one row per record is limited by round trips. Batching, async writes or a bulk API raises its throughput many times.
- **Hot keys**: one subtask busy and the others idle means skew. Pre-aggregate before the `keyBy` (local combine), split the hot key with a salt and merge after, or use Flink SQL's two-phase aggregation (`table.optimizer.agg-phase-strategy`).
- **Expensive per-record work**: serialisation (prefer POJOs or Avro over Kryo), regexes, JSON parsing twice. Flame graphs in the Flink UI show where CPU goes.

```calc
title: Sink parallelism for row-at-a-time writes
prompt: A sink writes one row per record with about 2.5 ms per round trip to the database, and each subtask writes sequentially. Input peaks at 12,000 records/s. What sink parallelism do you need to keep up, with no batching?
answer: 30
unit: subtasks
range: [30, 30]
steps: |
  One subtask: 1 / 0.0025 = **400 rows/s**.

  12,000 / 400 = **30 subtasks**, each holding a database connection. Batching 200 rows per write would make one subtask do tens of thousands of rows a second, which is why batching is the first fix.
```

```sort
prompt: What does each symptom point to?
buckets: ['Slow sink', 'Hot key', 'Not enough parallelism', 'Healthy']
items:
  - {text: 'All upstream operators backpressured; the sink''s subtasks all busy', bucket: 0, why: 'The last operator is the busy one.'}
  - {text: 'One window subtask at 100% busy, the other 15 mostly idle', bucket: 1, why: 'One key''s records all go to one subtask.'}
  - {text: 'Every subtask of the parse operator busy, nothing backpressured downstream', bucket: 2, why: 'The work spreads evenly and there''s just too much of it.'}
  - {text: 'Operators mostly idle, consumer lag flat', bucket: 3, why: 'The job keeps up with input.'}
```

```bug
title: A merchant-metrics job
prompt: Which lines make the job slow or hard to rescale later?
lang: java
code: |
  env.setParallelism(16);
  var payments = env.fromSource(kafkaSource, wm, "payments");   // topic has 8 partitions
  payments
      .map(json -> mapper.readValue(json, Payment.class))
      .keyBy(p -> p.merchantId())
      .window(TumblingEventTimeWindows.of(Duration.ofMinutes(1)))
      .aggregate(new CountAndSum())
      .addSink(new JdbcRowAtATimeSink());
bug: [2, 8]
explain: |
  **Line 2**: the source runs at parallelism 16, but the topic has 8 partitions, so 8 source subtasks get nothing to read and hold slots for nothing. Source parallelism is capped by the partition count. **Line 8** writes one row per record, so the sink spends its time on round trips; this is the bottleneck.
fix: |
  env.setParallelism(16);
  env.setMaxParallelism(720);                     // fixed for the job's lifetime
  var payments = env.fromSource(kafkaSource, wm, "payments").setParallelism(8);
  payments
      .map(json -> mapper.readValue(json, Payment.class))
      .keyBy(p -> p.merchantId())
      .window(TumblingEventTimeWindows.of(Duration.ofMinutes(1)))
      .aggregate(new CountAndSum())
      .sinkTo(jdbcBatchingSink(500, Duration.ofMillis(200)));
```

```faded
title: Fill in the runtime facts
prompt: Fill each gap from memory.
text: |
  The [[JobManager|TaskManager|ResourceManager]] schedules subtasks and triggers checkpoints.
  Operators connected one-to-one with the same parallelism are [[chained|broadcast|keyed]] into one thread.
  State is rescaled in whole [[key groups|slots|network buffers]], whose count is the max parallelism.
  An operator with high backpressured time is waiting on something [[downstream|upstream|in the JobManager]].
explain: Roles, chaining, key groups and how to read backpressure are the runtime basics interviews test.
```

```recall
prompt: An interviewer says, "Your Flink job's Kafka lag is growing. How do you find out why and fix it?"
points:
  - Backpressure spreads upstream through credit-based flow control, so the source looks slow when it isn't
  - Use busy and backpressured time per subtask; the bottleneck is the first busy operator below the backpressured ones
  - All subtasks busy means more parallelism or less work per record; one subtask busy means a hot key
  - Common fixes are batching sink writes, pre-aggregating or salting hot keys, and parallelism within partitions and max parallelism
model: |
  Lag growing means the job processes slower than input arrives, but the source is rarely the cause. Flink's credit-based flow control makes a slow operator block everything upstream, so the source shows backpressure. I'd open the job graph, look at busy and backpressured time per subtask, and walk downstream from the backpressured operators to the first one that's busy. If all its subtasks are busy, it needs more parallelism or cheaper per-record work, such as batching database writes instead of one row per record. If one subtask is busy and the rest idle, it's a hot key, and parallelism won't help; I'd pre-aggregate before the keyBy or salt the key and merge after. I'd also check the source parallelism against the partition count and that max parallelism leaves room to rescale.
```

```interview
say: |
  "Doubling parallelism didn't help because the source was never the bottleneck. In the Flink UI the source and parse are backpressured, which only means they're waiting, and the JDBC sink is 100% busy writing a row per record. I'd switch to a batching sink, 500 rows or 200 ms, which multiplies its throughput many times. Then I'd check the window operator's subtasks for skew: during sales one big merchant can take a large share, and that needs a two-phase aggregate, not more parallelism. And I'd set max parallelism explicitly so we can rescale from a savepoint later."
followups:
  - q: What's the cost of a keyBy?
    a: It breaks the operator chain, so every record is serialised, sent over the network to the subtask owning its key, and deserialised.
  - q: Why can't you just change max parallelism later?
    a: State is stored per key group, and the number of key groups is the max parallelism. Change it and the key-to-group mapping changes, so existing state can't be restored.
  - q: Why does Flink backpressure instead of buffering?
    a: Unbounded buffering would exhaust memory. Blocking upstream leaves unread data in Kafka, which is durable and already built to hold it.
weak: |
  "Add more parallelism." Doesn't distinguish busy from backpressured, and misses the sink and hot keys.
strong: |
  JobManager and slots, chaining and keyBy, key groups and max parallelism, credit-based backpressure, finding the first busy operator, and the fix that matches the cause.
```

```questions
- kind: check
  prompt: Why does keyBy break an operator chain?
  choices:
    - text: Each record must go over the network to the subtask owning its key
      correct: true
    - text: Keyed operators always run with a parallelism of 1 so keys stay ordered
      why: They run at any parallelism.
    - text: keyBy writes every record to an internal Kafka topic between the two operators
      why: It uses Flink's network stack, not Kafka.
  explanation: Chaining only works for one-to-one connections.
- kind: check
  prompt: All the window operator's subtasks show near 100% busy, and everything upstream is backpressured. What's the right first fix?
  choices:
    - text: Raise the window operator's parallelism
      correct: true
    - text: Raise the source's parallelism
      why: The source is waiting, not busy.
    - text: Salt the merchant key across subtasks
      why: Even load across subtasks means there's no hot key.
  explanation: Even, saturated load means more workers or less work each.
- kind: check
  prompt: What does the max parallelism setting decide?
  choices:
    - text: The number of key groups, the most subtasks keyed state can spread over
      correct: true
    - text: How many slots each TaskManager offers to the JobManager for scheduling
      why: That's taskmanager.numberOfTaskSlots.
    - text: The parallelism the job starts with on its first deployment
      why: That's the normal parallelism setting.
  explanation: It's fixed for the life of the job's state.
- kind: fire
  prompt: What does a high backPressuredTimeMsPerSecond on an operator mean?
  choices:
    - text: It's waiting for output buffers because downstream is slow
      correct: true
    - text: It's the bottleneck itself and needs more parallelism to keep up
      why: That's busy time.
    - text: It's waiting for input from a slow operator upstream of it
      why: That's idle time.
  explanation: Backpressure points downstream.
- kind: fire
  prompt: What does a Flink task slot represent?
  choices:
    - text: A share of a TaskManager that can hold one subtask of each operator
      correct: true
    - text: One CPU core reserved for one operator across the whole cluster
      why: Slots isolate managed memory, not CPU, and share across operators.
    - text: One Kafka partition assigned to one source subtask of the job
      why: Partitions are assigned to source subtasks.
  explanation: Slot sharing lets one slot hold a whole pipeline slice.
- kind: fire
  prompt: How does credit-based flow control stop a slow consumer running out of memory?
  choices:
    - text: Senders only send what the receiver has granted credit for
      correct: true
    - text: The receiver drops records it can't process and the source replays them
      why: Flink never drops records for flow control.
    - text: The JobManager pauses the whole job until the slow operator recovers
      why: It's handled per connection between subtasks.
  explanation: Credits cap what's in flight.
```
