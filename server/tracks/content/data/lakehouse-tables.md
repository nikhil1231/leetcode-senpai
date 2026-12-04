---
id: lakehouse-tables
category: spark
skill: spark
title: Parquet, Iceberg and Delta tables
minutes: 20
summary: A lakehouse table is Parquet files in object storage plus a metadata layer that says which files make up the table right now. Parquet's columns, row groups and statistics let readers skip most of the data. Table formats such as Apache Iceberg and Delta Lake add atomic commits, snapshots, time travel, schema evolution and hidden partitioning, which old Hive-style directories couldn't. Updates and deletes come as copy-on-write or merge-on-read. Compaction, clustering and expiring snapshots are the maintenance that keeps queries fast and storage bounded.
objectives:
  - Explain Parquet's layout and how readers skip data with statistics
  - Explain why Hive-style partitioned directories break down and what Iceberg and Delta add
  - Describe Iceberg's metadata tree, snapshots, optimistic concurrency and hidden partitioning
  - Choose copy-on-write or merge-on-read and plan compaction, clustering and snapshot expiry
sources:
  - ['Apache Parquet documentation: File format', 'https://parquet.apache.org/docs/file-format/']
  - ['Apache Iceberg: Table spec', 'https://iceberg.apache.org/spec/']
  - ['Armbrust et al., Delta Lake: High-performance ACID table storage over cloud object stores (VLDB 2020)', 'https://www.vldb.org/pvldb/vol13/p3411-armbrust.pdf']
  - ['Apache Iceberg documentation: Maintenance', 'https://iceberg.apache.org/docs/latest/maintenance/']
---

> [!story] Three million folders
> Ripple's data team partitioned the `card_events` table by `event_date` and `customer_id`, reasoning that most queries look up one customer on one day. Two years later the table had nearly three million partition directories, most holding a single 1 MB file. A query for one customer was quick once it started, but planning it meant listing millions of S3 prefixes, which took minutes. And a job that rewrote a day while analysts were querying it sometimes showed them half the old files and half the new.

## Inside a Parquet file

Parquet is columnar. A file is split into **row groups** (typically 128 MB), and within each row group each column is stored as a **column chunk** of compressed, encoded pages. The **footer** holds the schema and, per row group and column, statistics: min, max, null count.

That layout lets a reader:

- **Read only the needed columns** (column pruning), skipping the other column chunks entirely.
- **Skip row groups** whose min/max can't match the filter: for `amount > 10000`, a row group with max 8,000 is skipped.
- **Compress well**: a column of similar values (country codes, timestamps) compresses far better than rows of mixed fields, especially with dictionary and run-length encoding.

Statistics only skip data if similar values sit together. If `customer_id` is randomly spread across files, every file's min and max cover nearly the whole range and nothing is skipped. **Sorting or clustering** the data by commonly filtered columns makes the statistics useful.

```sim
name: rowcol
title: Row versus column layout
intro: See how much a query reads from the same table stored by row and by column.
```

## Why plain directories weren't enough

The old Hive approach: a table is a directory, partitions are subdirectories (`event_date=2026-12-01/`), and the files in them are the table. It has well-known problems:

- **No atomic commits.** A job writing files is visible half-done. A failed job leaves partial files.
- **Listing is slow** on object storage, and the number of files and partitions grows without limit.
- **Partitioning is exposed**: queries must filter on the partition column itself (`event_date`), not on `event_ts`, or they read everything. Changing the partition scheme means rewriting the table.
- **Schema changes** are fragile: columns matched by name or position, renames break things.

## Iceberg and Delta

**Table formats** keep an explicit list of the table's files in metadata, and change it atomically.

**Apache Iceberg** keeps a tree:

1. The **catalog** (Hive Metastore, Glue, a REST catalog such as Polaris) points to the table's current **metadata file**.
2. The metadata file holds the schema, partition spec and a list of **snapshots**.
3. Each snapshot points to a **manifest list**, which points to **manifests**, which list data files with their partition values and column statistics.

A write creates new data files and new metadata, then commits by atomically swapping the catalog's pointer, **only if** it still points to the metadata the writer started from. That's **optimistic concurrency**: if another writer committed first, this one retries on top of the new state, or fails if they conflict. Readers always see a complete snapshot.

Features that follow:

