---
id: spark-performance
category: spark
skill: spark
title: Skew, memory and tuning Spark jobs
minutes: 18
summary: A Spark stage is as slow as its slowest task. Data skew, where one key holds a large share of the rows, gives one task most of the work, and no amount of extra executors helps. Adaptive query execution (on by default since Spark 3.2) coalesces small shuffle partitions, splits skewed ones and switches joins at runtime; salting is the manual fix. Executors fail from memory pressure in predictable ways, spills show where, and small files slow both writes and later reads. The Spark UI's stage page tells you which problem you have.
objectives:
  - Recognise skew from task metrics and fix it with AQE, broadcasting or salting
  - Explain what adaptive query execution changes at runtime
  - Diagnose spill, executor OOM and driver OOM, and size executors sensibly
  - Avoid the small-files problem and use dynamic allocation and speculation well
sources:
  - ['Apache Spark documentation: Adaptive query execution', 'https://spark.apache.org/docs/latest/sql-performance-tuning.html#adaptive-query-execution']
  - ['Apache Spark documentation: Tuning Spark', 'https://spark.apache.org/docs/latest/tuning.html']
  - ['Apache Spark documentation: Configuration (dynamic allocation)', 'https://spark.apache.org/docs/latest/configuration.html#dynamic-allocation']
---

> [!story] 199 tasks in a minute, one in an hour
> Ripple's monthly merchant statement job joins 2 billion payments to merchant data by `merchant_id`. It usually takes 15 minutes. In December it ran for over an hour and then an executor died with an out-of-memory error. The Spark UI showed 199 tasks of the join stage finished in under a minute each, and one still running. A single marketplace merchant had 30% of December's payments, and every one of its rows had gone to the same task.

## The slowest task decides

A stage finishes when its last task does. If the work is spread evenly, adding cores makes it faster. If one task has much more data than the rest, the stage waits for that task while the cluster sits idle.

On the Spark UI's stage page, the **summary metrics** table shows the distribution of task duration, shuffle read size and spill. Skew looks like a **max far above the 75th percentile**: median 20 seconds, max 40 minutes; median shuffle read 100 MB, max 30 GB.

Skew comes from real data: a marketplace merchant, a null or empty-string key, a default country, a bot user. Check the key distribution with a quick `groupBy(key).count().orderBy(desc("count"))`.

## Fixing skew

- **Broadcast the small side** if it's small enough. Then the big side isn't shuffled by key at all, and skew in the key doesn't matter.
- **AQE skew join** (`spark.sql.adaptive.skewJoin.enabled`, on by default). After the shuffle, AQE sees partition sizes. A partition more than 5 times the median and over 256 MB is split into several tasks, and the matching partition on the other side is copied to each.
- **Salting**: add a random number 0 to *n*−1 to the hot side's key, explode the other side into *n* copies with each salt, join on (key, salt). The hot key's rows spread over *n* tasks. It works anywhere, including aggregations (aggregate by key and salt, then by key), at the cost of copying the small side *n* times.
- **Handle the junk key separately**: filter nulls out and process them on their own.

```sim
name: skew
title: One hot merchant in a 200-partition join
intro: 'A join of 2 billion rows over 200 shuffle partitions on 50 cores. Change how much of the data one key has, and try the fixes, watching the slowest task against the median.'
challenges:
  - {text: 'With 30% of rows on one key, see the slowest task over 50 times the median', metric: ratio, op: '>', value: 50, and: [{metric: hot, op: '>=', value: 30}, {metric: fixed, op: '==', value: 0}]}
  - {text: 'Bring the stage under 30 seconds with salting, with 30% or more on one key', metric: stage, op: '<', value: 30, and: [{metric: salt, op: '==', value: 1}, {metric: hot, op: '>=', value: 30}]}
  - {text: 'Do the same with AQE''s skew join', metric: stage, op: '<', value: 30, and: [{metric: aqe, op: '==', value: 1}, {metric: hot, op: '>=', value: 30}]}
takeaway: |
  Skew is one task with most of the work; more executors don't help. Broadcasting removes the shuffle, AQE splits big partitions automatically, and salting spreads a hot key by hand at the cost of copying the other side.
```

