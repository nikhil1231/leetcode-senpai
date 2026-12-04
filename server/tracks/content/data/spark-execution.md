---
id: spark-execution
category: spark
skill: spark
title: How Spark runs a query
minutes: 18
summary: Spark turns a DataFrame or SQL query into a logical plan, optimises it with Catalyst, and runs the physical plan as jobs, stages and tasks on executors. Narrow transformations stay inside a stage; wide ones such as joins, groupBy and orderBy need a shuffle, which writes data to disk and moves it across the network. Most of a job's cost is the bytes it reads and shuffles, so filter pushdown, column pruning and the right join strategy matter more than anything else. Python UDFs hide logic from the optimiser and are a common reason a job reads far more than it needs to.
objectives:
  - Describe the driver, executors, and how a query becomes jobs, stages and tasks
  - Tell narrow from wide transformations and explain what a shuffle costs
  - Read a physical plan for pushdown, pruning and the join strategy
  - Explain why Python UDFs are slow and how to avoid them
sources:
  - ['Apache Spark documentation: Cluster mode overview', 'https://spark.apache.org/docs/latest/cluster-overview.html']
  - ['Apache Spark documentation: SQL performance tuning', 'https://spark.apache.org/docs/latest/sql-performance-tuning.html']
  - ['Armbrust et al., Spark SQL: Relational data processing in Spark (SIGMOD 2015)', 'https://dl.acm.org/doi/10.1145/2723372.2742797']
---

> [!story] A filter that read everything
> Ripple's nightly job computes card spend per country for the last week from a 600 GB `events` table. It used to take four minutes. After a refactor it took 25. The new code filtered the week with a small Python function, `is_last_week(ts)`, instead of a column expression. Spark couldn't see inside the function, so it stopped pushing the date filter into the Parquet scan and read all 600 GB to throw 90% of it away.

This builds on the System Design lesson on batch processing, which covers MapReduce and join strategies in general.

## Driver, executors and lazy plans

A Spark application has one **driver**, which plans the work and schedules it, and many **executors**, JVM processes on worker nodes that run tasks and hold cached data and shuffle files. Each executor has a number of cores, and each core runs one task at a time.

DataFrame operations are **lazy**. `filter`, `join` and `groupBy` only build a plan. An **action** (`write`, `count`, `collect`) makes Spark plan and run it:

1. **Logical plan** from your code.
2. **Catalyst** optimises it: pushes filters down to the scan, prunes unused columns, folds constants, reorders joins with statistics.
3. **Physical plan**: picks concrete operators, such as which join strategy.
4. **Tungsten** generates compact JVM code for whole stages (whole-stage codegen) over a binary row format.

`df.explain("formatted")` shows the physical plan. Read it for `PushedFilters` and `ReadSchema` on the scan, `Exchange` (a shuffle), and the join type.

## Jobs, stages, tasks and shuffles

Each action is a **job**. A job is split into **stages** at shuffle boundaries, and each stage runs as **tasks**, one per partition of its data.

- **Narrow** transformations (`filter`, `select`, `withColumn`, `map`) need only the rows of one partition. They're pipelined inside one stage.
- **Wide** transformations (`groupBy`, `join` on non-co-partitioned data, `orderBy`, `distinct`, `repartition`) need rows with the same key together. That takes a **shuffle**: each task of the first stage writes its output to local disk partitioned by key, and each task of the next stage fetches its share from every executor.

Shuffles are expensive: disk writes, network transfer, and one stage can't start until the previous one has finished. The number of shuffle partitions is `spark.sql.shuffle.partitions`, 200 by default, which adaptive query execution adjusts (the next lesson).

`groupBy` with an aggregate isn't as bad as it sounds: Spark aggregates partially inside each task before the shuffle, so it moves one row per key per task rather than every row.

```sim
name: stages
title: The stages of a weekly report
intro: 'A query reads a week of a 600 GB events table, joins users (4 GB), counts by country, and sorts. Switch the parts of the plan and watch the stages, bytes read and bytes shuffled.'
challenges:
  - {text: 'See how much a Python UDF filter costs in bytes read', metric: scan, op: '>', value: 100, and: [{metric: udf, op: '==', value: 1}]}
  - {text: 'Get the shuffled data under 1 GB while keeping the join', metric: shuffle, op: '<', value: 1, and: [{metric: broadcast, op: '==', value: 1}]}
  - {text: 'Get the whole query down to two stages', metric: stages, op: '<=', value: 2}
takeaway: |
  Reading less is the biggest win: a pushed-down filter skips files and row groups, and column pruning reads only the columns used. Then shuffle less: broadcast the small side of a join, and let partial aggregation shrink a groupBy before it moves.
```

## Join strategies

Spark picks a physical join by the sizes it knows:

- **Broadcast hash join**: the small side (under `spark.sql.autoBroadcastJoinThreshold`, 10 MB by default, or with a `broadcast()` hint) is sent to every executor and joined locally. No shuffle of the big side. Usually best when one side is small.
- **Sort-merge join**: both sides are shuffled by the join key and sorted, then merged. The default for two large tables.
- **Shuffle hash join**: both shuffled; one side built into a hash table per partition. Used when one side is much smaller but too big to broadcast.

