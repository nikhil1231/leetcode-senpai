---
id: kafka-storage
category: kafka
skill: kafka
title: How Kafka stores a partition
minutes: 18
summary: A partition is a directory of segment files on a broker's disk. Kafka appends to the newest segment, serves reads from the operating system's page cache, and deletes or compacts whole closed segments, never single records. Retention by time or size suits event streams; log compaction keeps the latest value per key, which turns a topic into a table you can rebuild from. Sizing the disks is rate × retention × replication factor, and tiered storage moves old segments to object storage.
objectives:
  - Describe a partition's segment files and indexes, and how an offset lookup finds a record
  - Explain why sequential appends, the page cache and zero-copy make Kafka fast, and what breaks them
  - Choose between delete, compact and compact-plus-delete cleanup, and explain tombstones
  - Size broker storage from throughput, retention and replication, and say what tiered storage changes
sources:
  - ['Apache Kafka documentation: Design (persistence, efficiency, log compaction)', 'https://kafka.apache.org/documentation/#design']
  - ['Apache Kafka documentation: Topic-level configs', 'https://kafka.apache.org/documentation/#topicconfigs']
  - ['KIP-405: Kafka tiered storage', 'https://cwiki.apache.org/confluence/display/KAFKA/KIP-405%3A+Kafka+Tiered+Storage']
---

> [!story] The topic that never forgot
> Ripple's `user-profiles` topic was meant to hold the latest profile for every user, so new services could build their own copy by reading it from the start. Someone created it with the default cleanup policy. Seven days later, the oldest profiles started disappearing: retention deleted segments by age, and users who hadn't changed their profile in a week vanished from every new service's copy. The topic should have been compacted, which keeps the newest record for each key however old it is.

## A partition on disk

A topic is split into partitions, and each partition replica lives on one broker as a directory, for example `/var/lib/kafka/orders-3/`. Inside it, the log is cut into **segments**:

```text
orders-3/
  00000000000000000000.log        records at offsets 0 … 1,048,575
  00000000000000000000.index      sparse map: offset → byte position in the .log
  00000000000000000000.timeindex  sparse map: timestamp → offset
  00000000000001048576.log        the active segment: new records are appended here
  00000000000001048576.index
  00000000000001048576.timeindex
```

Each file is named after the first offset it holds, its **base offset**. Only the newest segment, the **active segment**, is written to. It's closed and a new one started (rolled) when it reaches `segment.bytes` (1 GB by default) or `segment.ms` (7 days).

To read from offset 1,200,000, the broker picks the segment whose base offset is the largest one at or below it (by binary search over the file names), looks up the nearest earlier entry in that segment's `.index` (one entry roughly every 4 KB of log, set by `index.interval.bytes`), and scans forward from that byte position. The `.timeindex` does the same for timestamps, which is how a consumer can start "from 9am yesterday" with `offsetsForTimes`.

Records are written in **batches**, exactly as the producer sent them, still compressed if the producer compressed them. The broker doesn't unpack them on the way in or out (unless the topic's `compression.type` differs from the producer's, which forces it to recompress).

```predict
prompt: Kafka doesn't cache records itself. It leaves that to the operating system, which keeps recently written and read file data in spare RAM (the page cache) and drops the oldest when it needs room. A consumer is 30 minutes behind on a busy topic, and another reads in real time. Which one is more likely to make the broker read from disk?
choices:
  - The one 30 minutes behind, because older data may have left the page cache
  - The real-time one, because the newest records haven't been flushed to disk yet
  - Neither, because Kafka keeps every partition in its own heap
  - Both equally, because every fetch reads the segment file from disk and then sends it
answer: 0
reveal: |
  Kafka writes to the operating system's page cache and lets the kernel flush it. A consumer at the head of the log reads data that was written moments ago, so it's still in memory. A lagging consumer asks for data that may have been evicted, which costs real disk reads and can evict hot data for everyone else. That's why one far-behind consumer replaying days of history can slow down a whole broker.
```

## Why it's fast

Three choices make a modest broker handle hundreds of megabytes a second:

- **Sequential appends.** Writes only ever go to the end of the active segment. Even spinning disks are quick at sequential writes, and there's no random I/O, no B-tree, no in-place update.
- **The page cache, not the heap.** Kafka keeps almost nothing in the JVM heap. Recent data sits in the kernel's page cache, which survives a broker process restart and isn't scanned by the garbage collector. Brokers are given a small heap (around 6 GB) and lots of free memory for the cache.
- **Zero-copy reads.** To send a batch to a consumer, the broker asks the kernel to copy bytes straight from the page cache to the socket (`sendfile`), without copying them into the JVM. This is lost when the connection uses TLS, because the data has to be encrypted in user space first. TLS brokers use noticeably more CPU for the same traffic.

