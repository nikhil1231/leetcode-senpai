---
id: orchestration
category: spark
skill: spark
title: Orchestration, backfills and idempotent pipelines
minutes: 16
summary: Batch pipelines run on a schedule as graphs of tasks, usually in Airflow, Dagster or Prefect. Each run processes one data interval, named by its logical date, not the wall-clock date it runs. Retries, catch-up and backfills all rerun intervals, so every task must be idempotent: rerunning it for the same interval gives the same result. Partition overwrites keyed on the logical date, data quality checks before publishing, and dbt's incremental models are the standard tools.
objectives:
  - Explain DAGs, tasks, the logical date and data intervals in Airflow
  - Make a task idempotent with partition overwrite keyed on the run's interval
  - Plan backfills, late data reruns and catch-up safely
  - Add data quality checks and describe dbt models and incremental builds
sources:
  - ['Apache Airflow documentation: DAG runs (data interval and logical date)', 'https://airflow.apache.org/docs/apache-airflow/stable/core-concepts/dag-run.html']
  - ['Maxime Beauchemin, Functional data engineering (2018)', 'https://maximebeauchemin.medium.com/functional-data-engineering-a-modern-paradigm-for-batch-data-processing-2327ec32c42a']
  - ['dbt documentation: Incremental models', 'https://docs.getdbt.com/docs/build/incremental-models']
---

> [!story] The backfill that doubled November
> A bug in Ripple's `daily_merchant_revenue` job dropped refunds for four days in November. After the fix, an engineer triggered a backfill for those four dates. The job used `INSERT INTO` and computed its date with `date.today()`. All four backfill runs appended a full day's revenue into today's partition, and the four broken days stayed broken. Finance's month-end report showed December 3rd with five days of revenue.

## DAGs, runs and the logical date

An orchestrator runs **DAGs**: directed acyclic graphs of tasks with dependencies, such as extract → load → transform → quality check → publish. It schedules runs, retries failures, records history and shows what's late.

In **Airflow**, each scheduled run covers a **data interval**. A daily DAG's run for 2 December has `data_interval_start` = 2 December 00:00 and `data_interval_end` = 3 December 00:00, and actually starts just after the interval ends, early on 3 December. Its **logical date** (`{{ ds }}`, formerly called the execution date) is the start of the interval, 2 December.

The rule: **tasks compute from the interval they were given, never from the clock.** A run for 2 December must produce the same output whether it runs on 3 December, is retried on 4 December, or is backfilled next March.

## Idempotent tasks

A task is **idempotent** if running it twice for the same interval leaves the same result as running it once. Retries, manual reruns and backfills are routine, so this isn't optional.

- **Overwrite, don't append.** Write the interval's output to its own partition and replace the partition atomically: `INSERT OVERWRITE ... PARTITION (ds = '{{ ds }}')`, Spark's dynamic partition overwrite mode, or Iceberg and Delta's `replaceWhere` / overwrite by filter.
- **Read the interval's inputs**, by the interval's bounds, not "the latest".
- **MERGE on a key** when the target can't be partitioned by run.
- **No side effects inside the transform**: emails and API calls belong in a separate final task, keyed so they don't repeat.

This is Maxime Beauchemin's **functional data engineering**: each task is a pure function from immutable input partitions to an output partition. Reruns, backfills and lineage become simple.

```sim
name: backfill
title: Retries, backfills and late data for a daily job
intro: 'A daily job writes 1,000 rows for its day into a table partitioned by day. Pick what happens, how the job writes, and which date it uses, then see which days end up wrong.'
challenges:
  - {text: 'See a retry double-count a day with appends', metric: wrong, op: '>', value: 0, and: [{metric: overwrite, op: '==', value: 0}]}
  - {text: 'See overwrite alone fail when it writes today''s date', metric: wrong, op: '>', value: 0, and: [{metric: overwrite, op: '==', value: 1}, {metric: logical, op: '==', value: 0}]}
  - {text: 'Make the job correct for retries, backfills and late data alike', metric: wrong, op: '==', value: 0, and: [{metric: overwrite, op: '==', value: 1}, {metric: logical, op: '==', value: 1}]}
takeaway: |
  Overwriting a partition makes reruns safe, but only if the partition is the run's own interval. Use the logical date for both what you read and where you write, and every kind of rerun gives the same answer.
```