## Adaptive query execution

AQE (`spark.sql.adaptive.enabled`, default since Spark 3.2) re-plans at each shuffle boundary using the real sizes of the data just written:

- **Coalescing shuffle partitions**: 200 partitions of a few MB each become a handful of right-sized ones, so you rarely need to tune `spark.sql.shuffle.partitions` by hand. It aims for `advisoryPartitionSizeInBytes` (64 MB).
- **Switching join strategy**: if one side turned out smaller than the broadcast threshold after filtering, a planned sort-merge join becomes a broadcast join.
- **Skew join splitting**, above.

AQE only acts after a shuffle; it can't fix a scan that reads too much.

## Memory, spill and OOM

Each executor's heap is split, roughly, into **execution memory** (shuffles, joins, sorts, aggregations) and **storage memory** (cached data), which borrow from each other (`spark.memory.fraction`, 0.6 of the heap). Off-heap there's **overhead** (`spark.executor.memoryOverhead`, 10% or at least 384 MB) for the JVM, Python workers and network buffers.

- **Spill**: when execution memory runs out, Spark writes sorted runs to disk and merges them later. The stage page shows "Spill (memory)" and "Spill (disk)". Some spill is fine; heavy spill means partitions are too big.
- **Executor OOM**, or a container killed for exceeding its memory limit: one partition is too large (skew), a broadcast is too big, or Python workers use more than the overhead allows. Fix the partition size first; then raise memory or overhead.
- **Driver OOM**: `collect()` or `toPandas()` on big results, or broadcasting a table the driver must first collect.

Executors of about **4–5 cores** with memory to match are a common starting point. Very large executors suffer long GC pauses; very small ones waste per-executor overhead and broadcast copies.

```calc
title: Partitions for a big shuffle
prompt: A shuffle writes 1.6 TB. You want shuffle partitions of about 200 MB. How many partitions should the stage have (with 1 TB = 1,000,000 MB)?
answer: 8000
unit: partitions
range: [7500, 8500]
steps: |
  1,600,000 MB / 200 MB = **8,000 partitions**. The default 200 would give 8 GB per task, which spills heavily or runs out of memory. With AQE you'd set the initial partition number high (`spark.sql.adaptive.coalescePartitions.initialPartitionNum`) and let it coalesce down.
```

## Small files, dynamic allocation and speculation

- **Small files**: writing with 2,000 tasks into 50 date partitions can create 100,000 files of a few MB each. Every later reader pays to list and open them. Repartition by the partition column before writing (`df.repartition("event_date")`), set `maxRecordsPerFile`, or let the table format compact (the next lesson).
- **Dynamic allocation** adds executors when tasks queue and removes idle ones. It needs shuffle data to survive removed executors: the external shuffle service, or `spark.dynamicAllocation.shuffleTracking.enabled` on Kubernetes.
- **Speculation** (`spark.speculation`) starts a second copy of tasks much slower than the median and uses whichever finishes first. It helps with a bad node, not skew: the copy of a skewed task is just as slow. Your writes must tolerate two attempts, which committers handle for files.

```predict
prompt: A stage has one task that takes 40 minutes while the other 199 take 30 seconds. The slow task's shuffle read is 30 GB, the others about 100 MB. You enable speculation. What happens?
choices:
  - Nothing useful; the speculative copy reads the same 30 GB and is just as slow
  - The stage finishes in about 30 seconds, because the copy runs on a faster node
  - The 30 GB is split between the original and the copy
  - Speculation turns on AQE skew handling automatically
answer: 0
reveal: |
  Speculation helps when a task is slow because of its node: a bad disk, a noisy neighbour. This task is slow because of its data. Only splitting the data helps: AQE skew join, salting, or broadcasting the other side.
```

