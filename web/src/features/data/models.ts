// The maths behind the Data Engineering widgets (sims.tsx). Pure functions over plain numbers, so they are
// unit-tested without a browser (models.test.ts). Each model is a deliberate simplification of the real system:
// it keeps the mechanism a lesson teaches and drops everything else.

// ---------- Kafka replication: acks, min.insync.replicas, unclean election ----------
export type Acks = "0" | "1" | "all";
export type RepScenario = "leaderDies" | "followersLag" | "twoDown";
export interface RepCfg { acks: Acks; minIsr: number; unclean: boolean; scenario: RepScenario }
export interface RepResult {
  acked: number; lost: number; rejected: number; offline: boolean; isr: string[]; copies: number; story: string[];
}
const BATCH = 50;
/** One partition, replication factor 3, leader B1. Each scenario writes a batch of 50 messages around a failure. */
export function replicate(c: RepCfg): RepResult {
  const story: string[] = [];
  if (c.scenario === "leaderDies") {
    story.push("All three replicas are in sync. The producer sends 50 messages to the leader, B1.");
    if (c.acks === "all") {
      story.push("With acks=all, B1 answers only after B2 and B3 have fetched the batch, so all three hold it.");
      story.push("B1 dies. B2 is elected from the in-sync replicas and already has all 50.");
      return { acked: BATCH, lost: 0, rejected: 0, offline: false, isr: ["B2", "B3"], copies: 2, story };
    }
    story.push(c.acks === "1" ? "With acks=1, B1 answers as soon as the batch is in its own log, before the followers fetch it." : "With acks=0, the producer doesn't wait for any answer at all.");
    story.push("B1 dies before B2 and B3 fetch the batch. B2 becomes leader without those 50 messages, and B1's copy is truncated when it rejoins.");
    return { acked: c.acks === "1" ? BATCH : 0, lost: BATCH, rejected: 0, offline: false, isr: ["B2", "B3"], copies: 2, story };
  }
  const dies = c.scenario === "followersLag";
  story.push(dies ? "B2 and B3 fall behind (a slow disk and a long GC pause) and drop out of the ISR. Only B1 is in sync." : "B2 and B3 crash. Only B1 is left, and it is the whole ISR.");
  const guarded = c.acks === "all" && c.minIsr >= 2;
  if (guarded) {
    story.push(`acks=all with min.insync.replicas=${c.minIsr}: the ISR has 1 replica, so B1 rejects the writes with NotEnoughReplicas. The producer retries and alerts; nothing is acknowledged that only one broker holds.`);
    if (dies) story.push("B1 then dies. B2 and B3 are behind but nothing they lack was ever acknowledged, so electing one of them loses nothing.");
    return { acked: 0, lost: 0, rejected: BATCH, offline: false, isr: dies ? ["B2"] : ["B1"], copies: dies ? 1 : 1, story };
  }
  const acked = c.acks === "0" ? 0 : BATCH;
  story.push(c.acks === "0" ? "acks=0: the producer sends and moves on." : `B1 accepts the 50 messages with one copy: acks=${c.acks}${c.acks === "all" ? ", but min.insync.replicas=1 lets an ISR of one count as everyone" : ""}.`);
  if (!dies) {
    story.push("Nothing is lost yet, but every acknowledged message exists on one disk. One more failure loses them.");
    return { acked, lost: 0, rejected: 0, offline: false, isr: ["B1"], copies: 1, story };
  }
  story.push("B1 dies. No in-sync replica is left.");
  if (c.unclean) {
    story.push("Unclean leader election is on, so B2 becomes leader without the 50 messages. The partition is back at once, and the 50 are gone.");
    return { acked, lost: BATCH, rejected: 0, offline: false, isr: ["B2"], copies: 1, story };
  }
  story.push("Unclean election is off, so the partition stays offline until B1 comes back with its data. Nothing is lost, but nothing can be written either.");
  return { acked, lost: 0, rejected: 0, offline: true, isr: [], copies: 0, story };
}
/** True when no scenario loses an acknowledged message, or acknowledges one that only a single broker holds. */
export function safeEverywhere(c: Omit<RepCfg, "scenario">): boolean {
  return c.acks !== "0" && (["leaderDies", "followersLag", "twoDown"] as RepScenario[]).every((s) => {
    const r = replicate({ ...c, scenario: s });
    return r.lost === 0 && !(r.acked > 0 && r.copies < 2);
  });
}