## Backfills, catch-up and late data

- **Catch-up**: when a DAG is turned on or unpaused, Airflow creates runs for every missed interval since `start_date` (if `catchup=True`). That's useful when intended, and a flood of runs when not. Set `catchup=False` for DAGs where only the latest run matters, and `max_active_runs` to limit parallel runs.
- **Backfill**: rerun a range of past intervals after a fix (`airflow dags backfill`, or clearing task instances). With idempotent tasks, it's safe; without, it's the story above.
- **Late data**: if events for 2 December arrive on 5 December, either the 2 December run waits (a sensor, or a delay before the run), or you rerun recent intervals on a rolling window: each day, recompute the last three days.
- **Dependencies across DAGs**: Airflow's data-aware scheduling with **assets** (datasets) triggers a DAG when an upstream task updates its asset, instead of guessing with time offsets.

## Checking before publishing

A pipeline that runs on time and publishes wrong numbers is worse than one that fails. Put **data quality checks** between building and publishing: row counts within an expected range, no null keys, unique primary keys, sums that reconcile with a source. dbt tests, Great Expectations and Soda run these.

The **write-audit-publish** pattern makes it safe: write to a staging location or a branch (Iceberg branches, Nessie), audit it, and only then publish atomically. Consumers never see a failed build.

## dbt and transformations in SQL

**dbt** builds warehouse or lakehouse tables from SQL `SELECT` models, with dependencies between them from `ref()`. It generates the DDL and DML, runs tests, and documents lineage. Materialisations:

- **table**: rebuilt fully each run.
- **view**: no data stored.
- **incremental**: only new or changed rows are processed, using `is_incremental()` to filter, and a `unique_key` with merge or `insert_overwrite` to stay idempotent. A lookback window (`WHERE event_date >= max(event_date) - 3 days`) catches late data.

Dagster organises the same work around **assets** (the tables) rather than tasks, with partitions and backfills as first-class ideas; Prefect is a Python-native workflow engine. The idempotency rules are the same in all of them.

```predict
prompt: A DAG with start_date 1 September and catchup=True is created on 4 December and switched on. What does Airflow do?
choices:
  - Schedules about 94 runs, one per day since 1 September
  - Runs once, for 4 December, and then daily from then on
  - Runs once, for 1 September
  - Nothing until the next midnight, then one run for the new day
answer: 0
reveal: |
  Catch-up creates the missed runs. If the tasks are idempotent and that history is wanted, it's a free backfill. If not, set catchup=False, or the DAG floods the workers and possibly a source API with 94 runs.
```

```calc
title: How long a backfill takes
prompt: You need to backfill 90 daily partitions. Each run takes 25 minutes, and the source database can handle 4 concurrent runs (max_active_runs = 4). How many hours does the backfill take?
answer: 9.6
unit: hours
range: [9.5, 9.7]
steps: |
  90 runs / 4 at a time = 22.5, so **23 waves** (the last one has only two runs).

  23 × 25 minutes = 575 minutes, about **9.6 hours**. Doubling the concurrency would halve it, if the source database can take the load; that limit is usually what decides a backfill's pace.
```

```order
prompt: Put a daily revenue DAG's tasks in order.
items:
  - Wait for the day's payments partition to land (sensor or asset trigger)
  - Build revenue for {{ ds }} into a staging table
  - Run data quality checks on the staged partition
  - Publish by overwriting the {{ ds }} partition atomically
  - Notify finance that the day is ready
explain: |
  Waiting on the input rather than the clock handles late arrivals. Checks run on staged data so consumers never see a bad build. The notification comes last and outside the transform, so retries of earlier tasks don't repeat it.
```

