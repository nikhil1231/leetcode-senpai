import { describe, expect, it } from "vitest";
import {
  EVENTS, autoscale, backpressure, batching, checkpoint, compact, exactlyOnce, initialPods, materialise, plan, podAction, prune,
  rebalance, replicate, runs, safeEverywhere, skew, watermarks, type Rec,
} from "./models";

describe("replication", () => {
  it("acks=1 loses acknowledged messages when the leader dies; acks=all does not", () => {
    expect(replicate({ acks: "1", minIsr: 1, unclean: false, scenario: "leaderDies" })).toMatchObject({ acked: 50, lost: 50 });
    expect(replicate({ acks: "all", minIsr: 2, unclean: false, scenario: "leaderDies" })).toMatchObject({ acked: 50, lost: 0 });
  });
  it("min.insync.replicas=2 rejects writes instead of risking them", () => {
    expect(replicate({ acks: "all", minIsr: 2, unclean: false, scenario: "twoDown" })).toMatchObject({ rejected: 50, acked: 0 });
    expect(replicate({ acks: "all", minIsr: 1, unclean: false, scenario: "twoDown" })).toMatchObject({ acked: 50, copies: 1 });
  });
  it("unclean election trades data for availability", () => {
    expect(replicate({ acks: "all", minIsr: 1, unclean: true, scenario: "followersLag" })).toMatchObject({ lost: 50, offline: false });
    expect(replicate({ acks: "all", minIsr: 1, unclean: false, scenario: "followersLag" })).toMatchObject({ lost: 0, offline: true });
  });
  it("only acks=all with min.insync.replicas of 2 is safe everywhere", () => {
    expect(safeEverywhere({ acks: "all", minIsr: 2, unclean: false })).toBe(true);
    expect(safeEverywhere({ acks: "all", minIsr: 1, unclean: false })).toBe(false);
    expect(safeEverywhere({ acks: "1", minIsr: 2, unclean: false })).toBe(false);
  });
});

describe("producer batching", () => {
  const base = { rate: 120000, size: 500, batchKb: 64, codec: "none" as const, partitions: 12 };
  it("linger turns many tiny requests into fewer full ones", () => {
    const now = batching({ ...base, lingerMs: 0 }), later = batching({ ...base, lingerMs: 10 });
    expect(now.batchesPerSec).toBeGreaterThan(later.batchesPerSec * 5);
    expect(now.brokerLoad).toBeGreaterThan(1);
    expect(later.brokerLoad).toBeLessThan(1);
  });
  it("compression works better on bigger batches", () => {
    expect(batching({ ...base, lingerMs: 20, codec: "zstd" }).ratio).toBeLessThan(batching({ ...base, lingerMs: 0, codec: "zstd" }).ratio);
  });
  it("a full batch goes before linger.ms is up", () => {
    const r = batching({ ...base, rate: 1_000_000, batchKb: 16, lingerMs: 50 });
    expect(r.full).toBe(true);
    expect(r.waitMs).toBeLessThan(50);
  });
});

describe("rebalancing", () => {
  const base = { partitions: 12, consumers: 4, commitSec: 5, ratePerPartition: 200 };
  it("static membership avoids rebalances on a rolling restart", () => {
    expect(rebalance({ ...base, assignor: "eager", staticMembers: true, event: "restart" }).rebalances).toBe(0);
    expect(rebalance({ ...base, assignor: "eager", staticMembers: false, event: "restart" }).rebalances).toBe(8);
  });
  it("cooperative rebalancing pauses fewer partitions than eager", () => {
    const e = rebalance({ ...base, assignor: "eager", staticMembers: false, event: "join" });
    const c = rebalance({ ...base, assignor: "cooperative", staticMembers: false, event: "join" });
    expect(c.pausedPartitionSec).toBeLessThan(e.pausedPartitionSec);
  });
  it("a slow poll reprocesses uncommitted work", () => {
    expect(rebalance({ ...base, assignor: "eager", staticMembers: false, event: "slowpoll" }).duplicates).toBe(1500);
  });
});

describe("exactly-once", () => {
  const base = { idempotent: false, transactions: false, readCommitted: false, dbSink: false, upsert: false };
  it("idempotence removes retry duplicates but not crash duplicates", () => {
    expect(exactlyOnce({ ...base, idempotent: true, fault: "retry" }).readerDups).toBe(0);
    expect(exactlyOnce({ ...base, idempotent: true, fault: "crash" }).readerDups).toBe(100);
  });
  it("transactions need read_committed readers", () => {
    expect(exactlyOnce({ ...base, transactions: true, fault: "crash" }).readerDups).toBe(100);
    expect(exactlyOnce({ ...base, transactions: true, readCommitted: true, fault: "crash" })).toMatchObject({ readerDups: 0, logDups: 100 });
  });
  it("an external sink needs an idempotent write", () => {
    expect(exactlyOnce({ ...base, transactions: true, readCommitted: true, dbSink: true, fault: "crash" }).sinkDups).toBe(100);
    expect(exactlyOnce({ ...base, dbSink: true, upsert: true, fault: "crash" }).sinkDups).toBe(0);
  });
});

