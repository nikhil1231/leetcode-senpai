---
id: design-fraud-features
category: design
skill: design
title: 'Pipeline design: real-time fraud features'
minutes: 20
summary: '"Design the feature pipeline for a fraud model that scores card payments in real time" tests streaming state, freshness and training and serving consistency together. The answer is Flink computing per-card and per-merchant features from payment events with event-time windows, writing them to a low-latency online store that the scoring service reads within its latency budget, and logging the same features to the lakehouse so training uses exactly what serving saw. Late data, hot keys, backfills of new features and the failure mode when features are missing are the details that decide it.'
objectives:
  - Clarify latency, freshness, feature definitions and scale
  - Design streaming feature computation with state, windows and an online store
  - Keep training and serving consistent with logged features and point-in-time joins
  - Handle hot keys, late data, backfills and missing features safely
sources:
  - ['Uber Engineering: Meet Michelangelo, Uber''s machine learning platform', 'https://www.uber.com/blog/michelangelo-machine-learning-platform/']
  - ['Feast documentation: Point-in-time joins', 'https://docs.feast.dev/getting-started/concepts/point-in-time-joins']
  - ['Apache Flink documentation: Windows', 'https://nightlies.apache.org/flink/flink-docs-stable/docs/dev/datastream/operators/windows/']
---

## 1. Clarify

- **The decision**: the payments service calls a fraud scorer during authorisation. The scorer's budget is **50 ms** at p99, of which feature lookup gets 10 ms.
- **Features**: per card: number and sum of payments in the last 5 minutes, 1 hour and 24 hours; distinct merchants in the last hour; minutes since the previous payment; whether the device is new. Per merchant: decline rate over the last 15 minutes.
- **Freshness**: a card's features should include payments up to a few seconds ago; fraud often comes in bursts within a minute.
- **Scale**: 5,000 payments a second at peak, 50 million active cards.
- **Training**: the model retrains weekly on months of labelled payments (chargebacks arrive weeks later).

## 2. Architecture

```arch
title: Streaming fraud features
nodes:
  - {id: pay, label: 'Payments service', kind: service, x: 0, y: 1}
  - {id: kafka, label: 'Kafka: payment events, keyed by card', kind: stream, x: 1, y: 1}
  - {id: flink, label: 'Flink: per-card and per-merchant features', kind: worker, x: 2, y: 1}
  - {id: online, label: 'Online store (Redis or DynamoDB)', kind: cache, x: 3, y: 0}
  - {id: scorer, label: 'Fraud scorer', kind: service, x: 1, y: 0}
  - {id: log, label: 'Feature log (Iceberg)', kind: storage, x: 3, y: 2}
  - {id: train, label: 'Training: point-in-time joins with labels', kind: worker, x: 4, y: 2}
edges:
  - [pay, scorer, 'score(payment)']
  - [scorer, online, 'get features, 10 ms']
  - [pay, kafka, payment event]
  - [kafka, flink, seconds]
  - [flink, online, upsert per key]
  - [scorer, log, features used + score]
  - [log, train, weekly]
caption: Features are computed from the event stream and served from a key-value store within the scoring budget. The scorer logs the exact features it used, so training sees what serving saw.
```

**Computing features.** A Flink job reads payment events keyed by card id. For count and sum over 5 minutes, 1 hour and 24 hours, sliding windows would keep each event in hundreds of windows. Instead, each card's state holds **per-minute buckets** for the last 24 hours (a ring of 1,440 small counters, or coarser buckets for older time), and each event updates its bucket and recomputes the window sums. "Minutes since last payment" and "new device" are plain keyed state. State lives in RocksDB with incremental checkpoints and a TTL of 25 hours.

**Serving.** After each event, the job upserts the card's feature vector into the **online store**, Redis or DynamoDB, keyed by card id, at single-digit millisecond reads. The scorer reads it by key.

**The current payment.** A feature computed from the stream can't include the payment being scored: the scorer runs before the event is published. The scorer adds request-time features itself ("this amount compared with the card's 24-hour average") from the stored vector and the request.

