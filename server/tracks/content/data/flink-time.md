---
id: flink-time
category: flink
skill: flink
title: Event time, watermarks and windows
minutes: 18
summary: Stream results should depend on when things happened, not when the job saw them. Flink tracks event time with watermarks, a running claim that no older events are expected. The out-of-orderness bound trades latency for completeness, allowed lateness updates results for stragglers, and side outputs keep what's later still. Idle partitions can stall watermarks for the whole job. Tumbling, sliding and session windows cover most aggregations.
objectives:
  - Explain event time versus processing time and why event time gives repeatable results
  - Explain how watermarks are generated, combined across inputs, and stalled by idle sources
  - Choose an out-of-orderness bound, allowed lateness and side outputs for a use case
  - Choose between tumbling, sliding and session windows
sources:
  - ['Apache Flink documentation: Timely stream processing', 'https://nightlies.apache.org/flink/flink-docs-stable/docs/concepts/time/']
  - ['Apache Flink documentation: Generating watermarks', 'https://nightlies.apache.org/flink/flink-docs-stable/docs/dev/datastream/event-time/generating_watermarks/']
  - ['Apache Flink documentation: Windows', 'https://nightlies.apache.org/flink/flink-docs-stable/docs/dev/datastream/operators/windows/']
---

> [!story] The minute that never closed
> Ripple's per-minute card-spend totals feed the fraud team's dashboard. One night the dashboard froze at 02:14 and stayed there for 40 minutes, while the job showed no errors and normal throughput. One of the 24 Kafka partitions had stopped receiving events after a producer was redeployed with a new key scheme. With no events, that partition's watermark stopped at 02:14, and since a window can only close when every input has passed it, no window after 02:14 ever closed.

## Event time and processing time

**Processing time** is the clock on the machine when the operator handles a record. **Event time** is the timestamp in the record: when the card was charged. They differ because of network delays, mobile devices that were offline, retries, and replays of old data.

Windows by processing time are simple and fast, but the result depends on when the job ran. Replay yesterday's data and every event lands in the current minute. Windows by event time give the same result whether the data arrives live, late or in a backfill. For anything you'd reconcile or audit, use event time.

## Watermarks

The trouble with event time is knowing when a window is complete. A **watermark** with timestamp *t* is a claim flowing through the stream: "no more events with timestamps at or before *t* are expected". When an operator's watermark passes the end of a window, the window fires.

The usual generator is **bounded out-of-orderness**: watermark = highest event time seen minus a bound, say 10 seconds. Events up to 10 seconds out of order are counted; anything later than that arrives after its window fired and is **late**.

The bound is the main dial:

- **Small bound**: results come out soon after the window ends, but more events are late.
- **Large bound**: almost nothing is late, but every result waits that long.

Choose it from the measured delay distribution: if 99.9% of events arrive within 8 seconds, a bound of about 10 seconds is reasonable.

```sim
name: watermarks
title: One-minute windows over an out-of-order stream
intro: '25 card payments across five one-minute windows. Most arrive a few seconds late, a few are minutes late. Change the out-of-orderness bound, allowed lateness and the side output, and see when windows fire, how often they change, and what is lost.'
challenges:
  - {text: 'With no bound and no lateness, see events dropped', metric: dropped, op: '>', value: 0, and: [{metric: bound, op: '==', value: 0}, {metric: lateness, op: '==', value: 0}]}
  - {text: 'Make every window''s first result complete, whatever it costs in delay', metric: complete, op: '==', value: 5}
  - {text: 'Lose no events while keeping the bound at 10 s or less', metric: dropped, op: '==', value: 0, and: [{metric: bound, op: '<=', value: 10}]}
takeaway: |
  The bound sets how long every result waits. Allowed lateness and side outputs deal with the few stragglers without making everything wait for them. A small bound plus lateness gives fast first results that get corrected.
```

## Late events

Three tools, often combined:

- **Allowed lateness** keeps a window's state for a while after it fires. A late event within that time updates the result and the window **fires again** with the corrected value. Downstream must handle updates: upserts by window key, not appends.
- **Side output for late data** (`sideOutputLateData`) sends events too late even for that to a separate stream, where you can log them, count them or fold them into a daily correction.
- **Doing nothing**: late events are dropped silently. Flink counts them in the `numLateRecordsDropped` metric. Watch it.

```predict
prompt: A job reads a 24-partition topic. One partition stops receiving events. Its watermark is stuck at 02:14 while the others reach 02:50. What is the job's watermark after the keyBy?
choices:
  - 02:14, because a watermark is the minimum across inputs
  - 02:50, because Flink ignores a partition that sends no events
  - The average of all 24 partitions' watermarks, weighted by traffic
  - It's undefined until the partition receives an event
answer: 0
reveal: |
  An operator takes the minimum watermark across its input channels, so one stuck input holds back every window downstream. That's Ripple's frozen dashboard. withIdleness(Duration.ofMinutes(1)) on the watermark strategy marks a source split idle after a minute without events, and idle inputs are left out of the minimum until they wake.
```