describe("compaction", () => {
  const log: Rec[] = ["a", "b", "a", "c", "b", "a", "d", "c"].map((key, offset) => ({ offset, key, value: `${key}${offset}` }));
  it("keeps the latest value per key and never touches the active segment", () => {
    const r = compact(log, 3, new Set());
    expect(materialise(r.log)).toEqual(materialise(log));
    expect(r.log.map((x) => x.offset)).toEqual([4, 5, 6, 7]);
  });
  it("keeps a tombstone for one pass, then drops it", () => {
    const withDelete: Rec[] = [...log, { offset: 8, key: "a", value: null }, { offset: 9, key: "e", value: "e9" }, { offset: 10, key: "e", value: "e10" }];
    const one = compact(withDelete, 3, new Set());
    expect(one.log.some((x) => x.offset === 8)).toBe(true);
    const two = compact(one.log, 3, one.nextSeen);
    expect(two.tombstonesDropped).toBe(1);
    expect(materialise(two.log).a).toBeUndefined();
  });
});

describe("backpressure", () => {
  it("names the slowest operator and backpressures everything upstream", () => {
    const r = backpressure({ rate: 60000, parallelism: 4, hotShare: 0, sinkBatch: false, windowCapacity: 200000 });
    expect(r.bottleneck).toMatch(/Sink/);
    expect(r.ops.map((o) => o.status)).toEqual(["backpressured", "backpressured", "backpressured", "busy"]);
    expect(r.lagGrowth).toBe(60000 - 24000);
  });
  it("a hot key caps a keyed operator however wide it is", () => {
    const a = backpressure({ rate: 60000, parallelism: 4, hotShare: 0.5, sinkBatch: true, windowCapacity: 40000 });
    const b = backpressure({ rate: 60000, parallelism: 16, hotShare: 0.5, sinkBatch: true, windowCapacity: 40000 });
    expect(b.throughput).toBeLessThan(a.throughput * 1.6);
  });
});

describe("watermarks", () => {
  it("a tight bound fires early and drops late events; a loose one waits", () => {
    const tight = watermarks({ bound: 0, lateness: 0, sideOutput: false });
    const loose = watermarks({ bound: 160, lateness: 0, sideOutput: false });
    expect(tight.dropped.length).toBeGreaterThan(0);
    expect(loose.dropped.length).toBe(0);
    expect(loose.delay).toBeGreaterThan(tight.delay);
  });
  it("allowed lateness turns drops into updates, and side outputs keep the rest", () => {
    const late = watermarks({ bound: 10, lateness: 120, sideOutput: false });
    expect(late.windows.some((w) => w.updates > 0)).toBe(true);
    const side = watermarks({ bound: 0, lateness: 0, sideOutput: true });
    expect(side.dropped.length).toBe(0);
    expect(side.side.length).toBeGreaterThan(0);
  });
  it("every event is counted, dropped or sided", () => {
    const r = watermarks({ bound: 5, lateness: 30, sideOutput: false });
    expect(r.windows.reduce((s, w) => s + w.final, 0) + r.dropped.length).toBe(EVENTS.length);
  });
});

describe("checkpoints", () => {
  it("incremental checkpoints upload a fraction of the state", () => {
    const full = checkpoint({ intervalSec: 60, stateGb: 200, incremental: false, unaligned: false, skewSec: 2, uploadMbps: 400 });
    const inc = checkpoint({ intervalSec: 60, stateGb: 200, incremental: true, unaligned: false, skewSec: 2, uploadMbps: 400 });
    expect(inc.uploadSec).toBeLessThan(full.uploadSec / 5);
  });
  it("unaligned checkpoints stop waiting for slow channels but store in-flight data", () => {
    const a = checkpoint({ intervalSec: 60, stateGb: 10, incremental: true, unaligned: false, skewSec: 120, uploadMbps: 400 });
    const u = checkpoint({ intervalSec: 60, stateGb: 10, incremental: true, unaligned: true, skewSec: 120, uploadMbps: 400 });
    expect(u.alignSec).toBeLessThan(a.alignSec);
    expect(u.inflightMb).toBeGreaterThan(0);
  });
  it("exactly-once sinks show results only after a checkpoint", () => {
    expect(checkpoint({ intervalSec: 300, stateGb: 1, incremental: true, unaligned: false, skewSec: 0, uploadMbps: 400 }).visibilitySec).toBeGreaterThanOrEqual(300);
  });
});