- **Time travel**: query an older snapshot (`FOR TIMESTAMP AS OF ...`), roll back a bad write.
- **Hidden partitioning**: the spec says `days(event_ts)`; users filter on `event_ts` and Iceberg prunes. The spec can change later without rewriting old data (**partition evolution**).
- **Schema evolution** by column id, so renames and reorders are safe.
- **Planning from metadata**: manifests carry file statistics, so the planner prunes files without listing directories.

**Delta Lake** reaches similar features with a **transaction log**: a `_delta_log/` directory of numbered JSON commits (add file, remove file), with periodic Parquet checkpoints. A commit is creating the next numbered file, which only one writer can do. Apache Hudi is a third format, built around record-level upserts and incremental pulls.

```predict
prompt: Two jobs commit to the same Iceberg table at once. Job A appends to the 2026-12-03 partition; job B deletes rows in the 2026-11-01 partition. Both started from snapshot 41. What happens?
choices:
  - One commits first; the other sees no conflict and retries on the new snapshot
  - Both commit and the table ends up with two current snapshots
  - The second one always fails and must be rerun from scratch by its scheduler
  - Iceberg locks the table, so B waits for A to finish writing its files
answer: 0
reveal: |
  Commits are a compare-and-swap of the metadata pointer. The loser re-reads the new metadata and, because an append and a delete in different partitions don't conflict, re-applies its change and commits as snapshot 43. Conflicting operations, such as two overwrites of the same partition, fail and must be retried by the job.
```

## Updates and deletes

`MERGE INTO`, `UPDATE` and `DELETE` (for CDC, GDPR erasure, late corrections) need to change rows inside immutable Parquet files. Two strategies:

- **Copy-on-write (COW)**: rewrite every file that contains a changed row. Writes are slow and expensive for small scattered changes; reads stay as fast as ever.
- **Merge-on-read (MOR)**: write small **delete files** (positions or values to ignore) or log files of changes; readers merge them on the fly. Writes are cheap; reads slow down as delete files accumulate, until compaction folds them in. Iceberg v3 replaces position delete files with **deletion vectors**, compact bitmaps per data file.

Frequent small changes (streaming CDC) suit MOR plus regular compaction. Rare bulk rewrites suit COW.

## Keeping tables healthy