// ---------- Producer batching ----------
export type Codec = "none" | "lz4" | "zstd";
export interface BatchCfg { rate: number; size: number; lingerMs: number; batchKb: number; codec: Codec; partitions: number }
export interface BatchResult { perBatch: number; batchesPerSec: number; waitMs: number; mbps: number; ratio: number; brokerLoad: number; full: boolean }
const CODEC_BASE: Record<Codec, number> = { none: 1, lz4: 0.55, zstd: 0.4 };
const BROKER_REQ_CAP = 30000;    // produce requests a 3-broker cluster handles per second before request handling saturates
const BROKER_MB_CAP = 300;       // and the bytes per second it can take in
/** Records accumulate per partition until the batch is full or linger.ms passes. With linger 0 a batch still
 *  gathers whatever arrives while the sender thread is busy (about 0.2 ms here). */
export function batching(c: BatchCfg): BatchResult {
  const perPartition = c.rate / c.partitions;                        // records per second per partition
  const capacity = Math.max(1, Math.floor((c.batchKb * 1024) / c.size));
  const window = Math.max(c.lingerMs, 0.2);
  const fillMs = (capacity / Math.max(perPartition, 1e-9)) * 1000;
  const waitMs = Math.min(window, fillMs);
  const perBatch = Math.max(1, Math.min(capacity, (perPartition * waitMs) / 1000));
  const batchesPerSec = c.rate / perBatch;
  const ratio = c.codec === "none" ? 1 : CODEC_BASE[c.codec] + (1 - CODEC_BASE[c.codec]) * Math.exp(-perBatch / 25);
  const mbps = (c.rate * c.size * ratio) / 1e6;
  const brokerLoad = Math.max(batchesPerSec / BROKER_REQ_CAP, mbps / BROKER_MB_CAP);
  return { perBatch, batchesPerSec, waitMs, mbps, ratio, brokerLoad, full: fillMs <= window };
}