**Logging.** The scorer writes the exact feature vector it used, the model version and the score to a feature log in the lakehouse, keyed by payment id.

```calc
title: Online store size
prompt: 50 million active cards each have a feature vector of about 200 bytes, stored with about 100 bytes of key and overhead. With 2 replicas, roughly how much memory does the online store need, in GB?
answer: 30
unit: GB
range: [29, 31]
steps: |
  Per card: 200 + 100 = **300 bytes**. 50,000,000 × 300 = 15 GB.

  With 2 replicas: **30 GB**. Writes are 5,000 a second at peak (one upsert per payment), which a small Redis cluster or DynamoDB on demand handles comfortably.
```

## 3. Correctness and the hard parts

**Training and serving skew.** If training recomputes features with a batch job, small differences in windows, time zones or late data mean the model learns from numbers it never sees in production. Training uses the **logged** features joined to chargeback labels by payment id. For a new feature that has no log yet, a backfill computes it with a **point-in-time join**: for each historical payment, the feature value as of that payment's timestamp, never later. The same Flink job run in batch mode over the bronze payment history gives identical logic.

**Late and out-of-order events.** Features use event time with a small watermark bound (5 seconds). A payment arriving later still updates the card's buckets; it simply missed any scoring that happened before it arrived, which is also what would happen in production next time.

**Hot keys.** A merchant like a large marketplace can see hundreds of payments a second. Per-merchant features are pre-aggregated per subtask over 1-second slices before the keyBy, so the merchant's subtask merges partial counts instead of every event.

**When features are missing or stale.** The online store is down or the job is behind. The scorer must still answer in 50 ms: it falls back to a model trained without streaming features, plus rule-based checks, and marks the decision. The job's lag and the age of each feature vector (a timestamp in it) are monitored; scoring with features older than a minute counts as degraded.

```predict
prompt: A data scientist trains the fraud model on features recomputed by a nightly Spark job over all payments, including payments that happened after each training example. Offline AUC is excellent; in production it's much worse. Why?
choices:
  - The training features leaked future information that serving never has
  - Spark computes sums with less precision than Flink, so the features drift
  - The online store compresses features
  - Nightly jobs always produce worse models
answer: 0
reveal: |
  A 24-hour count computed over the whole day includes payments after the one being scored, often the fraud burst itself. Point-in-time correctness, or using logged serving features, gives training only what was known at the moment of each decision.
```

```order
prompt: Put the life of one payment's features in order.
items:
  - The payments service calls the scorer, which reads the card's vector from the online store
  - The scorer adds request-time features, scores, and logs the vector and score
  - The payment event is published to Kafka, keyed by card id
  - Flink updates the card's per-minute buckets and upserts the new vector
  - Weeks later, the chargeback label is joined to the logged vector for training
explain: |
  The score is computed from features as of just before this payment, which is exactly what the log records. The stream then updates the vector for the next payment. Labels arrive much later and join on payment id.
```

```sort
prompt: Which part of the design handles each problem?
buckets: ['Per-minute buckets in keyed state', 'Feature log for training', 'Pre-aggregation before keyBy', 'Fallback model']
items:
  - {text: 'A 24-hour sliding window would put each event in 1,440 windows', bucket: 0, why: 'Update one bucket and sum.'}
  - {text: 'The model trains on numbers that differ subtly from what production computes', bucket: 1, why: 'Train on exactly what serving used.'}
  - {text: 'One marketplace merchant overloads a single subtask', bucket: 2, why: 'Partial counts per slice, merged per merchant.'}
  - {text: 'The online store times out during authorisation', bucket: 3, why: 'Score without streaming features and mark it.'}
```

## 4. Rollout

Ship the pipeline in shadow mode first: compute and serve features, have the scorer log them alongside the current model's decisions, and compare the new model's scores on live traffic without acting on them. Validate a sample of online feature values against a point-in-time batch computation each day. Then switch a small share of traffic, watching approval rates, fraud losses and scoring latency, before full rollout. Every new feature goes through the same path: backfill with point-in-time correctness, shadow, then use.