```sort
prompt: Idempotent or not?
buckets: ['Idempotent', 'Not idempotent']
items:
  - {text: 'INSERT OVERWRITE the partition ds = {{ ds }} from inputs between data_interval_start and end', bucket: 0, why: 'Same interval in, same partition out.'}
  - {text: 'INSERT INTO revenue SELECT ... WHERE day = current_date - 1', bucket: 1, why: 'Appends, and the day depends on the clock.'}
  - {text: 'MERGE INTO customers USING staged ON id', bucket: 0, why: 'A rerun updates the same rows to the same values.'}
  - {text: 'Send a payout email from inside the transform task', bucket: 1, why: 'A retry sends it again.'}
```

```bug
title: daily_merchant_revenue
prompt: Which lines make retries and backfills produce wrong data?
lang: python
code: |
  @task
  def build(**ctx):
      day = date.today() - timedelta(days=1)
      df = spark.table("payments").filter(F.col("day") == str(day))
      revenue = df.groupBy("merchant_id").agg(F.sum("amount").alias("revenue"))
      revenue.withColumn("day", F.lit(str(day))).write.mode("append").saveAsTable("revenue")
      send_slack(f"Revenue for {day} published")
bug: [3, 6, 7]
explain: |
  **Line 3** computes the day from the clock, so a backfill processes yesterday instead of the requested interval. **Line 6** appends, so any retry duplicates the day. **Line 7** puts a side effect inside the transform; it repeats on retry and announces data that hasn't been checked.
fix: |
  @task
  def build(ds=None, **ctx):
      df = spark.table("payments").filter(F.col("day") == ds)
      revenue = df.groupBy("merchant_id").agg(F.sum("amount").alias("revenue"))
      (revenue.withColumn("day", F.lit(ds))
          .writeTo("lake.revenue").overwritePartitions())      # dynamic overwrite of day = ds
  # quality checks, then notify, as separate downstream tasks
```

```faded
title: Fill in the orchestration facts
prompt: Fill each gap from memory.
text: |
  A daily Airflow run for 2 December has logical date [[2 December|3 December|the day it ran]] and starts after the interval ends.
  Tasks should compute from the [[data interval|wall clock|latest partition]] they were given.
  Idempotent writes [[overwrite the run's partition|append to the table|truncate the table]].
  catchup=True creates runs for every missed [[interval|task|retry]] since start_date.
explain: The logical date, interval-driven tasks, partition overwrite and catch-up behaviour are the orchestration basics.
```

```recall
prompt: An interviewer asks, "How do you design batch pipelines so retries and backfills are safe?"
points:
  - Each run processes the interval it's given (logical date and data interval), never the wall clock
  - Writes overwrite that interval's partition atomically, or MERGE on a key, so reruns replace rather than add
  - Side effects are separate final tasks; quality checks gate publishing, ideally write-audit-publish
  - Catch-up and backfills are controlled with catchup, max_active_runs and source limits; late data handled by sensors or rolling reruns
model: |
  I treat every task as a function of its data interval: it reads the inputs for the logical date's interval and writes that interval's partition, using the interval from the orchestrator, never date.today(). Writes overwrite the partition atomically, dynamic partition overwrite or an Iceberg overwrite by filter, or MERGE on a key when the target isn't partitioned by run. Then a retry, a manual rerun or a backfill of last quarter all give the same result. Side effects like notifications are separate final tasks. Quality checks run on staged output before an atomic publish, so a bad build never reaches consumers. For backfills I set max_active_runs to what the sources can bear, set catchup deliberately, and handle late data with a sensor on the input or by rerunning the last few days on a rolling window.
```