Durability comes from replication, not from forcing every write to disk. By default Kafka doesn't call `fsync` per message; a record acknowledged with `acks=all` is in the page cache of every in-sync replica, and the next lesson covers what that promises.

## Getting rid of old data

Records are never deleted one at a time. The `cleanup.policy` decides what happens to **closed** segments:

- **`delete`** (the default): a segment is deleted once its newest record is older than `retention.ms` (7 days by default) or the partition exceeds `retention.bytes` (unlimited by default). Good for event streams: clicks, payments, logs.
- **`compact`**: a background **log cleaner** rewrites closed segments, keeping only the newest record for each key. Good for topics that represent the current state of something: user profiles, account settings, the latest price per instrument. A new consumer can read from offset 0 and end up with the full current state, however old some entries are.
- **`compact,delete`**: compact, and also delete segments past retention. Useful for "latest value per key, but forget keys nobody has written in 30 days".

To delete a key from a compacted topic, you write a **tombstone**: a record with that key and a null value. The cleaner keeps the tombstone for `delete.retention.ms` (1 day by default) so consumers that are behind still see the delete, then removes it along with the older values.

The cleaner only runs on a partition when enough of it is **dirty** (written since the last clean): `min.cleanable.dirty.ratio`, 0.5 by default. It never touches the active segment, so a compacted topic always holds some duplicates for recent keys. Consumers of a compacted topic must therefore expect to see several values for a key and keep the last.

```sim
name: compaction
title: Segments and the log cleaner
intro: 'Append updates and deletes for four users, then run the cleaner. Watch which records survive, which segment is never touched, and what a new consumer would rebuild from offset 0.'
challenges:
  - {text: 'Run the cleaner once and see that the active segment keeps its duplicates', metric: runs, op: '>=', value: 1}
  - {text: 'Delete a user, then run the cleaner until its tombstone is gone too', metric: tombstonesDropped, op: '>=', value: 1}
takeaway: |
  Compaction keeps the newest record per key in closed segments, keeps offsets unchanged (with gaps), and leaves the active segment alone. A tombstone survives one more pass, `delete.retention.ms`, so slow consumers learn about the delete before it disappears.
```

```sort
prompt: Pick the cleanup policy for each topic.
buckets: ['delete (retention)', 'compact', 'compact,delete']
items:
  - {text: 'Click events used for hourly analytics', bucket: 0, why: 'Events are facts about moments in time; old ones can go once every consumer has used them.'}
  - {text: 'The current shipping address for every customer, read by new services to build their own copy', bucket: 1, why: 'Only the latest value per customer matters, and it must survive however old it is.'}
  - {text: 'Kafka Connect''s own offsets topic', bucket: 1, why: 'Connect stores the latest position per connector partition; it is compacted by design.'}
  - {text: 'Application logs shipped to a search cluster', bucket: 0, why: 'Logs are kept for a fixed time and then deleted.'}
  - {text: 'The latest status of each delivery driver, where drivers who leave should eventually disappear', bucket: 2, why: 'Latest value per key while active, and keys with no writes for the retention period are removed.'}
  - {text: 'Payment events the ledger service replays when it rebuilds', bucket: 0, why: 'Every event matters, not just the latest per key, so compaction would lose history. Use long retention, or archive to object storage.'}
```

## Sizing the disks

The storage a topic needs on the cluster is:

> write rate × retention × replication factor, plus headroom

Leave at least 30–40% free: brokers misbehave badly when a disk fills, and a broker failure moves its partitions' traffic (and catch-up replication) onto the others.

```calc
title: Disk for a week of clickstream
prompt: Ripple's clickstream topic takes 40 MB/s on average after compression, is kept for 7 days, and has replication factor 3. How much disk does it need across the cluster, in TB, before headroom?
answer: 72.6
unit: TB
range: [70, 75]
steps: |
  One day: 40 MB/s × 86,400 s = **3,456,000 MB**, about 3.46 TB.

  Seven days: about **24.2 TB** of unique data.

  Three replicas: about **72.6 TB** across the cluster. With 40% headroom that's around 120 TB of raw disk, which is why long retention on large topics pushes teams towards tiered storage.
```

## Tiered storage

