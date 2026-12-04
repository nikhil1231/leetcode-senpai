---
id: design-clickstream
category: design
skill: design
title: 'Pipeline design: clickstream analytics'
minutes: 20
summary: '"Design the pipeline that collects app and web events and powers product analytics" tests ingestion at scale, schemas you don''t control, deduplication and sessions, and cost. The answer is a collector that validates and enriches events into Kafka, a raw bronze table landed every few minutes, streaming sessionisation and deduplication into silver, and batch-built gold tables and a real-time counter for the few metrics that need it. Client clocks, retries from mobile apps, bots, schema drift, PII and the cost of keeping everything are the details that decide it.'
objectives:
  - Clarify event volume, freshness needs, query patterns and privacy constraints
  - Design collection, transport, landing, sessionisation and serving layers
  - Handle duplicates, client clocks, bots, schema drift and PII
  - Estimate storage and compute and choose what to keep and for how long
sources:
  - ['Snowplow documentation: Pipeline architecture', 'https://docs.snowplow.io/docs/fundamentals/']
  - ['Apache Flink documentation: Session windows', 'https://nightlies.apache.org/flink/flink-docs-stable/docs/dev/datastream/operators/windows/#session-windows']
  - ['Akidau et al., The Dataflow model (VLDB 2015)', 'https://research.google/pubs/the-dataflow-model-a-practical-approach-to-balancing-correctness-latency-and-cost-in-massive-scale-unbounded-out-of-order-data-processing/']
---

## 1. Clarify

- **Events**: page and screen views, taps, sign-up and payment funnel steps from Ripple's web app and its iOS and Android apps. About 2 billion events a day, peaking at 60,000 a second; about 1 KB each as JSON.
- **Freshness**: product analysts are fine with 15 minutes to an hour. One thing needs seconds: a live count of sign-ups and funnel drop-off during launches.
- **Queries**: funnels, retention cohorts, sessions per user, feature adoption, mostly over the last 90 days, occasionally over years.
- **Constraints**: events contain user ids and IP addresses (personal data under GDPR). Users who withdraw consent or ask for erasure must disappear. Cost matters: this is the largest dataset the company keeps.

## 2. Architecture

```arch
title: Clickstream pipeline
nodes:
  - {id: apps, label: 'Web and mobile SDKs (batched, retried)', kind: client, x: 0, y: 1}
  - {id: coll, label: 'Collector: validate, enrich, stamp', kind: service, x: 1, y: 1}
  - {id: kafka, label: 'Kafka: raw and bad topics', kind: stream, x: 2, y: 1}
  - {id: bronze, label: 'Bronze (Iceberg, hourly partitions)', kind: storage, x: 3, y: 2}
  - {id: flink, label: 'Flink: dedup, bots, sessions', kind: worker, x: 3, y: 1}
  - {id: live, label: 'Live counters (Druid or ClickHouse)', kind: db, x: 4, y: 0}
  - {id: silver, label: 'Silver: events and sessions', kind: storage, x: 4, y: 1}
  - {id: gold, label: 'Gold: funnels, cohorts (dbt)', kind: storage, x: 5, y: 1}
edges:
  - [apps, coll, HTTPS batches]
  - [coll, kafka, 'valid / invalid']
  - [kafka, bronze, every 5 min]
  - [kafka, flink, seconds]
  - [flink, live, launch metrics]
  - [flink, silver, 'sessions, deduped']
  - [silver, gold, hourly and nightly]
caption: The collector is the only place events enter. Raw events land in bronze for replay; a streaming job cleans and sessionises them into silver; the few real-time metrics go to an OLAP store; everything else is built in batch.
```

**Collection.** SDKs batch events on the device and send them over HTTPS to a stateless **collector** behind a load balancer. Each event carries a client-generated **event id** (a UUID) and the device's timestamp. The collector validates against the event's schema (from a schema registry; tracking plans are versioned), adds the **server receive time**, geo from IP, and parses the user agent, then **truncates the IP**. Invalid events go to a `bad` topic with the reason, not the floor. The collector writes to Kafka with `acks=all` and only then returns 200; SDKs retry on failure.

**Transport.** Kafka with topics keyed by user (or anonymous device) id, so a user's events stay in order on one partition. 48 partitions handle the peak with room to grow.

**Landing.** A sink writes raw events to an Iceberg **bronze** table partitioned by hour of receive time, committing every 5 minutes, compacted hourly. Bronze is the replay source and is kept 13 months.

**Cleaning and sessions.** A Flink job reads the raw topic and:

