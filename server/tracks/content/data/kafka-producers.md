---
id: kafka-producers
category: kafka
skill: kafka
title: Producers, batching and ordering
minutes: 16
summary: A Kafka producer doesn't send records one at a time. It assigns each record a partition, adds it to that partition's batch, and a background thread sends batches when they fill or linger.ms passes. Batch size, linger and compression decide throughput, latency and how hard the brokers work. Retries are automatic, and the idempotent producer, on by default since Kafka 3.0, stops retries duplicating or reordering records. The send is asynchronous, so errors arrive in a callback that code must not ignore.
objectives:
  - Explain how records are partitioned, batched per partition and sent by the sender thread
  - Tune linger.ms, batch.size and compression for throughput versus latency
  - Describe retries, delivery.timeout.ms and how the idempotent producer keeps order without duplicates
  - Handle send failures and backpressure from a full buffer correctly
sources:
  - ['Apache Kafka documentation: Producer configs', 'https://kafka.apache.org/documentation/#producerconfigs']
  - ['KIP-480: Sticky partitioner', 'https://cwiki.apache.org/confluence/display/KAFKA/KIP-480%3A+Sticky+Partitioner']
  - ['KIP-679: Producer will enable the strongest delivery guarantee by default', 'https://cwiki.apache.org/confluence/display/KAFKA/KIP-679%3A+Producer+will+enable+the+strongest+delivery+guarantee+by+default']
---

> [!story] One request per record
> Ripple's click collector called `producer.send(record).get()` for every click, waiting for each acknowledgement before sending the next. At launch traffic it was fine. At 30,000 clicks a second the collector needed 40 pods, and the brokers' request handler threads sat at 100% handling tiny requests while their disks were nearly idle. Removing the `.get()` and setting `linger.ms=10` cut the pods to six and broker CPU by two thirds.

## What send() actually does

`producer.send(record, callback)` returns immediately. Behind it:

1. **Serialise** the key and value to bytes.
2. **Choose a partition.** With a key, it's `murmur2(key) % partitions`, so the same key always goes to the same partition (until the partition count changes). Without a key, the **sticky partitioner** (KIP-480) fills a batch for one partition, then moves to another, which gives bigger batches than strict round robin.
3. **Append to that partition's batch** in the record accumulator, a buffer of `buffer.memory` (32 MB by default).
4. A background **sender thread** sends ready batches, grouped by the broker that leads each partition, as produce requests. A batch is ready when it reaches `batch.size` (16 KB by default) or has waited `linger.ms`.
5. When the broker answers, the callback runs with the record's offset or an exception.

If the accumulator is full because brokers can't keep up, `send()` blocks for up to `max.block.ms` (60 seconds) and then throws. That's the producer's backpressure: your application slows down instead of the producer using unlimited memory.

## Batching, linger and compression

Each produce request has a fixed cost on the broker: a network round trip, a request handler thread, an append, replication. Small batches mean many requests for the same bytes. Two settings decide batch size:

- **`linger.ms`**: how long to wait for more records before sending a batch that isn't full. The default was 0 until **Kafka 4.0 changed it to 5 ms**. Even at 0, records that arrive while the sender is busy form a batch, but at high rates a few milliseconds of linger makes batches several times bigger.
- **`batch.size`**: the most bytes in one partition's batch. A full batch goes immediately, whatever `linger.ms` says. High-throughput producers often raise it to 64 KB–1 MB.

**Compression** (`compression.type`: `lz4`, `zstd`, `snappy`, `gzip`) is applied per batch by the producer, stored compressed by the broker and decompressed by the consumer. Bigger batches compress better, because there's more repetition to find. `lz4` is cheap on CPU; `zstd` compresses JSON event data much more for a bit more CPU. Compression cuts network, disk and cross-zone costs together, so it's nearly always worth it.