- **Compaction** (`rewrite_data_files` in Iceberg, `OPTIMIZE` in Delta) merges small files into ~256–512 MB ones and applies delete files. Streaming writers create small files constantly, so compaction is routine, not an emergency.
- **Clustering**: sort within compaction by frequently filtered columns, or use Z-order or Hilbert curves to cluster on several at once, so file statistics prune well. Delta's liquid clustering and Iceberg's sort orders do this.
- **Expiring snapshots** (`expire_snapshots`, Delta's `VACUUM`) removes old snapshots and the files only they reference. Without it, storage only grows, since every rewrite leaves the old files for time travel. It also bounds how far back time travel can go.
- **Removing orphan files** left by failed writes.

Partition coarsely, by day or month, not by high-cardinality columns. Use clustering for the rest.

```sim
name: pruning
title: Lay out a two-year card events table
intro: '3 TB of card events over two years, 20,000 customers. The query is one customer on one day. Choose the partitioning, file size, clustering and whether small files are compacted, and see how much is scanned and how many files exist.'
challenges:
  - {text: 'Partition by date to cut the scan to a few GB', metric: gb, op: '<=', value: 5, and: [{metric: date, op: '==', value: 1}]}
  - {text: 'Partition by date and customer, and see the table explode into millions of files', metric: files, op: '>', value: 1000000}
  - {text: 'Read under 1 GB for the query without creating small files', metric: gb, op: '<', value: 1, and: [{metric: small, op: '==', value: 0}]}
takeaway: |
  Coarse partitions plus clustering beat fine partitions. Partitioning by date skips other days; clustering by customer makes file statistics skip the rest of the day. Partitioning by customer as well gives tiny files and millions of partitions that cost more to plan than they save.
```

```calc
title: Storage kept alive by snapshots
prompt: A 20 TB Iceberg table is compacted every day, rewriting about 15% of its data into new files. Snapshots are kept for 7 days before expiry. Roughly how much storage does the table use, counting old files still referenced by unexpired snapshots?
answer: 41
unit: TB
range: [38, 44]
steps: |
  Each day's compaction leaves 15% × 20 = **3 TB** of old files referenced only by older snapshots.

  Seven days of those: 7 × 3 = **21 TB**, plus the live 20 TB, about **41 TB**. Without expiry it would grow by 3 TB every day.
```

```sort
prompt: Which maintenance job fixes each problem?
buckets: ['Compaction', 'Clustering or Z-order', 'Expire snapshots', 'Coarser partitioning']
items:
  - {text: 'A streaming writer leaves 40,000 files of 2 MB each per day', bucket: 0, why: 'Merge them into large files.'}
  - {text: 'Queries for one customer read every file in the day, because min/max cover all customers', bucket: 1, why: 'Sort so each file holds a narrow customer range.'}
  - {text: 'Storage cost grows every day although the table''s row count is flat', bucket: 2, why: 'Old files kept for time travel pile up.'}
  - {text: 'Planning takes minutes because of millions of customer-day directories', bucket: 3, why: 'Partition by day; cluster by customer.'}
```

```bug
title: Creating the card events table
prompt: Which lines cause small files, slow planning or unsafe reads?
lang: sql
code: |
  CREATE TABLE lake.card_events (
    event_ts TIMESTAMP, customer_id STRING, amount DECIMAL(18,2), event_date DATE)
  USING parquet
  PARTITIONED BY (event_date, customer_id);
  -- nightly: INSERT OVERWRITE lake.card_events PARTITION (event_date) SELECT ...
  -- analysts: SELECT ... WHERE event_ts >= '2026-12-01'
bug: [3, 4, 6]
explain: |
  **Line 3**: plain Parquet directories have no atomic commits, so readers can see a half-written overwrite. **Line 4** partitions by customer as well, creating millions of tiny partitions. **Line 6** filters on `event_ts`, not the partition column, so a Hive-style table reads every partition; Iceberg's hidden partitioning on `days(event_ts)` would prune.
fix: |
  CREATE TABLE lake.card_events (
    event_ts TIMESTAMP, customer_id STRING, amount DECIMAL(18,2))
  USING iceberg
  PARTITIONED BY (days(event_ts));
  ALTER TABLE lake.card_events WRITE ORDERED BY customer_id;
  -- analysts: SELECT ... WHERE event_ts >= '2026-12-01'   (pruned by the hidden partition)
```

```faded
title: Fill in the table format facts
prompt: Fill each gap from memory.
text: |
  Parquet keeps min and max per column per [[row group|file system block|partition directory]], in the footer.
  An Iceberg commit atomically swaps the catalog's pointer to a new [[metadata file|data file|manifest entry]].
  [[Merge-on-read|Copy-on-write|Z-ordering]] writes delete files and makes readers apply them.
  Storage keeps growing unless you [[expire snapshots|add partitions|raise the file size]].
explain: Statistics, atomic pointer swaps, MOR versus COW and snapshot expiry are the core of lakehouse questions.
```

```recall
prompt: An interviewer asks, "Why use Iceberg or Delta instead of Parquet files in S3 directories, and how do you keep such a table fast?"
points:
  - Plain directories lack atomic commits, list slowly, expose partition columns and make schema changes fragile
  - Iceberg keeps snapshots of explicit file lists with statistics and commits by atomic pointer swap with optimistic concurrency; Delta uses an ordered transaction log
  - This gives consistent reads, time travel, hidden partitioning and partition and schema evolution, and MERGE with COW or MOR
  - Keep it fast with coarse partitions, clustering for pruning, regular compaction, and snapshot expiry and orphan cleanup
model: |
  Parquet in directories has no transactions: readers can see half a write, failed jobs leave junk, listing millions of objects is slow, queries must name the partition column, and schema changes are fragile. A table format keeps an explicit list of the table's files. Iceberg has a catalog pointer to a metadata file, which lists snapshots, each pointing through a manifest list to manifests with file-level statistics; a commit writes new metadata and swaps the pointer only if nobody else has, retrying otherwise. Delta does the same with numbered commits in a transaction log. That gives atomic reads and writes, time travel, hidden partitioning on transforms like days(event_ts), safe schema evolution, and MERGE with copy-on-write or merge-on-read. To keep it fast I'd partition coarsely by day, cluster by the common filter column so statistics prune, compact small files and delete files regularly, and expire snapshots and orphan files so storage doesn't grow forever.
```

```interview
say: |
  "I'd move card_events to Iceberg, partitioned by days(event_ts) only, with a write order on customer_id. Analysts filter on event_ts and get partition pruning without knowing the layout, and clustering by customer means each day's file statistics skip all but one or two files for a customer lookup. Commits are atomic, so the nightly rewrite never shows a mix of old and new files. CDC updates come in as merge-on-read, so a daily compaction job rewrites small files and folds in delete files, and a snapshot expiry job keeps seven days of time travel. I'd watch the average file size and the number of delete files per partition as the health metrics."
followups:
  - q: When would you pick copy-on-write?
    a: When updates are rare and bulk, and read performance matters most; every read then sees plain data files.
  - q: How does Iceberg avoid listing directories?
    a: Manifests list every data file with partition values and statistics, so planning reads metadata files instead of listing object storage.
  - q: What's partition evolution?
    a: Changing the partition spec, say from days to hours, for new data only. Old files keep their old spec; queries prune across both.
weak: |
  "Partition by every column we filter on." No awareness of small files, atomic commits or maintenance.
strong: |
  Parquet statistics and clustering, the metadata tree and optimistic commits, hidden partitioning, COW versus MOR, and compaction, clustering and snapshot expiry as routine operations.
```

```questions
- kind: check
  prompt: Why does clustering data by customer_id make a customer filter faster in Parquet?
  choices:
    - text: Each file's customer_id range is narrow, so statistics skip most files
      correct: true
    - text: Parquet builds a B-tree index on clustered columns when it writes them
      why: It relies on min/max statistics, not indexes.
    - text: Clustered columns are stored uncompressed, so they decode faster
      why: Compression is unaffected; it usually improves.
  explanation: Statistics prune only when similar values sit together.
- kind: check
  prompt: How does an Iceberg commit stay atomic on object storage?
  choices:
    - text: The catalog pointer is swapped only if it hasn't moved since the writer began
      correct: true
    - text: It locks every data file it changes until the new files are written
      why: Data files are immutable; there's nothing to lock.
    - text: It writes to a new directory and renames it over the table's directory
      why: Object stores don't rename atomically.
  explanation: Optimistic concurrency with a compare-and-swap.
- kind: check
  prompt: A streaming CDC job updates a few thousand rows a minute across a big table. Which update strategy suits it?
  choices:
    - text: Merge-on-read with regular compaction
      correct: true
    - text: Copy-on-write, rewriting each affected file every minute
      why: Small scattered changes would rewrite huge amounts of data.
    - text: Neither; lakehouse tables can't be updated
      why: Both Iceberg and Delta support row-level changes.
  explanation: Cheap writes now, folded in by compaction later.
- kind: check
  prompt: What does hidden partitioning let analysts do?
  choices:
    - text: Filter on event_ts and still prune a days(event_ts) partition
      correct: true
    - text: Skip partitioning the table entirely, because Iceberg sorts it instead
      why: The table is still partitioned.
    - text: Read columns that are hidden from other users of the catalog
      why: Unrelated to access control.
  explanation: The spec maps the column to partitions for them.
- kind: fire
  prompt: What does expiring snapshots do?
  choices:
    - text: Removes old snapshots and the files only they use
      correct: true
    - text: Compacts small files into larger ones as it goes
      why: That's rewrite_data_files or OPTIMIZE.
    - text: Deletes table rows older than the retention period you set
      why: It removes table history, not current rows.
  explanation: It bounds storage and time travel.
- kind: fire
  prompt: Where does Delta Lake record which files make up the table?
  choices:
    - text: In numbered commit files in _delta_log
      correct: true
    - text: In the Hive Metastore's partition list, updated on each commit
      why: Delta keeps its own log.
    - text: In each Parquet file's footer, read when the table is scanned
      why: Footers describe one file.
  explanation: Each commit adds and removes files.
- kind: fire
  prompt: Why is partitioning by customer_id usually a mistake for a big events table?
  choices:
    - text: It creates millions of small partitions and files, which slows planning
      correct: true
    - text: Parquet can't store string partition values, so they're converted to hashes
      why: It can.
    - text: Customer filters can't use partition pruning on a high-cardinality column
      why: They can; the cost is the file count.
  explanation: Partition coarsely and cluster the rest.
```