## Watermarks across parallel inputs

Watermarks are generated per source split, ideally per Kafka partition (the Kafka source does this). Each operator takes the **minimum** across its inputs, because it can only promise what every input promises. Two consequences:

- **Idle partitions stall everything.** Use `withIdleness(...)`.
- **One far-behind partition**, for example while catching up, holds back the whole job's windows. **Watermark alignment** (`withWatermarkAlignment`) pauses reading from splits that are too far ahead, so state doesn't pile up waiting for the slow one.

## Window types

| Window | Shape | Use |
|---|---|---|
| **Tumbling** | Fixed size, no overlap: 12:00–12:01, 12:01–12:02 | Per-minute totals |
| **Sliding** (hopping) | Fixed size, overlapping: 5 minutes every 1 minute | Moving averages; each event is in size/slide windows |
| **Session** | Closes after a gap with no events, per key | User sessions, bursts of activity |
| **Global** with a trigger | One window per key; you decide when it fires | Count-based or custom logic |

Sliding windows cost more than they look: a 1-hour window sliding every minute keeps each event in 60 windows. Pre-aggregating per minute and summing 60 minutes is far cheaper, and Flink does this pane sharing for you in Flink SQL's `HOP` (and the `CUMULATE` window for growing windows).

```calc
title: Copies of each event in a sliding window
prompt: A sliding window is 1 hour long and slides every 30 seconds. In how many windows is each event counted?
answer: 120
unit: windows
range: [120, 120]
steps: |
  Window size divided by slide: 3,600 / 30 = **120** windows contain each event. With per-window state that's 120 updates per event, which is why pane sharing (aggregating each 30 seconds once and combining panes) matters.
```

```sort
prompt: Which window fits each question?
buckets: ['Tumbling', 'Sliding', 'Session']
items:
  - {text: 'Total card spend per merchant for each calendar minute', bucket: 0, why: 'Fixed, non-overlapping periods.'}
  - {text: 'A user''s payments in the last 10 minutes, updated every minute', bucket: 1, why: 'Overlapping windows that move forward.'}
  - {text: 'How long each customer stays in the app between 15-minute gaps of no activity', bucket: 2, why: 'Defined by gaps, per key.'}
  - {text: 'Hourly settlement totals for reconciliation', bucket: 0, why: 'Each payment counts in exactly one hour.'}
```

```bug
title: Per-minute card spend
prompt: Which lines make this job wrong on replay, or freeze when a partition goes quiet?
lang: java
code: |
  var wm = WatermarkStrategy
      .<Payment>forBoundedOutOfOrderness(Duration.ofSeconds(10))
      .withTimestampAssigner((p, ts) -> p.chargedAt());
  env.fromSource(kafka, wm, "payments")
      .keyBy(Payment::cardId)
      .window(TumblingProcessingTimeWindows.of(Duration.ofMinutes(1)))
      .aggregate(new SpendSum())
      .sinkTo(appendOnlySink);
bug: [3, 6]
explain: |
  **Line 3** builds the strategy without `withIdleness`, so a quiet partition freezes every window, Ripple's incident. **Line 6** uses processing-time windows, so the event timestamps and watermarks are ignored entirely and a replay puts everything in the current minute.
fix: |
  var wm = WatermarkStrategy
      .<Payment>forBoundedOutOfOrderness(Duration.ofSeconds(10))
      .withTimestampAssigner((p, ts) -> p.chargedAt())
      .withIdleness(Duration.ofMinutes(1));
  env.fromSource(kafka, wm, "payments")
      .keyBy(Payment::cardId)
      .window(TumblingEventTimeWindows.of(Duration.ofMinutes(1)))
      .aggregate(new SpendSum())
      .sinkTo(appendOnlySink);
```

```faded
title: Fill in the event-time facts
prompt: Fill each gap from memory.
text: |
  A watermark of t says no more events at or before [[t|t plus the bound|the window start]] are expected.
  With bounded out-of-orderness, the watermark is the highest event time seen [[minus the bound|plus the bound|divided by the parallelism]].
  An operator's watermark is the [[minimum|maximum|average]] of its inputs' watermarks.
  Events too late even for allowed lateness can go to a [[side output|dead-letter topic automatically|new window]].
explain: The definition, the generator, the minimum rule and the late-data paths cover nearly every watermark question.
```