```sim
name: producerbatch
title: Batch size, linger and compression
intro: 'A producer sending 500-byte records to 12 partitions on a three-broker cluster. Change the rate, linger.ms, batch.size and compression, and watch batch size, broker load, latency and bandwidth.'
challenges:
  - {text: 'At 120,000 records/s with linger.ms=0, see the brokers overloaded by small requests', metric: load, op: '>', value: 100, and: [{metric: linger, op: '==', value: 0}, {metric: rate, op: '>=', value: 120000}]}
  - {text: 'Fix it with a few milliseconds of linger, keeping added latency under 20 ms', metric: load, op: '<', value: 70, and: [{metric: rate, op: '>=', value: 120000}, {metric: linger, op: '<=', value: 20}]}
  - {text: 'Use zstd with big batches to bring the network in under 30 MB/s at 120,000 records/s', metric: mbps, op: '<', value: 30, and: [{metric: rate, op: '>=', value: 120000}]}
takeaway: |
  Brokers pay per request, so throughput comes from bigger batches, and bigger batches come from a little linger and a larger batch.size. The cost is a few milliseconds of latency. Compression works per batch, so it improves as batches grow.
```

```calc
title: Requests saved by linger
prompt: A producer sends 60,000 records/s spread evenly over 30 partitions. With linger.ms=0 its batches average 2 records. With linger.ms=10, how many records does a partition's batch hold (assuming batch.size isn't reached), and by what factor do produce batches per second fall?
answer: 10
unit: ×
range: [9.5, 10.5]
steps: |
  Each partition gets 60,000 / 30 = **2,000 records/s**, so in 10 ms it gathers **20 records**.

  Batches per second fall from 60,000 / 2 = 30,000 to 60,000 / 20 = 3,000: **10 times fewer**, in exchange for up to 10 ms of extra latency per record.
```

## Retries, timeouts and ordering

Sends fail for ordinary reasons: a leader moves, a broker restarts, a request times out. The producer retries for you. `retries` is effectively unlimited; what bounds it is **`delivery.timeout.ms`** (2 minutes by default), the total time from `send()` to success or failure, including time in the buffer and all retries. Set it to how long you're willing to keep trying, then handle the failure.

Retries create two problems:

- **Duplicates.** The broker wrote the batch but the acknowledgement was lost, so the retry writes it again.
- **Reordering.** With several requests in flight to one partition (`max.in.flight.requests.per.connection`, 5 by default), batch 1 can fail and be retried after batch 2 succeeded.

The **idempotent producer** (`enable.idempotence=true`, the default since Kafka 3.0 along with `acks=all`) fixes both. The broker gives the producer a **producer id**, and the producer numbers each batch per partition with a **sequence number**. The broker drops a batch whose sequence it has already written, and rejects one that arrives out of order so the producer resends in sequence. Ordering is preserved with up to 5 requests in flight.

Its limits: it covers retries **within one producer session**, per partition. If your application crashes and restarts, it gets a new producer id and resends whatever it hadn't confirmed. Deduplicating across restarts needs transactions or idempotent consumers (the exactly-once lesson).

```predict
prompt: A producer has enable.idempotence=false, max.in.flight.requests.per.connection=5 and retries on. Batch A for partition 0 times out; batch B for partition 0, sent just after, succeeds. What can the log end up with?
choices:
  - B before A, and possibly A twice
  - A before B, because retries jump the queue
  - Only B, because a timed-out batch is never retried
  - A and B in order, because the broker sorts batches by send time
answer: 0
reveal: |
  Without idempotence, the retry of A is appended after B, and if A's first attempt was written but its acknowledgement lost, A appears twice. The idempotent producer's sequence numbers stop both: the broker rejects the out-of-order retry until A's place is filled, and drops a duplicate sequence.
```

## Handling failures in code

Because `send()` is asynchronous, the exception for a failed record arrives in the callback (or the returned future). Code that never looks loses data silently.