describe("spark plans", () => {
  const all = { join: true, broadcast: false, groupBy: true, orderBy: true, prune: true, udfFilter: false };
  it("each wide operation adds a stage", () => {
    expect(plan(all).stages.length).toBe(5);
    expect(plan({ ...all, broadcast: true }).stages.length).toBe(3);
  });
  it("a broadcast join avoids shuffling the big side", () => {
    expect(plan({ ...all, broadcast: true }).shuffleGb).toBeLessThan(plan(all).shuffleGb / 5);
  });
  it("a UDF filter stops pushdown and reads ten times as much", () => {
    expect(plan({ ...all, udfFilter: true }).scanGb).toBeCloseTo(plan(all).scanGb * 10);
  });
});

describe("skew", () => {
  const base = { hotShare: 0.3, salts: 16, partitions: 200, cores: 50, totalRows: 2e9 };
  it("one hot key makes one task the stage", () => {
    const r = skew({ ...base, fix: "none" });
    expect(r.ratio).toBeGreaterThan(50);
    expect(r.stageSec).toBe(r.maxSec);
  });
  it("salting and AQE split the hot partition", () => {
    const none = skew({ ...base, fix: "none" }).stageSec;
    expect(skew({ ...base, fix: "salt" }).stageSec).toBeLessThan(none / 5);
    expect(skew({ ...base, fix: "aqe" }).stageSec).toBeLessThan(none / 3);
  });
});

describe("pruning", () => {
  it("date partitions and clustering cut what one query reads", () => {
    const none = prune({ partitionBy: "none", clustered: false, fileMb: 256, compacted: true });
    const date = prune({ partitionBy: "date", clustered: false, fileMb: 256, compacted: true });
    const both = prune({ partitionBy: "date", clustered: true, fileMb: 256, compacted: true });
    expect(date.gbScanned).toBeLessThan(none.gbScanned / 100);
    expect(both.gbScanned).toBeLessThan(date.gbScanned);
  });
  it("partitioning by a high-cardinality column makes millions of small files", () => {
    const r = prune({ partitionBy: "date-customer", clustered: false, fileMb: 256, compacted: false });
    expect(r.smallFiles).toBe(true);
    expect(r.files).toBeGreaterThan(1e6);
  });
});

describe("idempotent runs", () => {
  it("overwrite by logical date is the only safe combination for every event", () => {
    for (const event of ["retry", "backfill", "late"] as const) expect(runs({ mode: "overwrite", date: "logical", event }).wrong).toBe(0);
    expect(runs({ mode: "append", date: "logical", event: "retry" }).wrong).toBe(1000);
    expect(runs({ mode: "overwrite", date: "now", event: "backfill" }).wrong).toBeGreaterThan(0);
  });
});

describe("statefulsets", () => {
  it("a StatefulSet pod keeps its name and data; a Deployment pod with emptyDir loses both", () => {
    const s = podAction(initialPods("statefulset", "pvc"), "statefulset", "pvc", "kill");
    expect(s.pods[1]).toMatchObject({ name: "kafka-1", data: true, status: "Running" });
    const d = podAction(initialPods("deployment", "emptydir"), "deployment", "emptydir", "kill");
    expect(d.pods[1].name).not.toBe(initialPods("deployment", "emptydir").pods[1].name);
    expect(d.pods[1].data).toBe(false);
  });
  it("a pod whose zonal volume's zone is down stays Pending", () => {
    const s = podAction(initialPods("statefulset", "pvc"), "statefulset", "pvc", "zone");
    expect(s.pods[1].status).toBe("Pending");
  });
});

describe("autoscaling on lag", () => {
  it("CPU scaling misses an I/O-bound backlog that lag scaling catches", () => {
    const cpu = autoscale({ signal: "cpu", partitions: 12, maxReplicas: 20, ioBound: true, perPod: 1500 });
    const lag = autoscale({ signal: "lag", partitions: 12, maxReplicas: 20, ioBound: true, perPod: 1500 });
    expect(Math.max(...lag.map((p) => p.lag))).toBeLessThan(Math.max(...cpu.map((p) => p.lag)) / 3);
  });
  it("replicas past the partition count add nothing", () => {
    const a = autoscale({ signal: "lag", partitions: 6, maxReplicas: 6, ioBound: true, perPod: 1500 });
    const b = autoscale({ signal: "lag", partitions: 6, maxReplicas: 20, ioBound: true, perPod: 1500 });
    expect(Math.max(...b.map((p) => p.lag))).toBe(Math.max(...a.map((p) => p.lag)));
  });
});