**Tiered storage** (KIP-405, production-ready from Kafka 3.9) splits a partition into a local tier on the broker's disk and a remote tier in object storage such as S3. Closed segments are copied to the remote tier, and local copies are deleted after a short `local.retention.ms`. Consumers reading old data are served from object storage through the broker.

It changes the economics: brokers keep only hours of data, so they're smaller, and adding or replacing a broker moves far less data. A consumer replaying months of history no longer evicts hot data from the page cache. The trade-off is slower reads of old data and a dependency on object storage. Compacted topics can't use it.

```bug
title: A topic that should hold the latest profile per user
prompt: This topic is meant to let any new service rebuild every user's current profile by reading from offset 0. Which lines will break that?
lang: properties
code: |
  # user-profiles
  cleanup.policy=delete
  retention.ms=604800000
  segment.bytes=1073741824
  min.cleanable.dirty.ratio=0.5
  # producer writes records with key = null, value = the full profile JSON
bug: [2, 6]
explain: |
  **Line 2**: with `delete`, profiles older than seven days vanish, which is Ripple's incident. It should be `compact`. **Line 6**: compaction keeps the newest record **per key**, so a null key gives the cleaner nothing to compact by; records must be keyed by user id. Line 3 only matters under `delete` (or `compact,delete`), and lines 4 and 5 are reasonable defaults.
fix: |
  # user-profiles
  cleanup.policy=compact
  segment.bytes=1073741824
  min.cleanable.dirty.ratio=0.5
  delete.retention.ms=86400000
  # producer writes records with key = user_id; a null value (tombstone) deletes the user
```

```faded
title: Fill in the storage facts
prompt: Fill each gap from memory.
text: |
  Kafka only appends to the [[active segment|oldest segment|index file]], and deletes or compacts whole [[closed segments|records|indexes]].
  Recent data is served from the [[page cache|JVM heap|index file]], and plain-text connections use [[zero-copy sendfile|a heap buffer per consumer|mmap of the index]] to send it.
  A compacted topic keeps the newest record per [[key|partition|segment]]; a record with a null value is a [[tombstone|marker batch|control record]].
  Disk needed is write rate × retention × [[replication factor|partition count|consumer groups]].
explain: Appends to the active segment, the page cache, compaction by key with tombstones, and the sizing rule cover most storage questions.
```

```recall
prompt: Explain how Kafka stores a partition and how it gets rid of old data, as you would to an interviewer who asks "why is Kafka fast?"
points:
  - A partition is a directory of segment files named by base offset, with sparse offset and time indexes; only the active segment is appended to
  - Sequential appends, the OS page cache instead of the heap, and zero-copy sendfile to consumers (lost with TLS)
  - Batches are stored as the producer sent them, compressed, and not unpacked by the broker
  - Retention deletes closed segments by age or size; compaction keeps the newest record per key, with tombstones for deletes, never touching the active segment
model: |
  Each partition is a directory of segment files, each named by the first offset it holds, with sparse indexes from offset and timestamp to byte position. Kafka only appends to the newest, active segment, so writes are sequential. It leaves caching to the operating system's page cache rather than the JVM heap, so recent data is read from memory, and it sends data to consumers with sendfile, copying straight from the page cache to the socket, though TLS loses that. Batches stay compressed as the producer sent them. Old data goes a segment at a time: delete policy removes closed segments past the retention time or size, and compaction rewrites closed segments to keep the latest record per key, with null-valued tombstones for deletes. The active segment is never cleaned, so consumers of a compacted topic still see duplicates.
```

```interview
say: |
  "I'd make the profiles topic compacted, keyed by user id, so a new service can read it from offset 0 and get every user's latest profile however old it is. Deletes are tombstones: a null value for the key, which the cleaner keeps for delete.retention.ms so slow readers see them. I'd remind consumers that the active segment isn't compacted, so they'll see several versions of recently changed users and should keep the last. For the clickstream topic next to it, I'd keep the default delete policy with seven days' retention: 40 MB/s for a week at replication factor 3 is about 73 TB, so I'd look at tiered storage before raising retention further."
followups:
  - q: Why doesn't Kafka keep recent messages in its own memory?
    a: The page cache is free memory the kernel manages, survives a broker restart, isn't touched by the garbage collector, and works with sendfile. Keeping data in the heap would mean long GC pauses and a cold cache after every restart.
  - q: A consumer reading from the start slows the whole broker down. Why?
    a: It reads old segments that aren't in the page cache, so the broker does real disk reads and pulls cold data into the cache, evicting the recent data that real-time consumers and replication need. Tiered storage, quotas, or reading history from a replica of the data in object storage help.
  - q: Can you delete a single record from a delete-policy topic, say for a GDPR request?
    a: Not in place. Options are a compacted topic with tombstones, short retention, encrypting each user's data with a per-user key and deleting the key (crypto-shredding), or keeping personal data out of long-lived topics.
weak: |
  "Kafka is fast because it's distributed and stores things in memory." Treats compaction as deleting old messages, and doesn't know about the active segment or tombstones.
strong: |
  Segments and indexes, sequential appends, page cache and zero-copy (and TLS losing it), cleanup per closed segment, compaction by key with tombstones and its duplicates in the active segment, and a sizing calculation with headroom and tiered storage.
```