```bug
title: An event publisher
prompt: Which lines lose events silently or throw away throughput?
lang: java
code: |
  Producer<String, String> producer = new KafkaProducer<>(props);
  for (Event e : events) {
      ProducerRecord<String, String> r = new ProducerRecord<>("orders", null, toJson(e));
      producer.send(r).get();
  }
  for (Event e : retryQueue) {
      producer.send(new ProducerRecord<>("orders", e.orderId(), toJson(e)));
  }
  producer.close(Duration.ZERO);
bug: [3, 4, 7, 9]
explain: |
  **Line 3** sends without a key, so one order's events land on different partitions and lose their order. **Line 4** blocks on every record with `.get()`, one round trip each: correct but slow. **Line 7** sends with no callback and never checks the future, so failures vanish. **Line 9** closes without waiting, dropping whatever is still in the buffer.
fix: |
  Producer<String, String> producer = new KafkaProducer<>(props);   // acks=all, idempotence, linger.ms=10
  Callback onDone = (meta, ex) -> { if (ex != null) failures.record(ex); };
  for (Event e : events) {
      producer.send(new ProducerRecord<>("orders", e.orderId(), toJson(e)), onDone);
  }
  for (Event e : retryQueue) {
      producer.send(new ProducerRecord<>("orders", e.orderId(), toJson(e)), onDone);
  }
  producer.flush();                    // wait for everything in flight
  producer.close();                    // and only then let go
```

```sort
prompt: Which setting do you change for each goal?
buckets: ['linger.ms or batch.size', 'compression.type', 'delivery.timeout.ms', 'enable.idempotence']
items:
  - {text: 'Brokers are CPU-bound handling thousands of tiny produce requests', bucket: 0, why: 'Bigger batches mean fewer requests for the same data.'}
  - {text: 'Cross-zone network costs for JSON events are too high', bucket: 1, why: 'zstd or lz4 shrinks every batch on the wire and on disk.'}
  - {text: 'Retries after a broker restart create duplicate records', bucket: 3, why: 'Sequence numbers let the broker drop a retried batch it already has.'}
  - {text: 'A send should give up and alert after 30 seconds, not 2 minutes', bucket: 2, why: 'It bounds the total time a record may spend buffering and retrying.'}
```

```faded
title: Fill in the producer facts
prompt: Fill each gap from memory.
text: |
  A keyed record goes to partition [[murmur2(key) % partitions|a random partition|the least loaded partition]]; keyless records use the [[sticky partitioner|round-robin partitioner|range assignor]].
  A batch is sent when it reaches [[batch.size|buffer.memory|max.request.size]] or has waited [[linger.ms|delivery.timeout.ms|request.timeout.ms]].
  The idempotent producer numbers batches with a [[sequence number|leader epoch|commit offset]] per partition, which keeps order with up to [[5|1|100]] requests in flight.
  When the buffer is full, send() blocks for up to [[max.block.ms|linger.ms|session.timeout.ms]].
explain: Partitioning, the two batch triggers, sequence numbers and the blocking buffer are what producer questions test.
```

```recall
prompt: Walk through what happens between producer.send() and the record being acknowledged, and how you'd tune a producer for high throughput without losing ordering or data.
points:
  - Serialise, choose the partition (key hash or sticky), append to the partition's batch in the accumulator
  - The sender thread sends batches when they fill (batch.size) or linger.ms passes; send() blocks when buffer.memory is full
  - For throughput, raise linger.ms and batch.size and enable compression; the cost is a few milliseconds of latency
  - Retries are bounded by delivery.timeout.ms; the idempotent producer uses producer ids and sequence numbers to avoid duplicates and reordering; errors arrive in the callback
model: |
  send() serialises the record, picks a partition from the key's hash or, without a key, with the sticky partitioner, and appends it to that partition's batch in the record accumulator. A sender thread ships batches to each partition's leader once they reach batch.size or have waited linger.ms, and the callback gets the offset or an error. If brokers fall behind and the buffer fills, send() blocks for up to max.block.ms, which pushes back on the application. For throughput I'd set linger.ms to around 10 to 20 ms, batch.size to 64 KB or more, and lz4 or zstd compression, since brokers pay per request and compression works per batch. I'd keep acks=all and the idempotent producer, which numbers each batch per partition so retries can't duplicate or reorder records even with five requests in flight, set delivery.timeout.ms to how long I'm willing to retry, and always handle the callback's exception.
```