Tables bucketed by the join key into the same number of buckets can be joined without shuffling either side.

```sim
name: batchjoin
title: Which join strategy wins?
intro: Change the sizes of the two sides and see which join strategy is cheapest.
```

## Pushdown, pruning and UDFs

With Parquet or a lakehouse table, two optimisations decide how much is read:

- **Filter pushdown**: a filter on a column (`ts >= '2026-11-27'`) is passed to the scan, which uses partition values, file statistics and Parquet row-group min/max to skip data. The plan shows it under `PushedFilters` and `PartitionFilters`.
- **Column pruning**: Parquet is columnar, so reading 3 of 40 columns reads about 3/40 of the bytes.

A **Python UDF** (`@udf`) breaks both. Catalyst can't see inside it, so it can't push it down, and every row is serialised from the JVM to a Python worker and back. Pandas UDFs (`@pandas_udf`) use Arrow batches and are much faster, but still opaque to the optimiser. Prefer built-in functions; if you need a UDF, filter with built-ins first.

```predict
prompt: A job filters a 600 GB Parquet table with df.filter(is_recent_udf(col("ts"))) and the filter keeps 10%. What does Spark read?
choices:
  - All 600 GB, because the UDF can't be pushed into the scan
  - About 60 GB, because Parquet statistics skip the rest
  - About 60 GB, because Spark samples the UDF to learn the range
  - Only the ts column, because it's the only one the UDF uses
answer: 0
reveal: |
  The scan can only skip data for filters it understands. A UDF is a black box, so every file and row group is read, every row shipped to Python, and 90% thrown away afterwards. col("ts") >= lit(cutoff) is pushed down and reads about a tenth.
```

```calc
title: Shuffle size for a sort-merge join
prompt: A job joins 60 GB of events (after filtering and pruning) to a 4 GB users table with a sort-merge join. How many GB are written to shuffle files? And if users is broadcast instead (with the threshold raised), how much of the events side is shuffled?
answer: 64
unit: GB
range: [63, 65]
steps: |
  A sort-merge join shuffles both sides: 60 + 4 = **64 GB** written and fetched over the network.

  Broadcasting users sends 4 GB to each executor (as a compressed hash table built on the driver) and shuffles **none** of the 60 GB. A 4 GB broadcast is large, so check executor memory first; above a few GB, a sort-merge or shuffle hash join may be safer.
```

```sort
prompt: Narrow or wide?
buckets: ['Narrow (same stage)', 'Wide (shuffle)']
items:
  - {text: 'filter(col("country") == "GB")', bucket: 0, why: 'Each row decides alone.'}
  - {text: 'groupBy("merchant").agg(sum("amount"))', bucket: 1, why: 'Rows for a merchant must meet.'}
  - {text: 'withColumn("fee", col("amount") * 0.01)', bucket: 0, why: 'Per-row computation.'}
  - {text: 'orderBy("amount")', bucket: 1, why: 'A global sort range-partitions the data.'}
  - {text: 'join with a broadcast users table', bucket: 0, why: 'The big side stays where it is.'}
```

```bug
title: The weekly country report
prompt: Which lines make the job read or shuffle far more than it needs?
lang: python
code: |
  events = spark.read.parquet("s3://lake/events")
  recent = events.filter(is_last_week(events.ts))          # Python UDF
  users = spark.read.parquet("s3://lake/users")             # 4 MB
  joined = recent.join(users.repartition(400), "user_id")
  result = joined.groupBy("country").count()
  rows = result.collect()
  pandas_df = joined.toPandas()
bug: [2, 4, 7]
explain: |
  **Line 2**: the UDF can't be pushed down, so all 600 GB are read. **Line 4**: repartitioning a 4 MB table forces a shuffle and stops it being broadcast cheaply; it should be broadcast. **Line 7** collects the whole joined dataset to the driver, which will run out of memory. Line 6 is fine, because the result is one row per country.
fix: |
  events = spark.read.parquet("s3://lake/events")
  recent = events.filter(events.ts >= F.date_sub(F.current_date(), 7))   # pushed down
  users = spark.read.parquet("s3://lake/users")
  joined = recent.join(F.broadcast(users), "user_id")
  result = joined.groupBy("country").count()
  rows = result.collect()                                                  # one row per country
```

```faded
title: Fill in the execution facts
prompt: Fill each gap from memory.
text: |
  Stages are split at [[shuffle|action|cache]] boundaries, and each stage runs one task per [[partition|executor|column]].
  The default spark.sql.shuffle.partitions is [[200|10|1000]].
  Tables below spark.sql.autoBroadcastJoinThreshold, [[10 MB|1 GB|100 KB]] by default, are broadcast.
  Python UDFs can't be [[pushed down|cached|broadcast]], so filters using them read everything.
explain: Stages and tasks, the shuffle partition default, the broadcast threshold and UDF opacity come up in almost every Spark interview.
```