```recall
prompt: An interviewer asks, "How does Flink decide when a one-minute event-time window is complete, and what happens to events that arrive after that?"
points:
  - Watermarks claim no older events are expected; with bounded out-of-orderness they trail the highest event time by the bound
  - A window fires when the watermark passes its end; operators take the minimum watermark across inputs, so idle partitions need withIdleness
  - The bound trades latency for completeness; allowed lateness updates results, which downstream must upsert
  - Later events go to a side output or are dropped and counted in numLateRecordsDropped
model: |
  Flink uses watermarks: a watermark of t says no more events at or before t are expected. With bounded out-of-orderness, it's the highest event time seen minus a bound, say 10 seconds, chosen from the measured delay distribution. When the watermark passes the end of a window, it fires. Each operator takes the minimum watermark of its inputs, so one idle Kafka partition would freeze every window; withIdleness takes quiet inputs out of the minimum. The bound trades latency against completeness. For stragglers, allowed lateness keeps the window's state and fires an updated result, so the sink has to upsert by window. Anything later still goes to a side output instead of being dropped silently, and I'd alert on the late-records metric.
```

```interview
say: |
  "For per-minute spend I'd use event-time tumbling windows, so a replay or a backlog gives the same totals as live processing. The watermark would trail the highest event time by about 10 seconds, based on the measured arrival delays, with withIdleness so a quiet partition can't freeze the dashboard. Allowed lateness of a few minutes lets stragglers correct a window; the sink upserts by card and minute, so corrections overwrite. Anything later goes to a side output that feeds a daily correction job, and I'd alert on dropped late records."
followups:
  - q: Why not just use a huge bound and avoid late data?
    a: Every result would wait that long. A fraud dashboard needs numbers within seconds; a small bound plus lateness gives fast first results and corrections.
  - q: What does watermark alignment do?
    a: It pauses splits whose watermark is too far ahead of the slowest, so fast partitions don't pile up window state while the job waits for the slow one.
  - q: What's the cost of a sliding window?
    a: Each event is in size/slide windows. Pane sharing aggregates each slide once and combines the panes.
weak: |
  Uses processing time, doesn't know watermarks are a minimum across inputs, and has no plan for late events.
strong: |
  Event versus processing time, bounded out-of-orderness, the minimum rule and idleness, lateness with upserting sinks, side outputs and metrics, and the window shape for the question.
```

```questions
- kind: check
  prompt: Why are event-time windows preferred for reconciliation totals?
  choices:
    - text: The result is the same live, late or in a backfill
      correct: true
    - text: They fire sooner than processing-time windows, so totals arrive earlier
      why: They usually fire later, after the watermark passes.
    - text: They need no watermarks and so have less to configure
      why: Event-time windows depend on watermarks.
  explanation: Results depend on the data, not when the job ran.
- kind: check
  prompt: Increasing the out-of-orderness bound from 5 s to 60 s does what?
  choices:
    - text: Fewer late events, but every result waits about 55 s longer
      correct: true
    - text: Fewer late events at no cost
      why: Every window waits for the bound.
    - text: Results arrive sooner because fewer events are late and need corrections
      why: The watermark moves later, so windows fire later.
  explanation: The bound trades latency for completeness.
- kind: check
  prompt: A job's windows stop firing although throughput looks normal. One Kafka partition has received no events for an hour. Why?
  choices:
    - text: The watermark is the minimum of its inputs, and the idle one is stuck
      correct: true
    - text: The JobManager pauses windows when a partition is empty
      why: Nothing pauses; the watermark is stuck.
    - text: Kafka pauses every partition of the topic when one of them goes idle
      why: The other partitions keep delivering.
  explanation: withIdleness fixes it.
- kind: fire
  prompt: What does allowed lateness do?
  choices:
    - text: Keeps the window's state so late events update the result
      correct: true
    - text: Delays the window's first firing by the allowed lateness
      why: The first firing is when the watermark passes the end.
    - text: Sends late events to a side output instead of the main stream
      why: That's sideOutputLateData.
  explanation: The window fires again with the correction.
- kind: fire
  prompt: A 10-minute window sliding every minute puts each event in how many windows?
  choices:
    - text: '10'
      correct: true
    - text: '1'
      why: That's a tumbling window.
    - text: '600'
      why: That would be a one-second slide.
  explanation: Size divided by slide.
- kind: fire
  prompt: Which window type closes after a gap with no events for a key?
  choices:
    - text: Session
      correct: true
    - text: Tumbling
      why: Tumbling windows have fixed boundaries.
    - text: Sliding
      why: Sliding windows have fixed size.
  explanation: Sessions are defined by inactivity.
- kind: fire
  prompt: Which metric counts events Flink discarded as too late?
  choices:
    - text: numLateRecordsDropped
      correct: true
    - text: backPressuredTimeMsPerSecond
      why: That counts time spent waiting for downstream buffers.
    - text: currentInputWatermark
      why: That's the watermark itself.
  explanation: Watch it, because dropping is silent otherwise.
```