```interview
say: |
  "The collector was slow because it called get() on every send, so each record cost a round trip and the brokers saw one request per record. I'd make sends asynchronous with a callback that records failures, key each event by the id whose order matters, and give the producer linger.ms of about 10 ms with a 64 KB batch.size and zstd compression. That makes each request carry dozens of records, so broker CPU and network drop together, for about 10 ms of latency. Idempotence and acks=all stay on, which keeps retries from duplicating or reordering records, and delivery.timeout.ms says how long we keep trying before we alert. On shutdown I'd flush before close."
followups:
  - q: Does the idempotent producer give you exactly-once delivery end to end?
    a: No. It removes duplicates from retries within one producer session and partition. A restarted application resends unconfirmed records under a new producer id; transactions or an idempotent consumer handle that.
  - q: What happens to ordering if you add partitions to a topic?
    a: Keys map to new partitions (hash mod a different count), so a key's new events can land on a different partition from its old ones and be consumed out of order across the change. Plan partition counts up front or migrate to a new topic.
  - q: When would you keep linger.ms at 0?
    a: For latency-critical, low-rate traffic where every millisecond counts and requests are few anyway. At low rates batches don't fill, so linger mostly adds delay.
weak: |
  Sends synchronously and calls it reliable, doesn't know about linger or batching, and thinks retries are safe without idempotence.
strong: |
  The accumulator and sender thread, keys and the sticky partitioner, linger and batch.size trading latency for broker load, compression per batch, idempotence with sequence numbers and its session limit, delivery.timeout.ms, callbacks and flush on close.
```

```questions
- kind: check
  prompt: Brokers are CPU-bound while their disks and network are mostly idle, and producers send small batches. What is the first producer change to try?
  choices:
    - text: Raise linger.ms and batch.size for bigger batches
      correct: true
    - text: Lower acks to 1 so brokers do less replication work
      why: That trades durability for a small saving and doesn't reduce the request count.
    - text: Add partitions so the requests spread over more brokers
      why: More partitions means smaller batches per partition, which makes it worse.
  explanation: Request count drives broker CPU; bigger batches mean fewer requests.
- kind: check
  prompt: What does the idempotent producer not protect against?
  choices:
    - text: Duplicates when a restarted app resends unconfirmed records
      correct: true
    - text: Duplicates from a retry after a lost acknowledgement
      why: That's exactly what sequence numbers catch.
    - text: Reordering from retries with several requests in flight at once
      why: The broker rejects out-of-sequence batches, keeping order.
  explanation: A restart starts a new producer session; sequence numbers don't carry over.
- kind: check
  prompt: A producer's buffer.memory fills because the brokers are slow. What does send() do?
  choices:
    - text: Blocks for up to max.block.ms, then throws
      correct: true
    - text: Drops the oldest records in the buffer
      why: The producer never drops buffered records to make room.
    - text: Writes the overflow to local disk until the brokers recover
      why: There's no disk spill in the producer.
  explanation: Blocking is the producer's backpressure on the application.
- kind: fire
  prompt: Where do the errors from an asynchronous send() appear?
  choices:
    - text: In the callback or the future
      correct: true
    - text: As an exception thrown from send() itself
      why: Only immediate errors like serialisation or a full buffer throw there.
    - text: In the broker's log only
      why: The client is told, through the callback.
  explanation: Ignore the callback and failures vanish.
- kind: fire
  prompt: Which setting bounds how long the producer keeps retrying a record?
  choices:
    - text: delivery.timeout.ms
      correct: true
    - text: retries (the maximum count)
      why: It's effectively unlimited by default; the time limit is what stops it.
    - text: request.timeout.ms
      why: That bounds one request's wait for a reply; retries carry on after it.
  explanation: delivery.timeout.ms covers buffering, sending and every retry.
- kind: fire
  prompt: How does the producer choose a partition for a record with no key?
  choices:
    - text: It sticks to one partition until the batch fills, then switches
      correct: true
    - text: It hashes the record's value with murmur2 instead of the key
      why: Values aren't hashed for partitioning.
    - text: The broker assigns one when the record arrives
      why: Producers choose partitions.
  explanation: Sticky partitioning gives fuller batches than round robin.
- kind: fire
  prompt: Why does compression work better with larger batches?
  choices:
    - text: Each batch is compressed as one unit, so there's more repetition
      correct: true
    - text: The broker only compresses batches above a size threshold it sets
      why: Producers compress; brokers store as received.
    - text: Larger batches use a stronger codec automatically
      why: The codec is whatever compression.type says.
  explanation: Compression is per batch.
```