```interview
say: |
  "Payment events go to Kafka keyed by card. A Flink job keeps each card's recent activity in RocksDB as per-minute buckets for 24 hours, so counts and sums over 5 minutes, an hour and a day are cheap to update, and upserts each card's feature vector into Redis after every event. The scorer reads the vector in a few milliseconds, adds request-time features like this amount against the 24-hour average, scores, and logs exactly what it used to Iceberg. Training uses those logged vectors joined to chargebacks, so there's no training and serving skew; new features are backfilled with point-in-time joins by running the same job over history. Merchant features are pre-aggregated to handle marketplaces. If Redis is slow or the job falls behind, the scorer uses a fallback model and rules, and feature age is monitored."
followups:
  - q: Why not compute features inside the scorer by querying the payments database?
    a: A 24-hour aggregate per card on every authorisation is far too slow and loads the database. Precomputing in the stream turns it into a key lookup.
  - q: What freshness does this give?
    a: Kafka plus Flink processing is typically under a second or two, so a payment a few seconds ago is included; within-second bursts are handled by request-time features in the scorer.
  - q: How do you add a new feature?
    a: Add it to the job, backfill historical values point-in-time over bronze for training, deploy with a savepoint so existing state is kept, shadow it, then let the model use it.
weak: |
  A nightly batch of features loaded into a cache, or querying the database at request time; training on recomputed features with future leakage; no fallback when features are missing.
strong: |
  Event-time streaming features with efficient keyed state, an online key-value store within the latency budget, request-time features, logged features for training with point-in-time backfills, hot-key handling, and a defined degraded mode.
```

```questions
- kind: check
  prompt: Why does the design keep per-minute buckets in state instead of using sliding windows?
  choices:
    - text: A 24-hour window sliding by the minute puts each event in 1,440 windows
      correct: true
    - text: Flink doesn't support sliding windows on keyed streams with state TTL
      why: It does; they're just expensive here.
    - text: Buckets make the features exact to the millisecond, unlike sliding windows
      why: They're coarser, which is acceptable.
  explanation: Cost per event stays constant.
- kind: check
  prompt: How does the design avoid training and serving skew?
  choices:
    - text: Training uses the feature vectors logged at decision time
      correct: true
    - text: Training recomputes features nightly with Spark
      why: That's how skew and leakage creep in.
    - text: The online store is snapshotted weekly and the snapshot is used for training
      why: A snapshot only has current values, not values at each payment.
  explanation: Train on exactly what serving saw.
- kind: check
  prompt: Why can't streaming features include the payment currently being scored?
  choices:
    - text: The scorer runs before the payment's event is published
      correct: true
    - text: Flink drops the latest event in each window until the watermark passes it
      why: It doesn't.
    - text: Redis can't store the latest value until the window closes
      why: It stores whatever is written.
  explanation: Request-time features cover the current payment.
- kind: fire
  prompt: What is a point-in-time join for?
  choices:
    - text: Getting each example's features as of its own timestamp
      correct: true
    - text: Joining features at the time the training job runs
      why: That leaks the future.
    - text: Joining two streams within a bounded time interval of each other
      why: That's a streaming interval join.
  explanation: It prevents leakage in backfills.
- kind: fire
  prompt: What should the scorer do if the online store times out?
  choices:
    - text: Use a fallback model and rules, and mark the decision
      correct: true
    - text: Decline every payment until the store is healthy again
      why: That turns a store outage into a payments outage.
    - text: Wait until the store responds, however long the payment takes
      why: The 50 ms budget doesn't allow it.
  explanation: Define the degraded mode up front.
- kind: fire
  prompt: How are per-merchant features kept from overloading one subtask for a huge merchant?
  choices:
    - text: Pre-aggregate per subtask before the keyBy, then merge
      correct: true
    - text: Increase the whole job's parallelism until the merchant's subtask keeps up
      why: One key still goes to one subtask.
    - text: Drop or sample events for that merchant above a set rate
      why: That makes its features wrong.
  explanation: Partial aggregation spreads the hot key's work.
```