```questions
- kind: check
  prompt: A topic should let new services rebuild the latest settings for every account by reading from the start. Which configuration fits?
  choices:
    - text: cleanup.policy=compact, with records keyed by account id
      correct: true
    - text: cleanup.policy=delete with retention.ms set to 30 days
      why: Accounts that haven't changed in 30 days would disappear.
    - text: cleanup.policy=compact, with records sent without a key for even spreading
      why: Compaction keeps the newest record per key, so it needs a key.
  explanation: Compaction by account id keeps each account's latest settings indefinitely.
- kind: check
  prompt: Why does a Kafka broker usually serve a real-time consumer without touching the disk?
  choices:
    - text: The newest records are still in the operating system's page cache
      correct: true
    - text: Kafka keeps the newest segment of every partition in the JVM heap until it's read
      why: Kafka deliberately keeps data out of the heap.
    - text: Producers send each record to subscribed consumers directly as well as to the broker
      why: Consumers always fetch from brokers.
  explanation: Kafka leans on the page cache, so the head of the log is served from memory.
- kind: check
  prompt: Ripple deletes a user from a compacted topic with a tombstone. When is the tombstone itself removed?
  choices:
    - text: After delete.retention.ms, on a later cleaner pass
      correct: true
    - text: Immediately, as soon as the cleaner removes the user's older values
      why: It is kept for a while so consumers that are behind still see the delete.
    - text: Never, because compaction always keeps the newest record for every key, tombstones included
      why: Tombstones are the exception; they are removed after delete.retention.ms.
  explanation: Tombstones live for delete.retention.ms (one day by default) so lagging readers learn about the delete.
- kind: check
  type: numeric
  prompt: A topic receives 10 MB/s, keeps 3 days of data and has replication factor 3. About how many TB of disk does it use across the cluster, before headroom?
  answer: 7.8
  unit: TB
  tolerance: 0.1
  explanation: 10 MB/s × 259,200 s is about 2.6 TB, times 3 replicas is about 7.8 TB.
- kind: fire
  prompt: Which segment does the log cleaner never compact?
  choices:
    - text: The active segment
      correct: true
    - text: The oldest segment
      why: The oldest segments are exactly what it cleans.
    - text: Any segment containing tombstones
      why: Those are cleaned like any other closed segment.
  explanation: Only closed segments are cleaned, so recent keys can appear several times.
- kind: fire
  prompt: What does a segment file's name tell you?
  choices:
    - text: The offset of the first record it holds
      correct: true
    - text: The wall-clock time the segment was created at
      why: That's in the time index, not the name.
    - text: The id of the broker that wrote and owns it
      why: Every replica uses the same file names.
  explanation: Files are named by base offset, which is how a lookup finds the right segment.
- kind: fire
  prompt: What does enabling TLS cost a Kafka broker, apart from the handshakes?
  choices:
    - text: Zero-copy reads, so sending to consumers uses more CPU
      correct: true
    - text: Compression, because encrypted data can't be compressed
      why: Producers compress before encryption; batches stay compressed.
    - text: The page cache, because encrypted data can't be cached
      why: Data is stored unencrypted on disk and still cached.
  explanation: Bytes must be encrypted in user space, so sendfile can't be used.
- kind: fire
  prompt: What does tiered storage keep on the broker's local disk?
  choices:
    - text: Recent segments; older closed ones move to object storage
      correct: true
    - text: Only the indexes; all record data lives in object storage
      why: Recent segments stay local for fast reads and replication.
    - text: Everything, with a second copy in object storage kept as a backup
      why: The point is that local copies are deleted after local.retention.ms.
  explanation: Brokers hold hours, object storage holds the rest, so brokers are smaller and cheaper to move.
```