// ---------- Consumer group rebalancing ----------
export type Assignor = "eager" | "cooperative";
export type GroupEvent = "join" | "restart" | "slowpoll";
export interface GroupCfg { partitions: number; consumers: number; assignor: Assignor; staticMembers: boolean; commitSec: number; event: GroupEvent; ratePerPartition: number }
export interface GroupResult { rebalances: number; moved: number; pausedPartitionSec: number; duplicates: number; idle: number; story: string }
const REBALANCE_SEC = 3;   // join and sync round trips, with the group coordinator
const RESTART_SEC = 30;    // one consumer's restart in a rolling deploy
/** Partitions assigned round-robin; owner(i) is the consumer that holds partition i. */
export const owners = (partitions: number, consumers: number) => Array.from({ length: partitions }, (_, i) => i % Math.max(1, consumers));
export function rebalance(c: GroupCfg): GroupResult {
  const n = Math.max(1, c.consumers), P = c.partitions;
  const idle = Math.max(0, n - P);
  const share = P / Math.min(n, P);                              // partitions per active consumer
  if (c.event === "join") {
    const before = owners(P, n), after = owners(P, n + 1);
    const moved = before.filter((o, i) => o !== after[i]).length;
    const minimal = Math.round(P / (n + 1));                     // a sticky assignor moves only the new member's share
    if (c.assignor === "eager")
      return { rebalances: 1, moved, pausedPartitionSec: P * REBALANCE_SEC, duplicates: 0, idle: Math.max(0, n + 1 - P),
        story: `Every consumer revokes all its partitions, the group rejoins, and ${moved} of ${P} partitions end up with a new owner. All ${P} stop for about ${REBALANCE_SEC} s.` };
    return { rebalances: 2, moved: minimal, pausedPartitionSec: minimal * REBALANCE_SEC * 2, duplicates: 0, idle: Math.max(0, n + 1 - P),
      story: `Cooperative rebalancing takes two rounds, but only the ${minimal} partitions that move to the new consumer pause. The rest keep flowing.` };
  }
  if (c.event === "restart") {
    if (c.staticMembers)
      return { rebalances: 0, moved: 0, pausedPartitionSec: n * share * RESTART_SEC, duplicates: 0, idle,
        story: `Each consumer has a group.instance.id and comes back within session.timeout.ms, so the coordinator keeps its partitions for it. No rebalances; each consumer's ${Math.round(share)} partitions just wait about ${RESTART_SEC} s while it restarts.` };
    const rebalances = 2 * n;                                    // one when it leaves, one when it comes back
    const perRebalance = c.assignor === "eager" ? P : share;
    return { rebalances, moved: Math.round(rebalances * share), pausedPartitionSec: Math.round(rebalances * perRebalance * REBALANCE_SEC + n * share * REBALANCE_SEC), duplicates: 0, idle,
      story: `${n} consumers each leave and rejoin: ${rebalances} rebalances. ${c.assignor === "eager" ? `Each one stops all ${P} partitions.` : `Cooperative rebalancing pauses only the leaving consumer's ${Math.round(share)} partitions each time.`}` };
  }
  // slowpoll: one consumer takes longer than max.poll.interval.ms, is removed, and its uncommitted work is redone.
  const lostWork = Math.round(share * c.ratePerPartition * c.commitSec / 2);
  const perRebalance = c.assignor === "eager" ? P : share;
  return { rebalances: 2, moved: Math.round(share * 2), pausedPartitionSec: Math.round(2 * perRebalance * REBALANCE_SEC), duplicates: lostWork, idle,
    story: `The slow consumer misses max.poll.interval.ms and is removed. Its ${Math.round(share)} partitions go to others, who start from the last committed offset, about ${c.commitSec / 2} s of work back, so roughly ${lostWork.toLocaleString("en-GB")} records are processed twice. When it finishes and polls again it rejoins: a second rebalance.` };
}

// ---------- Exactly-once: consume, transform, produce ----------
export type Fault = "retry" | "crash";
export interface EosCfg { idempotent: boolean; transactions: boolean; readCommitted: boolean; dbSink: boolean; upsert: boolean; fault: Fault }
export interface EosResult { logDups: number; readerDups: number; sinkDups: number; steps: string[] }
export function exactlyOnce(c: EosCfg): EosResult {
  const steps: string[] = [];
  const tx = c.transactions;
  if (c.transactions && !c.idempotent) steps.push("Transactions require the idempotent producer, so enable.idempotence is switched on with them.");
  const idem = c.idempotent || c.transactions;
  if (c.dbSink) {
    steps.push("The job reads order events and writes each result to Postgres over JDBC. Kafka's transactions stop at Kafka.");
    if (c.fault === "retry") steps.push("The insert times out, but it had committed; the job retries it.");
    else steps.push("The job writes 100 rows, then crashes before committing its consumer offsets, and restarts from the last commit.");
    const dups = c.upsert ? 0 : c.fault === "retry" ? 1 : 100;
    steps.push(c.upsert ? "The writes are upserts keyed on the event id, so the repeats overwrite the same rows. Effectively once." : `Plain inserts: ${dups} duplicate row${dups === 1 ? "" : "s"}. Only an idempotent write (an upsert on the event id) or a sink that joins the transaction fixes this.`);
    return { logDups: 0, readerDups: 0, sinkDups: dups, steps };
  }
  if (c.fault === "retry") {
    steps.push("The broker writes the batch, but the acknowledgement is lost; the producer retries it.");
    if (idem) { steps.push("The idempotent producer numbers each batch per partition. The broker sees a sequence number it already has and drops the retry."); return { logDups: 0, readerDups: 0, sinkDups: 0, steps }; }
    steps.push("Without idempotence the broker appends the batch again: one duplicate in the output topic, and every reader sees it.");
    return { logDups: 1, readerDups: 1, sinkDups: 0, steps };
  }
  steps.push("The job produces 100 results, then crashes before its input offsets are committed. On restart it reprocesses those 100 inputs.");
  if (!tx) {
    steps.push(idem ? "Idempotence only removes retries within one producer session. The restarted job is a new session, so the 100 results are written again." : "The 100 results are written again.");
    return { logDups: 100, readerDups: 100, sinkDups: 0, steps };
  }
  steps.push("With transactions, the outputs and the input offsets were in one transaction. The crash aborted it, so the restarted job's new transaction is the only one that commits.");
  steps.push("The aborted records are still in the log, marked by an abort marker.");
  if (c.readCommitted) { steps.push("A read_committed consumer skips aborted records, so it sees each result once."); return { logDups: 100, readerDups: 0, sinkDups: 0, steps }; }
  steps.push("But this consumer uses the default isolation.level=read_uncommitted, so it reads the aborted copies too.");
  return { logDups: 100, readerDups: 100, sinkDups: 0, steps };
}

// ---------- Log compaction ----------
export interface Rec { offset: number; key: string; value: string | null }   // null is a tombstone
export interface Segment { base: number; records: Rec[]; active: boolean }
export function segments(log: Rec[], perSegment: number): Segment[] {
  // A segment covers a fixed offset range; compaction leaves gaps in offsets but never renumbers or moves records.
  const out: Segment[] = [];
  for (const r of log) {
    const base = Math.floor(r.offset / perSegment) * perSegment;
    if (!out.length || out[out.length - 1].base !== base) out.push({ base, records: [], active: false });
    out[out.length - 1].records.push(r);
  }
  if (out.length) out[out.length - 1].active = true;
  return out;
}
/** The cleaner keeps the newest record per key in the closed segments, never touches the active segment, and keeps a
 *  tombstone for one more pass (delete.retention.ms) so slow consumers can still see the delete. */
export function compact(log: Rec[], perSegment: number, seenTombstones: Set<number>): { log: Rec[]; removed: number; tombstonesDropped: number; nextSeen: Set<number> } {
  const segs = segments(log, perSegment);
  const closed = segs.filter((s) => !s.active).flatMap((s) => s.records);
  const active = segs.filter((s) => s.active).flatMap((s) => s.records);
  const latest = new Map<string, number>();
  for (const r of log) latest.set(r.key, r.offset);
  const nextSeen = new Set<number>();
  let tombstonesDropped = 0;
  const kept = closed.filter((r) => {
    if (latest.get(r.key) !== r.offset) return false;
    if (r.value === null) {
      if (seenTombstones.has(r.offset)) { tombstonesDropped++; return false; }
      nextSeen.add(r.offset);
    }
    return true;
  });
  const out = [...kept, ...active];
  return { log: out, removed: log.length - out.length, tombstonesDropped, nextSeen };
}
/** What a consumer that reads the whole topic from offset 0 ends up with: the latest value per key. */
export function materialise(log: Rec[]): Record<string, string> {
  const m: Record<string, string> = {};
  for (const r of log) { if (r.value === null) delete m[r.key]; else m[r.key] = r.value; }
  return m;
}

// ---------- Flink backpressure ----------
export interface FlowCfg { rate: number; parallelism: number; hotShare: number; sinkBatch: boolean; windowCapacity: number }
export interface OpLoad { name: string; capacity: number; load: number; status: "ok" | "busy" | "backpressured" }
export interface FlowResult { ops: OpLoad[]; throughput: number; lagGrowth: number; bottleneck: string }
/** Records per second one subtask can handle for each operator. */
export const OP_CAPACITY = { source: 50000, parse: 25000, sinkRow: 6000, sinkBatch: 30000 };
export function backpressure(c: FlowCfg): FlowResult {
  const p = c.parallelism;
  // a keyed operator's busiest subtask gets the hot key plus its share of the rest
  const hotFactor = c.hotShare + (1 - c.hotShare) / p;
  const caps = [
    { name: "Kafka source", capacity: OP_CAPACITY.source * p },
    { name: "Parse and filter", capacity: OP_CAPACITY.parse * p },
    { name: "keyBy → 1-min window", capacity: c.windowCapacity / hotFactor },
    { name: c.sinkBatch ? "Sink (batched writes)" : "Sink (one write per record)", capacity: (c.sinkBatch ? OP_CAPACITY.sinkBatch : OP_CAPACITY.sinkRow) * p },
  ];
  const throughput = Math.min(c.rate, ...caps.map((x) => x.capacity));
  const bi = caps.findIndex((x) => x.capacity === Math.min(...caps.map((y) => y.capacity)));
  const limited = throughput < c.rate;
  const ops: OpLoad[] = caps.map((x, i) => ({
    ...x, load: throughput / x.capacity,
    status: limited && i === bi ? "busy" : limited && i < bi ? "backpressured" : "ok",
  }));
  return { ops, throughput, lagGrowth: Math.max(0, c.rate - throughput), bottleneck: limited ? caps[bi].name : "" };
}

// ---------- Event time and watermarks ----------
export interface Ev { id: number; event: number; arrival: number }   // seconds
/** A fixed, out-of-order stream across five one-minute windows: mostly a few seconds late, a few very late. */
export const EVENTS: Ev[] = (() => {
  const delays = [2, 5, 1, 9, 3, 40, 4, 2, 7, 95, 3, 6, 1, 12, 4, 30, 2, 8, 150, 5, 3, 2, 20, 6, 4];
  return delays.map((d, i) => ({ id: i + 1, event: 6 + i * 12, arrival: 6 + i * 12 + d })).sort((a, b) => a.arrival - b.arrival || a.id - b.id);
})();
export interface WmCfg { bound: number; lateness: number; sideOutput: boolean }
export interface WindowOut { start: number; first: number | null; firedAt: number | null; final: number; updates: number }
export interface WmResult { windows: WindowOut[]; dropped: number[]; side: number[]; delay: number; complete: number }
export function watermarks(c: WmCfg, events: Ev[] = EVENTS, width = 60): WmResult {
  const last = Math.max(...events.map((e) => e.event));
  const windows: WindowOut[] = Array.from({ length: Math.floor(last / width) + 1 }, (_, i) => ({ start: i * width, first: null, firedAt: null, final: 0, updates: 0 }));
  const counts = windows.map(() => 0);
  const dropped: number[] = [], side: number[] = [];
  let maxSeen = -Infinity;
  const fire = (wm: number, at: number) => windows.forEach((w, i) => {
    if (w.firedAt === null && wm >= w.start + width) { w.firedAt = at; w.first = counts[i]; w.final = counts[i]; }
  });
  for (const e of events) {
    const wi = Math.floor(e.event / width), w = windows[wi];
    const wmBefore = maxSeen - c.bound;
    if (w.firedAt !== null) {
      if (wmBefore < w.start + width + c.lateness) { counts[wi]++; w.final = counts[wi]; w.updates++; }
      else (c.sideOutput ? side : dropped).push(e.id);
    } else counts[wi]++;
    maxSeen = Math.max(maxSeen, e.event);
    fire(maxSeen - c.bound, e.arrival);
  }
  // end of input: a final watermark flushes the rest
  windows.forEach((w, i) => { if (w.firedAt === null) { w.firedAt = Infinity; w.first = counts[i]; w.final = counts[i]; } });
  const truth = windows.map((w) => events.filter((e) => Math.floor(e.event / width) === Math.floor(w.start / width)).length);
  const complete = windows.filter((w, i) => w.first === truth[i]).length;
  const fired = windows.filter((w) => Number.isFinite(w.firedAt!));
  const delay = fired.length ? fired.reduce((s, w) => s + (w.firedAt! - (w.start + width)), 0) / fired.length : 0;
  return { windows, dropped, side, delay, complete };
}

// ---------- Flink checkpoints ----------
export interface CkCfg { intervalSec: number; stateGb: number; incremental: boolean; unaligned: boolean; skewSec: number; uploadMbps: number }
export interface CkResult { alignSec: number; uploadSec: number; durationSec: number; failed: boolean; replaySec: number; restoreSec: number; visibilitySec: number; inflightMb: number }
const CHANGED = 0.08;         // share of state that changes between two checkpoints, for incremental RocksDB checkpoints
const TIMEOUT = 600;          // execution.checkpointing.timeout
export function checkpoint(c: CkCfg): CkResult {
  const inflightMb = c.unaligned ? Math.min(2000, c.skewSec * 40) : 0;     // buffered records stored with the checkpoint
  const alignSec = c.unaligned ? 0.2 : c.skewSec;
  const uploadMb = c.stateGb * 1024 * (c.incremental ? CHANGED : 1) + inflightMb;
  const uploadSec = uploadMb / c.uploadMbps;
  const durationSec = alignSec + uploadSec;
  const failed = durationSec > TIMEOUT;
  const restoreSec = (c.stateGb * 1024) / (c.uploadMbps * 2);              // downloading is faster than uploading here
  return { alignSec, uploadSec, durationSec, failed, replaySec: c.intervalSec / 2 + durationSec, restoreSec,
    visibilitySec: c.intervalSec + durationSec, inflightMb };
}

// ---------- Spark stages and shuffles ----------
export interface PlanCfg { join: boolean; broadcast: boolean; groupBy: boolean; orderBy: boolean; prune: boolean; udfFilter: boolean }
export interface Stage { id: number; ops: string[]; readGb: number; shuffleWriteGb: number; note: string }
export interface PlanResult { stages: Stage[]; shuffleGb: number; scanGb: number; minutes: number }
const RAW_GB = 600, DIM_GB = 4;
/** events (600 GB of Parquet) filtered to one week (10%), joined to users (4 GB), grouped by country, sorted, written. */
export function plan(c: PlanCfg): PlanResult {
  const colShare = c.prune ? 0.25 : 1;                      // Parquet column pruning reads only the columns used
  const rowShare = c.udfFilter ? 1 : 0.1;                   // a filter Spark can push down skips whole row groups and files
  const scanGb = RAW_GB * colShare * rowShare;
  const afterFilter = RAW_GB * colShare * 0.1;
  const stages: Stage[] = [];
  let ops: string[] = [`Scan events${c.prune ? " (3 of 12 columns)" : " (all columns)"}`, c.udfFilter ? "Filter by a Python UDF (after the scan)" : "Filter week (pushed into the scan)"];
  let readGb = scanGb, current = afterFilter;
  const cut = (shuffleWriteGb: number, note: string, nextOps: string[]) => {
    stages.push({ id: stages.length, ops, readGb, shuffleWriteGb, note });
    ops = nextOps; readGb = shuffleWriteGb;
  };
  if (c.join && c.broadcast) {
    ops.push(`Broadcast hash join with users (${DIM_GB} GB sent to every executor)`);
  } else if (c.join) {
    stages.push({ id: stages.length, ops: ["Scan users"], readGb: DIM_GB, shuffleWriteGb: DIM_GB, note: "Shuffle users by user_id" });
    cut(current, "Shuffle events by user_id", ["Sort-merge join on user_id"]);
    readGb = current + DIM_GB;
  }
  if (c.groupBy) {
    ops.push("Partial aggregate by country (map-side)");
    const partial = 0.002;                                    // one partial row per country per task
    cut(partial, "Shuffle partial counts by country", ["Final aggregate by country"]);
    current = partial;
  }
  if (c.orderBy) {
    cut(current, "Range-partition by count (sampled first)", ["Sort within partitions"]);
  }
  ops.push("Write Parquet");
  stages.push({ id: stages.length, ops, readGb, shuffleWriteGb: 0, note: "" });
  const shuffleGb = stages.reduce((s, x) => s + x.shuffleWriteGb, 0);
  const minutes = scanGb / 40 + shuffleGb / 8 + (c.join && c.broadcast ? 0.3 : 0) + stages.length * 0.2;
  return { stages, shuffleGb, scanGb, minutes };
}

// ---------- Spark skew ----------
export type SkewFix = "none" | "salt" | "aqe" | "broadcast";
export interface SkewCfg { hotShare: number; fix: SkewFix; salts: number; partitions: number; cores: number; totalRows: number }
export interface SkewResult { tasks: number[]; stageSec: number; medianSec: number; maxSec: number; ratio: number; extraRows: number }
const ROWS_PER_SEC = 2e6;     // rows one task joins per second
export function skew(c: SkewCfg): SkewResult {
  const hot = c.totalRows * c.hotShare, rest = c.totalRows - hot;
  const even = rest / c.partitions;
  let tasks = Array.from({ length: c.partitions }, () => even);
  let extraRows = 0;
  if (c.fix === "broadcast") {
    tasks = tasks.map(() => c.totalRows / c.partitions);      // no shuffle on the big side: rows stay where they were read
  } else if (c.fix === "salt") {
    for (let s = 0; s < c.salts; s++) tasks[(s * 7) % c.partitions] += hot / c.salts;
    extraRows = 0;                                            // the small side is copied salts times instead
  } else if (c.fix === "aqe") {
    const median = even;
    const chunk = Math.max(median, 5 * median);
    const pieces = Math.ceil(hot / chunk);
    tasks.push(...Array.from({ length: pieces - 1 }, () => hot / pieces));
    tasks[0] += hot / pieces;
  } else tasks[0] += hot;
  const secs = tasks.map((r) => r / ROWS_PER_SEC);
  const sorted = [...secs].sort((a, b) => a - b);
  const medianSec = sorted[Math.floor(sorted.length / 2)];
  const maxSec = sorted[sorted.length - 1];
  const waves = Math.ceil(secs.length / c.cores);
  const stageSec = Math.max(maxSec, (secs.reduce((a, b) => a + b, 0) / c.cores), waves * medianSec);
  return { tasks: secs, stageSec, medianSec, maxSec, ratio: maxSec / medianSec, extraRows };
}

// ---------- Lakehouse file pruning ----------
export type PartitionBy = "none" | "date" | "date-customer";
export interface PruneCfg { partitionBy: PartitionBy; clustered: boolean; fileMb: number; compacted: boolean }
export interface PruneResult { files: number; filesScanned: number; gbScanned: number; avgFileMb: number; partitions: number; smallFiles: boolean; planningSec: number }
const TABLE_GB = 3000, DAYS = 730, CUSTOMERS = 20000, ACTIVE_PER_DAY = 4000;
/** Query: one customer's events on one day, from two years of events. */
export function prune(c: PruneCfg): PruneResult {
  const perDayGb = TABLE_GB / DAYS;
  let partitions = 1, avgFileMb = c.fileMb, files: number, filesScanned: number;
  if (c.partitionBy === "date-customer") {
    partitions = DAYS * ACTIVE_PER_DAY;
    const perPartMb = (perDayGb * 1024) / ACTIVE_PER_DAY;    // about 1 MB per customer-day
    const streamingWrites = c.compacted ? 1 : 6;              // each micro-batch adds a file to every partition it touches
    avgFileMb = Math.min(c.fileMb, perPartMb / streamingWrites);
    files = Math.ceil(perPartMb / avgFileMb) * partitions;
    filesScanned = Math.ceil(perPartMb / avgFileMb);
  } else {
    const fileMb = c.compacted ? c.fileMb : Math.min(c.fileMb, 16);
    avgFileMb = fileMb;
    files = Math.ceil((TABLE_GB * 1024) / fileMb);
    const scope = c.partitionBy === "date" ? perDayGb : TABLE_GB;
    partitions = c.partitionBy === "date" ? DAYS : 1;
    const inScope = Math.ceil((scope * 1024) / fileMb);
    // min/max stats on customer_id skip files only when the data is clustered by it
    filesScanned = c.clustered ? Math.max(1, Math.ceil(inScope / Math.min(inScope, CUSTOMERS / 50))) : inScope;
  }
  const gbScanned = (filesScanned * avgFileMb) / 1024;
  return { files, filesScanned, gbScanned, avgFileMb, partitions, smallFiles: avgFileMb < 32, planningSec: files / 20000 };
}

// ---------- Orchestration: idempotent daily runs ----------
export type WriteMode = "append" | "overwrite";
export type DateSource = "now" | "logical";
export type RunEvent = "retry" | "backfill" | "late";
export interface RunCfg { mode: WriteMode; date: DateSource; event: RunEvent }
export interface DayRow { day: number; rows: number; expected: number }
export interface RunResult { days: DayRow[]; wrong: number; story: string }
const DAILY = 1000;
/** Days 1 to 11 have each been loaded once with 1,000 rows. Then one more run happens. A run for logical day d,
 *  executed on day r, writes to partition d when it uses the logical date and to partition r when it uses now(). */
export function runs(c: RunCfg): RunResult {
  const days: DayRow[] = Array.from({ length: 11 }, (_, i) => ({ day: i + 1, rows: DAILY, expected: DAILY }));
  const write = (logicalDay: number, rows: number, runDay: number) => {
    const row = days[(c.date === "logical" ? logicalDay : runDay) - 1];
    row.rows = c.mode === "overwrite" ? rows : row.rows + rows;
  };
  let story: string;
  if (c.event === "retry") {
    story = "Day 7's run wrote its rows, then failed on its last step. The scheduler retries it the same day.";
    write(7, DAILY, 7);
  } else if (c.event === "backfill") {
    story = "A bug dropped 100 rows a day on days 3 to 6. After the fix, on day 11, you backfill those four dates with 1,100 rows each.";
    for (let d = 3; d <= 6; d++) { days[d - 1].expected = DAILY + 100; write(d, DAILY + 100, 11); }
  } else {
    story = "200 late events for day 4 arrive on day 9. You rerun day 4 on day 9 so it includes them.";
    days[3].expected += 200;
    write(4, DAILY + 200, 9);
  }
  return { days, wrong: days.reduce((s, d) => s + Math.abs(d.rows - d.expected), 0), story };
}

// ---------- Kubernetes: Deployment vs StatefulSet ----------
export type Workload = "deployment" | "statefulset";
export type Storage = "emptydir" | "pvc";
export interface Pod { name: string; node: string; zone: string; volume: string | null; data: boolean; status: "Running" | "Pending" | "Gone" }
export interface PodState { pods: Pod[]; log: string[]; nextId: number; nodes: Record<string, { zone: string; up: boolean }>; volumes: Record<string, { zone: string; data: boolean }> }
const NODES = { "node-a": { zone: "zone-a", up: true }, "node-b": { zone: "zone-b", up: true }, "node-c": { zone: "zone-c", up: true } };
const rnd = (n: number) => ["7f9c2", "b81da", "4kq2x", "m3n8p", "x7w2c", "q9z4t", "h2j6k", "p5s1v"][n % 8];
export function initialPods(kind: Workload, storage: Storage): PodState {
  const nodes = JSON.parse(JSON.stringify(NODES));
  const volumes: PodState["volumes"] = {};
  const pods = [0, 1, 2].map((i) => {
    const node = Object.keys(nodes)[i];
    const volume = storage === "pvc" ? (kind === "statefulset" ? `data-kafka-${i}` : "data-shared") : null;
    if (volume) volumes[volume] = { zone: nodes[node].zone, data: true };
    return { name: kind === "statefulset" ? `kafka-${i}` : `kafka-${rnd(i)}`, node, zone: nodes[node].zone, volume, data: true, status: "Running" as const };
  });
  return { pods, log: ["Three brokers running, one per zone, each with its partitions on disk."], nextId: 3, nodes, volumes };
}
/** Reschedule a pod: a StatefulSet pod keeps its name and volume (and must run in the volume's zone); a Deployment pod
 *  gets a new name, and an emptyDir comes back empty. */
function replace(s: PodState, kind: Workload, storage: Storage, i: number, why: string): PodState {
  const old = s.pods[i];
  const name = kind === "statefulset" ? old.name : `kafka-${rnd(s.nextId)}`;
  const needZone = storage === "pvc" && old.volume ? s.volumes[old.volume].zone : null;
  const node = Object.entries(s.nodes).find(([n, v]) => v.up && n !== old.node && (!needZone || v.zone === needZone))?.[0]
    ?? (s.nodes[old.node].up && (!needZone || s.nodes[old.node].zone === needZone) ? old.node : undefined);
  const pods = [...s.pods];
  const log = [...s.log];
  if (!node) {
    pods[i] = { ...old, name, status: "Pending", data: false };
    log.push(`${why} ${name} is Pending: its volume ${old.volume} is in ${needZone} and no node there is up. A zonal disk can't follow the pod to another zone.`);
    return { ...s, pods, log, nextId: s.nextId + 1 };
  }
  const data = storage === "pvc" ? s.volumes[old.volume!].data : false;
  pods[i] = { name, node, zone: s.nodes[node].zone, volume: old.volume, data, status: "Running" };
  const identity = kind === "statefulset" ? `It comes back as ${name}, with the same DNS name and broker id.` : `It comes back as ${name}: a new name, so a new broker id unless you pin one.`;
  const disk = storage === "pvc" ? (kind === "statefulset" ? `It reattaches ${old.volume}, so its partitions are still there.` : `Every replica of a Deployment mounts the same claim, ${old.volume}: brokers would share one disk, which Kafka can't do.`) : "emptyDir was deleted with the old pod, so it starts empty and re-replicates every partition from the others.";
  log.push(`${why} ${identity} ${disk}`);
  return { ...s, pods, log, nextId: s.nextId + 1 };
}
export type PodAction = "kill" | "zone" | "scaleDown" | "scaleUp";
export function podAction(s: PodState, kind: Workload, storage: Storage, a: PodAction): PodState {
  if (a === "kill") return replace(s, kind, storage, 1, `You delete ${s.pods[1].name}.`);
  if (a === "zone") {
    const nodes = { ...s.nodes, "node-b": { ...s.nodes["node-b"], up: false } };
    const i = s.pods.findIndex((p) => p.node === "node-b" && p.status === "Running");
    const next = { ...s, nodes };
    if (i < 0) return { ...next, log: [...s.log, "node-b goes down, but no broker was running on it."] };
    return replace(next, kind, storage, i, `node-b in zone-b fails.`);
  }
  if (a === "scaleDown") {
    if (s.pods.length <= 2) return s;
    const pods = s.pods.slice(0, -1);
    const gone = kind === "statefulset" ? s.pods[2].name : s.pods[2].name;
    return { ...s, pods, log: [...s.log, kind === "statefulset" ? `Scaling to 2 removes the highest ordinal, ${gone}, first. Its claim data-kafka-2 is kept, not deleted.` : `Scaling to 2 removes an arbitrary pod, ${gone}. ${storage === "emptydir" ? "Its data goes with it." : ""}`] };
  }
  if (s.pods.length >= 3) return s;
  const name = kind === "statefulset" ? "kafka-2" : `kafka-${rnd(s.nextId)}`;
  const volume = storage === "pvc" ? (kind === "statefulset" ? "data-kafka-2" : "data-shared") : null;
  const data = !!(volume && s.volumes[volume]?.data && kind === "statefulset");
  const node = s.nodes["node-c"].up ? "node-c" : "node-a";
  return { ...s, nextId: s.nextId + 1, pods: [...s.pods, { name, node, zone: s.nodes[node].zone, volume, data, status: "Running" }],
    log: [...s.log, kind === "statefulset" ? `Scaling back to 3 recreates ${name}, which finds its old claim data-kafka-2 and its data.` : `Scaling back to 3 creates ${name}, a stranger with ${data ? "the shared disk" : "an empty disk"}.`] };
}

// ---------- Autoscaling consumers: CPU vs lag ----------
export type Signal = "cpu" | "lag";
export interface ScaleCfg { signal: Signal; partitions: number; maxReplicas: number; ioBound: boolean; perPod: number }
export interface ScalePoint { t: number; rate: number; replicas: number; lag: number; cpu: number }
/** Records per second arriving over 90 minutes: a quiet start, a 30-minute surge to 4x, then back. */
export const traffic = (t: number) => (t < 20 ? 3000 : t < 50 ? 12000 : t < 60 ? 6000 : 3000);
export function autoscale(c: ScaleCfg, minutes = 90): ScalePoint[] {
  let replicas = 2, lag = 0, pending: { at: number; to: number } | null = null;
  const out: ScalePoint[] = [];
  for (let t = 0; t < minutes; t++) {
    const rate = traffic(t);
    const active = Math.min(replicas, c.partitions);
    const capacity = active * c.perPod;
    const processed = Math.min(capacity, rate + lag / 60);
    lag = Math.max(0, lag + (rate - processed) * 60);
    // CPU: an I/O-bound consumer waits on the database, so CPU stays low even when it can't keep up
    const busy = processed / Math.max(capacity, 1);
    const cpu = Math.round(100 * busy * (c.ioBound ? 0.35 : 0.9));
    let want = replicas;
    if (c.signal === "cpu") want = Math.ceil(replicas * cpu / 60);           // HPA: target 60% CPU
    else want = Math.ceil((rate + lag / 300) / c.perPod);                    // KEDA: lag / threshold, plus the arrival rate
    want = Math.max(1, Math.min(c.maxReplicas, want));
    if (pending && t >= pending.at) { replicas = pending.to; pending = null; }
    if (!pending && want !== replicas) pending = { at: t + (want > replicas ? 2 : 5), to: want };   // pods take ~2 min to be ready; scale-down waits 5
    out.push({ t, rate, replicas, lag: Math.round(lag), cpu });
  }
  return out;
}