```sort
prompt: What does each symptom point to?
buckets: ['Skew', 'Partitions too big everywhere', 'Small files', 'Driver memory']
items:
  - {text: 'Task duration max 40 min, 75th percentile 30 s', bucket: 0, why: 'One task has most of the data.'}
  - {text: 'Every task in the stage spills several GB to disk', bucket: 1, why: 'Not one outlier: the partitions are all too large.'}
  - {text: 'Listing the table takes longer than reading it', bucket: 2, why: 'Too many tiny files.'}
  - {text: 'The job dies with OutOfMemoryError in the driver after toPandas()', bucket: 3, why: 'The whole result was pulled to one process.'}
```

```bug
title: The monthly statement job
prompt: Which settings or lines make skew, OOM or small files worse?
lang: python
code: |
  spark.conf.set("spark.sql.adaptive.enabled", "false")
  spark.conf.set("spark.sql.autoBroadcastJoinThreshold", "-1")
  stmts = payments.join(merchants, "merchant_id")              # merchants: 40 MB
  stmts = stmts.repartition(2000)
  stmts.write.partitionBy("merchant_id").parquet("s3://lake/statements")
bug: [1, 2, 4]
explain: |
  **Line 1** turns off AQE, losing skew-join splitting and partition coalescing. **Line 2** disables broadcasting, so the 40 MB merchants table is shuffled with the 2 billion payments, which is what made the hot merchant's task huge. **Line 4** repartitions randomly into 2,000 tasks before a write partitioned by merchant, so every task writes a file into nearly every merchant directory: millions of small files.
fix: |
  spark.conf.set("spark.sql.adaptive.enabled", "true")
  spark.conf.set("spark.sql.autoBroadcastJoinThreshold", str(64 * 1024 * 1024))
  stmts = payments.join(F.broadcast(merchants), "merchant_id")
  stmts = stmts.repartition("merchant_id")                    # one writer per merchant directory
  stmts.write.partitionBy("merchant_id").parquet("s3://lake/statements")
```

```faded
title: Fill in the tuning facts
prompt: Fill each gap from memory.
text: |
  On the stage page, skew shows as a task max far above the [[75th percentile|minimum|driver time]].
  AQE splits a skewed partition when it's more than [[5|2|100]] times the median and over 256 MB.
  Salting adds a random suffix to the hot side's key and [[copies the other side once per salt|drops the hottest rows|sorts both sides]].
  Speculation helps with a slow [[node|key|partition column]], not skew.
explain: Reading skew, AQE's threshold, how salting works and what speculation can't fix are what tuning questions test.
```

```recall
prompt: An interviewer says, "One task in your Spark join takes 40 minutes while the rest finish in seconds. Walk me through diagnosing and fixing it."
points:
  - Confirm skew on the stage page: max task duration and shuffle read far above the 75th percentile; find the hot key with a count by key
  - If the other side is small, broadcast it so the big side isn't shuffled
  - Otherwise rely on AQE skew join, or salt the hot key and replicate the other side per salt
  - Handle null or junk keys separately; more executors or speculation won't help
model: |
  I'd open the stage in the Spark UI and compare the slowest task's duration and shuffle read with the 75th percentile; a task reading 30 GB when the rest read 100 MB is skew. A count by join key finds the hot key, often a big customer or a null. If the other side is small, a broadcast join removes the shuffle and the problem with it. If both sides are big, AQE's skew join splits partitions over five times the median and copies the other side's matching partition to each split, and it's on by default in Spark 3.2+. If that isn't enough or I'm aggregating, I'd salt: add a random 0 to n−1 to the hot side's key, replicate the other side n times, join on both, then combine. Nulls I'd filter out and handle separately. More executors or speculation don't help because the work is in one task.
```