```recall
prompt: An interviewer asks, "A Spark job got six times slower after a refactor. How would you find out why?"
points:
  - Compare the physical plans with explain and the SQL tab in the Spark UI
  - Check the scan for PushedFilters, PartitionFilters and ReadSchema, and the input bytes per stage
  - Look for new Exchange (shuffle) nodes and a changed join strategy, such as losing a broadcast
  - Common culprits are a Python UDF blocking pushdown, a repartition, or collecting to the driver
model: |
  I'd compare the old and new physical plans, with explain or the SQL tab in the Spark UI, stage by stage. First the scan: are the date filters still in PushedFilters and PartitionFilters, and does ReadSchema list only the columns used? Input bytes per stage would show if the job now reads the whole table. Then the exchanges: a new shuffle, or a join that changed from broadcast hash to sort-merge, often because a size estimate changed or a repartition was added. The usual cause after a refactor is logic moved into a Python UDF, which the optimiser can't see into, so filters stop being pushed down and every row goes through Python. Rewriting it with built-in functions usually restores the plan.
```

```interview
say: |
  "The refactor moved the date filter into a Python UDF, so Catalyst couldn't push it into the Parquet scan; the plan's PushedFilters were empty and the scan read all 600 GB instead of one week's 60. I'd write the filter as a column expression so it prunes partitions and row groups, keep only the three columns the report needs, and broadcast the users table so the events side never shuffles. That leaves one small shuffle of partial counts by country. I'd add a check in CI that the plan for this job still contains the partition filter, since it's an easy regression to make."
followups:
  - q: Why can't Spark start the next stage before the previous one finishes?
    a: Each task in the next stage fetches its key range from every map task's output, so it needs all of them written first.
  - q: When does a broadcast join go wrong?
    a: When the 'small' side is actually large, or the estimate is wrong; every executor must hold it in memory, and the driver must collect it first. That can OOM the driver or executors.
  - q: What's whole-stage codegen?
    a: Tungsten fuses the narrow operators in a stage into one generated function, avoiding virtual calls and intermediate rows.
weak: |
  "Add more executors." Doesn't look at the plan, the scan or the shuffles.
strong: |
  Lazy plans and Catalyst, stages at shuffle boundaries, reading the scan for pushdown and pruning, join strategies and broadcast, and why UDFs defeat the optimiser.
```

```questions
- kind: check
  prompt: What creates a new stage in a Spark job?
  choices:
    - text: A shuffle, from a wide transformation such as groupBy
      correct: true
    - text: Every transformation in the code, such as each filter or select
      why: Narrow transformations are pipelined in one stage.
    - text: Every action, such as count() or write
      why: An action creates a job; shuffles inside it create stages.
  explanation: Stages end where data must be redistributed by key.
- kind: check
  prompt: Why does a broadcast hash join avoid shuffling the large table?
  choices:
    - text: Every executor gets the small table and joins its part of the large one locally
      correct: true
    - text: The large table is streamed to the driver and joined there against the small one
      why: The driver never joins the big side.
    - text: Both tables are pre-sorted on disk by the join key, so they merge in place
      why: That's sort-merge with bucketing.
  explanation: The small side moves, the big side stays.
- kind: check
  prompt: A scan's plan shows PushedFilters empty, though the query filters on ts. What's the likely cause?
  choices:
    - text: The filter is in a UDF that Spark can't push into the scan
      correct: true
    - text: The table has too many columns for Parquet statistics to be kept
      why: Column count doesn't block pushdown.
    - text: spark.sql.shuffle.partitions is too low for the scan's size
      why: That affects shuffles, not scans.
  explanation: Only understood expressions are pushed.
- kind: fire
  prompt: What is the default value of spark.sql.shuffle.partitions?
  choices:
    - text: '200'
      correct: true
    - text: The number of executors
      why: It's a fixed default.
    - text: '1'
      why: That would serialise every shuffle.
  explanation: AQE coalesces it at runtime.
- kind: fire
  prompt: Which is a narrow transformation?
  choices:
    - text: withColumn from the same row
      correct: true
    - text: distinct over the selected columns
      why: Duplicates must meet, so it shuffles.
    - text: orderBy on the event timestamp
      why: A global sort shuffles.
  explanation: Narrow means one input partition is enough.
- kind: fire
  prompt: What does column pruning save with Parquet?
  choices:
    - text: Reading the columns the query doesn't use
      correct: true
    - text: Rows that fail the filter, before they're decoded
      why: That's predicate pushdown.
    - text: Shuffle partitions that would otherwise be empty
      why: That's AQE coalescing.
  explanation: Columnar files store each column separately.
- kind: fire
  prompt: Why are Pandas UDFs faster than plain Python UDFs?
  choices:
    - text: They process Arrow batches, not single rows
      correct: true
    - text: They're compiled to run inside the JVM with no Python worker
      why: They still run in Python workers.
    - text: Catalyst can push them down into the Parquet scan
      why: They're still opaque to the optimiser.
  explanation: Vectorised transfer cuts per-row overhead.
```