- **Deduplicates** on event id with a 24-hour state TTL (mobile SDKs retry and resend after reconnecting).
- Flags **bots** by user agent lists and behaviour (inhuman rates).
- **Sessionises** per user with event-time **session windows** of 30 minutes inactivity, emitting a session row (start, end, pages, entry and exit, campaign) and stamping each event with its session id.
- Writes events and sessions to **silver** Iceberg tables, partitioned by event date.

**Serving.** dbt builds **gold** tables hourly and nightly: daily active users, funnels, retention cohorts. Analysts query silver and gold with Trino. The launch dashboard reads a real-time OLAP store (Apache Druid, Pinot or ClickHouse) fed by the Flink job, for second-level counts.

```calc
title: Storage for a year
prompt: 2 billion events a day at about 1 KB of JSON each. Parquet with zstd compresses them to about 12% of that. How many TB does a year of bronze take in Parquet (365 days, 1 TB = 1,000,000,000 KB), before replication by the object store?
answer: 87.6
unit: TB
range: [85, 90]
steps: |
  Per day raw: 2,000,000,000 × 1 KB = **2 TB**. In Parquet: 2 × 0.12 = **0.24 TB a day**.

  × 365 = **87.6 TB** a year. At about $23 per TB-month in standard storage, a year's worth costs about $2,000 a month, which is why bronze moves to a cheaper storage class after 90 days and silver keeps only the columns analysts use.
```

## 3. Correctness and the hard parts

**Duplicates.** At-least-once from device to Kafka is the realistic guarantee: an SDK that didn't see the 200 resends. The event id makes it idempotent downstream: Flink deduplicates in the stream, and gold models count distinct event ids.