```interview
say: |
  "December's run was slow because one marketplace merchant had 30% of the payments and the sort-merge join sent all of them to one task. The merchants table is 40 MB, so the first fix is a broadcast join, which doesn't shuffle payments at all; someone had disabled the threshold. I'd also turn AQE back on for its skew handling and partition coalescing. For the write, I'd repartition by merchant_id before partitionBy, so each merchant directory gets a few files rather than one per task. And I'd add a check on the stage's max-to-median task time to the job's metrics so next December we see it coming."
followups:
  - q: When would you salt instead of relying on AQE?
    a: For aggregations, where AQE's skew join doesn't apply; for skew AQE misses because partitions are below its thresholds; or on older Spark.
  - q: What's spill, and is it bad?
    a: Writing sorted runs to disk when execution memory is full. A little is normal; lots means partitions are too big, so increase partition count or fix skew.
  - q: What does dynamic allocation need on Kubernetes?
    a: Shuffle tracking (or a shuffle service), so executors holding shuffle data aren't removed while later stages need it.
weak: |
  "Give it more executors and memory." Doesn't recognise skew or know AQE.
strong: |
  Reading task metrics for skew, broadcast first, AQE's skew join and coalescing, salting with its cost, memory regions and spill, small files on write, and what speculation can and can't do.
```

```questions
- kind: check
  prompt: A stage has 200 tasks; 199 take 30 seconds and one takes 40 minutes. What's the most likely cause?
  choices:
    - text: "Skew: one key's rows in one partition"
      correct: true
    - text: Too few executors for the stage's 200 tasks
      why: 199 tasks finished quickly; capacity isn't the issue.
    - text: A broadcast join copying too much data to one executor
      why: Broadcast joins avoid shuffling the big side.
  explanation: Compare the max to the 75th percentile.
- kind: check
  prompt: Which of these does AQE do?
  choices:
    - text: Coalesces small shuffle partitions and splits skewed ones
      correct: true
    - text: Pushes Python UDF filters down into the Parquet scan at runtime
      why: UDFs remain opaque.
    - text: Compacts the small files in the output table after each write
      why: That's the table format's job.
  explanation: AQE re-plans at shuffle boundaries using real sizes.
- kind: check
  prompt: How does salting fix a skewed join?
  choices:
    - text: It spreads the hot key over n tasks, copying the other side to match
      correct: true
    - text: It drops a random sample of the hot key's rows and scales the result up
      why: Nothing is dropped.
    - text: It broadcasts the hot key's rows to every executor in the cluster
      why: That's a different fix.
  explanation: The cost is the n copies of the other side.
- kind: check
  prompt: Why doesn't speculation help a skewed task?
  choices:
    - text: The copy has to process the same oversized partition
      correct: true
    - text: Speculation is disabled for join stages by default
      why: It applies to any stage.
    - text: Speculation only applies to tasks that fail, not slow ones
      why: Re-running slow tasks is exactly what it does.
  explanation: The slowness is in the data, not the node.
- kind: fire
  prompt: A job dies with OutOfMemoryError in the driver. What's the most likely cause?
  choices:
    - text: collect() or toPandas() on a big result
      correct: true
    - text: A skewed shuffle partition read by one task
      why: That kills an executor, not the driver.
    - text: Too many shuffle partitions for the driver to track
      why: That makes small tasks, not a driver OOM.
  explanation: Only the driver holds collected results.
- kind: fire
  prompt: What does dynamic allocation need so it can remove executors safely?
  choices:
    - text: A shuffle service or shuffle tracking, so shuffle data outlives executors
      correct: true
    - text: Speculation enabled, so lost tasks are rerun elsewhere
      why: Unrelated.
    - text: A broadcast threshold of -1, so no executor holds broadcast data
      why: Unrelated.
  explanation: Later stages still read that shuffle data.
- kind: fire
  prompt: Writing with df.repartition(2000).write.partitionBy("event_date") over 50 dates creates about how many files?
  choices:
    - text: "Up to 100,000: each task can write into every date"
      correct: true
    - text: 50, one per date, as partitionBy merges each date's rows
      why: That's one per date, which needs repartitioning by event_date.
    - text: 2,000, one per task, as partitionBy only names folders
      why: Each task writes one file per partition value it holds.
  explanation: Repartition by the partition column first.
```