```interview
say: |
  "The November backfill failed because the job used today's date and appended. I'd make it take the logical date from Airflow, read payments for that date only, and overwrite that date's partition, so each run is a pure function of its day. Then rerunning those four dates is just clearing them in Airflow. Quality checks, row counts and a reconciliation against the payments total, run on the staged partition before it's published. The Slack message becomes its own task at the end. Because refunds can land a couple of days late, a daily run also recomputes the previous three days."
followups:
  - q: Why does Airflow's logical date point to the start of the interval rather than when the run happens?
    a: Because the run describes the data, not the moment of execution. The run for 2 December can only start once 2 December's data is complete, which is after midnight.
  - q: How does dbt keep incremental models idempotent?
    a: With a unique_key and merge (or insert_overwrite by partition), so rerunning the same window updates rows rather than appending them.
  - q: What's write-audit-publish?
    a: Writing to a staging table or branch, auditing it with checks, and atomically publishing only if it passes.
weak: |
  "Make the job not fail." Appends, uses the clock, and treats backfills as a special manual process.
strong: |
  Logical date and data interval, partition overwrite or merge for idempotency, separate side effects, quality gates and write-audit-publish, catch-up control, and a late data strategy.
```

```questions
- kind: check
  prompt: What does an idempotent daily task do when it's run twice for the same day?
  choices:
    - text: Leaves the same result as running it once
      correct: true
    - text: Refuses to run the second time
      why: Idempotent tasks run; the result is just the same.
    - text: Appends the second result with a version number
      why: That changes the result.
  explanation: Retries and backfills rely on it.
- kind: check
  prompt: Why is INSERT OVERWRITE with today's date still wrong for a backfill?
  choices:
    - text: Each backfill run overwrites today's partition, not the day being fixed
      correct: true
    - text: INSERT OVERWRITE deletes the whole table, not just the one partition
      why: It replaces only the named partition.
    - text: Backfills can't use INSERT OVERWRITE on a partitioned table in Airflow
      why: They can, with the right partition.
  explanation: Use the logical date for where you write.
- kind: check
  prompt: A DAG created today with a start_date three months ago and catchup=True is switched on. What happens?
  choices:
    - text: It schedules a run for every missed interval
      correct: true
    - text: It runs only for today's interval and skips the past
      why: That's catchup=False.
    - text: It fails because the start date is in the past
      why: Past start dates are normal.
  explanation: Catch-up creates the missed runs.
- kind: fire
  prompt: For a daily Airflow run covering 2 December, when does it start?
  choices:
    - text: Just after midnight on 3 December
      correct: true
    - text: At midnight at the start of 2 December, as it begins
      why: The data for the day isn't complete yet.
    - text: Whenever a user triggers it manually from the UI
      why: Scheduled runs start after their interval.
  explanation: The logical date names the interval, not the start time.
- kind: fire
  prompt: What is write-audit-publish?
  choices:
    - text: Write to staging, check it, publish only if checks pass
      correct: true
    - text: Write the data, then audit the access logs of who wrote it
      why: It's about data quality, not access logs.
    - text: Publish first, then audit and roll back if needed
      why: Consumers would see bad data.
  explanation: Bad builds never reach readers.
- kind: fire
  prompt: What keeps a dbt incremental model idempotent?
  choices:
    - text: A unique_key merge, or insert_overwrite by partition
      correct: true
    - text: Running it with --full-refresh every time
      why: That rebuilds from scratch, defeating incrementality.
    - text: Materialising it as a view so nothing is stored twice
      why: Views store nothing.
  explanation: Reruns replace rather than add.
- kind: fire
  prompt: Where should a "data is ready" notification go?
  choices:
    - text: In its own task after the checks and publish
      correct: true
    - text: Inside the transform, right after the write
      why: Retries would repeat it, before checks.
    - text: In a sensor at the start of the DAG, once inputs land
      why: Nothing is ready yet.
  explanation: Side effects are separate and last.
```