**Clocks.** Device clocks are wrong, sometimes by days, and offline apps send old events when they reconnect. The collector keeps three times: the device's event time, the SDK's send time, and the server receive time. Event time is corrected by the offset between send time and receive time (the device's clock skew). Session windows use the corrected time with a watermark bound of a few minutes and allowed lateness of a day; events later than that land in silver flagged as late, not in a session.

**Schema drift.** Teams add and change events constantly. The tracking plan lives in the registry; the collector rejects events that don't match their declared schema version, sending them to `bad`, and a dashboard shows bad events per app version so the owning team notices the same day.

**Privacy.** IPs are truncated at the collector. User ids are pseudonymous in silver and gold. Consent withdrawal is applied by the SDK (no events sent) and by a consent table joined at silver. Erasure requests run a daily Iceberg delete by user id across bronze and silver, then snapshot expiry removes the old files; gold tables are aggregates without user ids, or are rebuilt.

```predict
prompt: The Flink job sessionises on the device's raw timestamp. A user's phone clock is 3 days behind. What happens to their events?
choices:
  - They look 3 days late, past allowed lateness, so they're dropped or flagged
  - They're placed correctly, because Kafka orders each partition by arrival time
  - They create sessions dated 3 days in the future
  - Nothing, because session windows ignore timestamps
answer: 0
reveal: |
  The watermark has moved far past their apparent time, so they're treated as very late. Correcting event time by the device's skew (receive time minus send time) puts them back where they belong.
```

```sort
prompt: Which part of the design deals with each problem?
buckets: ['Event id dedup', 'Clock skew correction', 'Bad topic and registry', 'Daily erasure delete']
items:
  - {text: 'A mobile app resends a batch after losing signal', bucket: 0, why: 'Same event ids, removed in Flink.'}
  - {text: 'A device clock set to 2019 sends events', bucket: 1, why: 'Send and receive times reveal the offset.'}
  - {text: 'A new app version sends checkout_step as a string instead of an integer', bucket: 2, why: 'Rejected with a reason, visible per app version.'}
  - {text: 'A user asks for their data to be removed', bucket: 3, why: 'Deletes by user id, then snapshot expiry.'}
```

```bug
title: Collector request handler
prompt: Which lines lose events, let duplicates through, or keep personal data you shouldn't?
lang: python
code: |
  def collect(batch, request):
      for e in batch.events:
          e["received_at"] = now()
          e["ip"] = request.client_ip
          e["event_id"] = str(uuid4())
          producer.send("raw", key=e["user_id"], value=e)
      return Response(200)
bug: [4, 5, 7]
explain: |
  **Line 4** stores the full IP address, personal data the analytics don't need; truncate it after geo lookup. **Line 5** generates a new event id on the server, so a retried batch gets new ids and dedup can't catch it; the SDK's id must be kept. **Line 7** returns 200 before the sends are acknowledged, so a Kafka failure loses events the SDK thinks were delivered.
fix: |
  def collect(batch, request):
      futures = []
      for e in batch.events:
          e["received_at"] = now()
          e["geo"] = geo_lookup(request.client_ip)
          e["ip"] = truncate(request.client_ip)
          futures.append(producer.send("raw", key=e["user_id"], value=e))   # SDK's event_id kept
      for f in futures: f.get(timeout=5)                                     # acks=all before replying
      return Response(200)
```

## 4. Rollout

Ship the collector and bronze first, dual-running with the existing third-party analytics SDK so numbers can be compared for a month. Then silver with dedup and sessions, and validate session counts against the old tool, explaining differences (bots, dedup) rather than forcing a match. Move dashboards to gold one team at a time. Add the real-time store only for the launch dashboard. Track cost per billion events monthly, and review retention and columns kept quarterly.

```interview
say: |
  "SDKs batch events with a client event id and device timestamp and send them to a stateless collector, which validates against the tracking plan, adds receive time and geo, truncates the IP, and writes to Kafka with acks=all before replying, so the SDK retries anything not stored. Invalid events go to a bad topic with the reason. Raw events land every five minutes in an hourly-partitioned Iceberg bronze table, kept for 13 months as the replay source. A Flink job deduplicates on event id, filters bots, corrects device clock skew using send and receive times, and builds 30-minute session windows in event time into silver. dbt builds funnels and cohorts into gold hourly and nightly. Only the launch dashboard gets a real-time OLAP store. Erasure is a daily delete by user id with snapshot expiry, and the year of bronze is about 90 TB in Parquet."
followups:
  - q: Why not let SDKs write directly to Kafka?
    a: Kafka shouldn't be on the public internet, clients can't be trusted to validate or to hold credentials, and the collector is where enrichment, IP truncation and rate limiting happen.
  - q: Why keep bronze if silver is cleaner?
    a: When sessionisation or bot rules change, or a bug is found, silver is rebuilt from bronze. Kafka's retention is days; bronze is months.
  - q: How would you count daily active users exactly?
    a: Count distinct pseudonymous user ids per day in a gold model built after the day closes, plus allowed lateness. For live estimates, HyperLogLog sketches in the OLAP store.
weak: |
  "Send events to Kafka and dump them into S3." No dedup, no clock handling, no schema enforcement, no privacy, and no idea of the volume or cost.
strong: |
  A validating collector that acknowledges only after Kafka, client event ids for dedup, bronze for replay, event-time sessionisation with clock correction, batch gold with one real-time path, bad-event visibility, privacy by design and a cost estimate.
```

```questions
- kind: check
  prompt: Why must the client generate the event id rather than the collector?
  choices:
    - text: A retried batch then carries the same ids, so duplicates can be removed
      correct: true
    - text: Collectors can't generate UUIDs fast enough at 50,000 events a second
      why: Speed isn't the issue.
    - text: Kafka requires each record to carry a client-generated id
      why: Kafka doesn't need event ids at all.
  explanation: Dedup needs a stable id across retries.
- kind: check
  prompt: Why does the collector wait for Kafka's acknowledgement before replying 200?
  choices:
    - text: So the SDK retries any batch that wasn't stored
      correct: true
    - text: To slow clients down
      why: Pacing isn't the purpose.
    - text: Because Kafka rejects producers that don't wait for acknowledgements
      why: Kafka doesn't require it.
  explanation: The 200 is a promise that the data is durable.
- kind: check
  prompt: How does the design correct a device's wrong clock?
  choices:
    - text: Using the gap between the SDK's send time and receive time
      correct: true
    - text: By ignoring device time and using only the server's receive time
      why: Offline events would then be placed at reconnect time.
    - text: By asking the device to sync its clock
      why: Apps can't control the device clock.
  explanation: Both times are recorded so skew can be measured.
- kind: fire
  prompt: Where do invalid events go?
  choices:
    - text: A bad topic with the reason, per app version
      correct: true
    - text: They're dropped at the collector and counted in a metric
      why: Then nobody fixes the app.
    - text: Into bronze with the valid ones, marked with a flag
      why: That pollutes downstream tables.
  explanation: Make schema drift visible the same day.
- kind: fire
  prompt: What window type groups a user's events into visits?
  choices:
    - text: Session windows with an inactivity gap
      correct: true
    - text: Tumbling one-hour windows, keyed by user id
      why: Visits don't align with hours.
    - text: Sliding windows of 30 minutes per user
      why: Overlapping windows would double-count visits.
  explanation: A session ends after a gap.
- kind: fire
  prompt: Why is the IP address truncated at the collector?
  choices:
    - text: It's personal data that analytics don't need after geo lookup
      correct: true
    - text: To make events smaller and cheaper to store in bronze
      why: The saving is trivial.
    - text: Kafka can't store full IPv6 addresses in a record key
      why: It stores any bytes.
  explanation: Collect only what's needed.
```
