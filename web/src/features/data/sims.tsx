"use client";
// The Data Engineering lesson widgets. Lessons embed them with a ```sim block; they join the lesson simulator registry
// (window.SDSims) like the Finance widgets, so lessons, the tutor and the simulator hub mount them the same way.
// They reuse the shared simulator classes (.sim-body, .sim-ctl, .sim-stats, .fs-table, .cs-chip, .fin-chart) and the
// Finance widgets' controls; the maths is in models.ts.
import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { LineChart, Select, Stats, Toggle, num, type Api, type Cfg, type Sim } from "@/features/finance/ui";
import {
  EVENTS, autoscale, backpressure, batching, checkpoint, compact, exactlyOnce, initialPods, materialise, plan, podAction, prune, rebalance,
  replicate, runs, safeEverywhere, segments, skew, watermarks,
  type Acks, type Assignor, type Codec, type DateSource, type Fault, type GroupEvent, type PartitionBy, type PodAction, type Rec, type RepScenario,
  type RunEvent, type Signal, type SkewFix, type Storage, type Workload, type WriteMode,
} from "./models";

function Range({ label, value, min, max, step = 1, show, onChange }: { label: string; value: number; min: number; max: number; step?: number; show?: string; onChange: (v: number) => void }) {
  return (
    <label className="sim-ctl"><span>{label} <b>{show ?? num(value)}</b></span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}
const Verdict = ({ tone, children }: { tone?: string; children: React.ReactNode }) => <p className={`fin-verdict ${tone ? "is-" + tone : ""}`} role="status">{children}</p>;
const Steps = ({ items }: { items: string[] }) => <ol className="de-steps">{items.map((s, i) => <li key={i}>{s}</li>)}</ol>;
const Bar = ({ share, tone }: { share: number; tone?: string }) => <span className={`de-bar ${tone ? "is-" + tone : ""}`}><i style={{ width: `${Math.max(0, Math.min(1, share)) * 100}%` }} /></span>;
const secs = (s: number) => (!Number.isFinite(s) ? "end of input" : s >= 120 ? `${num(s / 60, 1)} min` : `${num(s, s < 10 ? 1 : 0)} s`);

// ---------- Replication: acks, ISR and unclean election ----------
const Isr: Sim = ({ api }) => {
  const [acks, setAcks] = useState<Acks>("1");
  const [minIsr, setMinIsr] = useState(1);
  const [unclean, setUnclean] = useState(false);
  const [scenario, setScenario] = useState<RepScenario>("leaderDies");
  const r = replicate({ acks, minIsr, unclean, scenario });
  const safe = safeEverywhere({ acks, minIsr, unclean });
  useEffect(() => { api.metrics({ lost: r.lost, rejected: r.rejected, offline: r.offline ? 1 : 0, safe: safe ? 1 : 0, minIsr, acksAll: acks === "all" ? 1 : 0, leaderDies: scenario === "leaderDies" ? 1 : 0 }); }, [r.lost, r.rejected, r.offline, safe, minIsr, acks, scenario, api]);
  const t = (f: () => void) => () => { api.touched(); f(); };
  return (
    <div className="sim-body">
      <div className="sim-controls">
        <Select label="What goes wrong" value={scenario} options={[["leaderDies", "The leader dies just after a write"], ["followersLag", "Followers fall behind, then the leader dies"], ["twoDown", "Two of three brokers are down"]]} onChange={(v) => t(() => setScenario(v))()} />
        <Select label="Producer acks" value={acks} options={[["0", "acks=0"], ["1", "acks=1"], ["all", "acks=all"]]} onChange={(v) => t(() => setAcks(v))()} />
        <Select label="min.insync.replicas" value={minIsr} options={[[1, "1"], [2, "2"], [3, "3"]]} onChange={(v) => t(() => setMinIsr(v))()} />
        <Toggle label="unclean.leader.election.enable" value={unclean} onChange={(v) => t(() => setUnclean(v))()} />
      </div>
      <div className="sim-view">
        <Stats items={[
          { label: "acknowledged to the producer", value: String(r.acked) },
          { label: "acknowledged, then lost", value: String(r.lost), tone: r.lost ? "bad" : "ok" },
          { label: "rejected (NotEnoughReplicas)", value: String(r.rejected), tone: r.rejected ? "warn" : undefined },
          { label: "partition", value: r.offline ? "offline" : "available", tone: r.offline ? "warn" : "ok" },
        ]} />
        <Steps items={r.story} />
        <Verdict tone={safe ? "ok" : "warn"}>{safe ? "These settings never lose an acknowledged write in any of the three cases, and never acknowledge one that a single broker holds." : "In at least one of the three cases, these settings lose an acknowledged write or acknowledge one that only one broker holds. Try the others."}</Verdict>
      </div>
    </div>
  );
};

// ---------- Producer batching ----------
const Batching: Sim = ({ api }) => {
  const [rate, setRate] = useState(120000);
  const [linger, setLinger] = useState(0);
  const [batchKb, setBatchKb] = useState(16);
  const [codec, setCodec] = useState<Codec>("none");
  const r = batching({ rate, size: 500, lingerMs: linger, batchKb, codec, partitions: 12 });
  useEffect(() => { api.metrics({ load: Math.round(r.brokerLoad * 100), perBatch: Math.round(r.perBatch), mbps: Math.round(r.mbps), linger, rate, zstd: codec === "zstd" ? 1 : 0 }); }, [r.brokerLoad, r.perBatch, r.mbps, linger, rate, codec, api]);
  const t = <T,>(f: (v: T) => void) => (v: T) => { api.touched(); f(v); };
  return (
    <div className="sim-body">
      <div className="sim-controls">
        <Range label="Records per second" value={rate} min={10000} max={400000} step={10000} onChange={t(setRate)} />
        <Range label="linger.ms" value={linger} min={0} max={50} onChange={t(setLinger)} />
        <Select label="batch.size" value={batchKb} options={[[16, "16 KB (default)"], [64, "64 KB"], [256, "256 KB"], [1024, "1 MB"]]} onChange={t(setBatchKb)} />
        <Select label="compression.type" value={codec} options={[["none", "none"], ["lz4", "lz4"], ["zstd", "zstd"]]} onChange={t(setCodec)} />
        <p className="de-note">500-byte records, 12 partitions, a three-broker cluster.</p>
      </div>
      <div className="sim-view">
        <Stats items={[
          { label: "records per batch", value: num(r.perBatch, r.perBatch < 10 ? 1 : 0) },
          { label: "batches per second", value: num(r.batchesPerSec) },
          { label: "added latency", value: `${num(r.waitMs, 1)} ms` },
          { label: "network in", value: `${num(r.mbps, 1)} MB/s` },
          { label: "broker load", value: `${num(r.brokerLoad * 100)}%`, tone: r.brokerLoad > 1 ? "bad" : r.brokerLoad > 0.7 ? "warn" : "ok" },
        ]} />
        <p className="de-row"><span>Batch fill</span><Bar share={r.perBatch / Math.max(1, (batchKb * 1024) / 500)} /> {r.full ? "full before linger.ms ran out" : "sent when linger.ms ran out"}</p>
        <p className="de-row"><span>Compression</span><Bar share={r.ratio} tone="b" /> {codec === "none" ? "off" : `${num(r.ratio * 100)}% of the original size`}</p>
        <Verdict tone={r.brokerLoad > 1 ? "bad" : "ok"}>{r.brokerLoad > 1 ? "The brokers spend their time handling tiny requests. Give the producer a few milliseconds of linger so each request carries more." : "Each request carries enough records that the brokers keep up."}</Verdict>
      </div>
    </div>
  );
};

// ---------- Consumer group rebalancing ----------
const Rebalance: Sim = ({ api }) => {
  const [consumers, setConsumers] = useState(4);
  const [assignor, setAssignor] = useState<Assignor>("eager");
  const [staticMembers, setStatic] = useState(false);
  const [event, setEvent] = useState<GroupEvent>("restart");
  const [commitSec, setCommit] = useState(5);
  const r = rebalance({ partitions: 12, consumers, assignor, staticMembers, event, commitSec, ratePerPartition: 200 });
  useEffect(() => { api.metrics({ rebalances: r.rebalances, paused: r.pausedPartitionSec, duplicates: r.duplicates, idle: r.idle, restart: event === "restart" ? 1 : 0, slowpoll: event === "slowpoll" ? 1 : 0, join: event === "join" ? 1 : 0, cooperative: assignor === "cooperative" ? 1 : 0 }); }, [r, event, assignor, api]);
  const t = <T,>(f: (v: T) => void) => (v: T) => { api.touched(); f(v); };
  const own = Array.from({ length: 12 }, (_, i) => i % Math.max(1, consumers));
  return (
    <div className="sim-body">
      <div className="sim-controls">
        <Select label="What happens" value={event} options={[["restart", "A rolling restart of every consumer"], ["join", "One consumer is added"], ["slowpoll", "One consumer's batch takes too long"]]} onChange={t(setEvent)} />
        <Range label="Consumers" value={consumers} min={1} max={16} onChange={t(setConsumers)} />
        <Select label="partition.assignment.strategy" value={assignor} options={[["eager", "Eager (range, round-robin)"], ["cooperative", "Cooperative sticky"]]} onChange={t(setAssignor)} />
        <Toggle label="Static membership (group.instance.id)" value={staticMembers} onChange={t(setStatic)} />
        <Range label="Commit every" value={commitSec} min={1} max={30} show={`${commitSec} s`} onChange={t(setCommit)} />
      </div>
      <div className="sim-view">
        <div className="de-parts" aria-label="Partition owners">{own.map((o, i) => <span key={i} className={`de-part c${o % 8}`}>P{i}<small>{i < 12 && consumers > 0 ? `C${o}` : ""}</small></span>)}</div>
        {r.idle > 0 && <Verdict tone="warn">{r.idle} consumer{r.idle === 1 ? "" : "s"} have no partition. A group can't use more consumers than the topic has partitions.</Verdict>}
        <Stats items={[
          { label: "rebalances", value: String(r.rebalances), tone: r.rebalances ? "warn" : "ok" },
          { label: "partitions that changed owner", value: String(r.moved) },
          { label: "partition-seconds paused", value: num(r.pausedPartitionSec) },
          { label: "records processed twice", value: num(r.duplicates), tone: r.duplicates ? "bad" : "ok" },
        ]} />
        <Verdict>{r.story}</Verdict>
      </div>
    </div>
  );
};

// ---------- Exactly-once ----------
const Eos: Sim = ({ api }) => {
  const [fault, setFault] = useState<Fault>("crash");
  const [idempotent, setIdem] = useState(false);
  const [transactions, setTx] = useState(false);
  const [readCommitted, setRc] = useState(false);
  const [dbSink, setDb] = useState(false);
  const [upsert, setUpsert] = useState(false);
  const r = exactlyOnce({ fault, idempotent, transactions, readCommitted, dbSink, upsert });
  const dups = dbSink ? r.sinkDups : r.readerDups;
  useEffect(() => { api.metrics({ dups, logDups: r.logDups, crash: fault === "crash" ? 1 : 0, db: dbSink ? 1 : 0, tx: transactions ? 1 : 0 }); }, [dups, r.logDups, fault, dbSink, transactions, api]);
  const t = <T,>(f: (v: T) => void) => (v: T) => { api.touched(); f(v); };
  return (
    <div className="sim-body">
      <div className="sim-controls">
        <Select label="What goes wrong" value={fault} options={[["retry", "A produce is retried after a lost acknowledgement"], ["crash", "The job crashes after producing, before committing offsets"]]} onChange={t(setFault)} />
        <Select label="Where results go" value={dbSink ? "db" : "kafka"} options={[["kafka", "An output Kafka topic"], ["db", "A Postgres table"]]} onChange={(v) => t(setDb)(v === "db")} />
        {!dbSink && <Toggle label="enable.idempotence" value={idempotent || transactions} onChange={t(setIdem)} />}
        {!dbSink && <Toggle label="Transactions (transactional.id)" value={transactions} onChange={t(setTx)} />}
        {!dbSink && <Toggle label="Downstream isolation.level=read_committed" value={readCommitted} onChange={t(setRc)} />}
        {dbSink && <Toggle label="Upsert keyed on the event id" value={upsert} onChange={t(setUpsert)} />}
      </div>
      <div className="sim-view">
        <Stats items={dbSink ? [{ label: "duplicate rows in Postgres", value: String(r.sinkDups), tone: r.sinkDups ? "bad" : "ok" }] : [
          { label: "duplicate records in the log", value: String(r.logDups), tone: r.logDups ? "warn" : "ok" },
          { label: "duplicates a reader sees", value: String(r.readerDups), tone: r.readerDups ? "bad" : "ok" },
        ]} />
        <Steps items={r.steps} />
      </div>
    </div>
  );
};

// ---------- Log segments and compaction ----------
const KEYS = ["user-1", "user-2", "user-3", "user-4"];
const SEED: Rec[] = ["user-1", "user-2", "user-1", "user-3", "user-2", "user-1", "user-4", "user-3", "user-1"].map((key, offset) => ({ offset, key, value: `v${offset}` }));
const Compaction: Sim = ({ api }) => {
  const [log, setLog] = useState<Rec[]>(SEED);
  const [next, setNext] = useState(SEED.length);
  const [seen, setSeen] = useState<Set<number>>(new Set());
  const [runsDone, setRuns] = useState(0);
  const [dropped, setDropped] = useState(0);
  const [msg, setMsg] = useState("Nine records in three segments of three. The newest segment is active: the broker is still appending to it.");
  const segs = segments(log, 3);
  const view = materialise(log);
  useEffect(() => { api.metrics({ runs: runsDone, records: log.length, tombstonesDropped: dropped, tombstones: log.filter((r) => r.value === null).length }); }, [runsDone, log, dropped, api]);
  const write = (key: string, del: boolean) => { api.touched(); setLog([...log, { offset: next, key, value: del ? null : `v${next}` }]); setNext(next + 1); setMsg(del ? `A tombstone for ${key}: a record with a null value, which says the key is deleted.` : `Appended ${key} at offset ${next}.`); };
  const clean = () => {
    api.touched();
    const r = compact(log, 3, seen);
    setLog(r.log); setSeen(r.nextSeen); setRuns(runsDone + 1); setDropped(dropped + r.tombstonesDropped);
    setMsg(`The cleaner removed ${r.removed} record${r.removed === 1 ? "" : "s"}${r.tombstonesDropped ? `, including ${r.tombstonesDropped} tombstone${r.tombstonesDropped === 1 ? "" : "s"} past delete.retention.ms` : ""}. Offsets never change; they just have gaps now. The active segment is never cleaned.`);
  };
  return (
    <div className="sim-body">
      <div className="sim-controls">
        {KEYS.map((k) => <div key={k} className="de-pair"><button type="button" className="button sim-btn" onClick={() => write(k, false)}>Update {k}</button><button type="button" className="button sim-btn" onClick={() => write(k, true)}>Delete</button></div>)}
        <button type="button" className="button is-primary sim-btn" onClick={clean}>Run the log cleaner</button>
        <button type="button" className="button sim-btn" onClick={() => { api.touched(); setLog(SEED); setNext(SEED.length); setSeen(new Set()); setRuns(0); setDropped(0); }}>Start again</button>
      </div>
      <div className="sim-view">
        <div className="de-segs">{segs.map((s) => (
          <div key={s.base} className={`de-seg ${s.active ? "is-active" : ""}`}>
            <b>{String(s.base).padStart(8, "0")}.log{s.active ? " (active)" : ""}</b>
            {s.records.map((r) => <span key={r.offset} className={`de-rec ${r.value === null ? "is-tomb" : ""}`}><small>{r.offset}</small> {r.key} = {r.value ?? "null"}</span>)}
          </div>
        ))}</div>
        <Verdict>{msg}</Verdict>
        <p className="de-note">A new consumer reading from offset 0 rebuilds: {Object.entries(view).map(([k, v]) => `${k}=${v}`).join(", ") || "nothing"}.</p>
      </div>
    </div>
  );
};

// ---------- Flink backpressure ----------
const Backpressure: Sim = ({ api }) => {
  const [rate, setRate] = useState(60000);
  const [p, setP] = useState(4);
  const [hot, setHot] = useState(0);
  const [batch, setBatch] = useState(false);
  const r = backpressure({ rate, parallelism: p, hotShare: hot / 100, sinkBatch: batch, windowCapacity: 15000 });
  useEffect(() => { api.metrics({ lag: Math.round(r.lagGrowth), parallelism: p, hot, batch: batch ? 1 : 0, bottleneckSink: r.bottleneck.startsWith("Sink") ? 1 : 0 }); }, [r.lagGrowth, r.bottleneck, p, hot, batch, api]);
  const t = <T,>(f: (v: T) => void) => (v: T) => { api.touched(); f(v); };
  return (
    <div className="sim-body">
      <div className="sim-controls">
        <Range label="Events arriving per second" value={rate} min={10000} max={200000} step={5000} onChange={t(setRate)} />
        <Range label="Parallelism" value={p} min={1} max={32} onChange={t(setP)} />
        <Range label="Share of events on the hottest key" value={hot} min={0} max={60} show={`${hot}%`} onChange={t(setHot)} />
        <Toggle label="Batch the sink's writes" value={batch} onChange={t(setBatch)} />
      </div>
      <div className="sim-view">
        <table className="fs-table de-ops"><thead><tr><th>Operator</th><th>Can take</th><th>Busy</th><th>State</th></tr></thead>
          <tbody>{r.ops.map((o) => (
            <tr key={o.name}><td>{o.name}</td><td>{num(o.capacity)}/s</td><td><Bar share={o.load} tone={o.status === "busy" ? "bad" : undefined} /></td>
              <td><span className={`cs-chip ${o.status === "busy" ? "is-bad" : o.status === "backpressured" ? "is-warn" : "is-ok"}`}>{o.status === "busy" ? "100% busy" : o.status === "backpressured" ? "backpressured" : "ok"}</span></td></tr>
          ))}</tbody></table>
        <Stats items={[
          { label: "processed per second", value: num(r.throughput) },
          { label: "Kafka lag grows by, per second", value: num(r.lagGrowth), tone: r.lagGrowth ? "bad" : "ok" },
        ]} />
        <Verdict tone={r.lagGrowth ? "warn" : "ok"}>{r.lagGrowth ? `${r.bottleneck} is the bottleneck. Everything upstream of it shows as backpressured: its output buffers are full and it waits. Look for the first operator that is busy, not the ones that are waiting.` : "Every operator keeps up, so no buffers fill and the consumer lag stays flat."}</Verdict>
      </div>
    </div>
  );
};

// ---------- Watermarks and lateness ----------
const Watermarks: Sim = ({ api }) => {
  const [bound, setBound] = useState(0);
  const [lateness, setLateness] = useState(0);
  const [side, setSide] = useState(false);
  const r = useMemo(() => watermarks({ bound, lateness, sideOutput: side }), [bound, lateness, side]);
  useEffect(() => { api.metrics({ dropped: r.dropped.length, side: r.side.length, updates: r.windows.reduce((s, w) => s + w.updates, 0), delay: Math.round(r.delay), complete: r.complete, bound, lateness }); }, [r, bound, lateness, api]);
  const t = <T,>(f: (v: T) => void) => (v: T) => { api.touched(); f(v); };
  return (
    <div className="sim-body">
      <div className="sim-controls">
        <Range label="Out-of-orderness bound" value={bound} min={0} max={180} step={5} show={`${bound} s`} onChange={t(setBound)} />
        <Range label="Allowed lateness" value={lateness} min={0} max={180} step={5} show={`${lateness} s`} onChange={t(setLateness)} />
        <Toggle label="Send late events to a side output" value={side} onChange={t(setSide)} />
        <p className="de-note">{EVENTS.length} payment events, counted in one-minute tumbling windows by event time. Most arrive within 10 s; a few are minutes late.</p>
      </div>
      <div className="sim-view">
        <table className="fs-table"><thead><tr><th>Window</th><th>First result</th><th>Fired when</th><th>Final</th><th>Updates</th></tr></thead>
          <tbody>{r.windows.map((w) => (
            <tr key={w.start}><td>{secs(w.start)}–{secs(w.start + 60)}</td><td>{w.first}</td><td>{Number.isFinite(w.firedAt!) ? `${secs(w.firedAt! - (w.start + 60))} after it closed` : "end of input"}</td><td>{w.final}</td><td>{w.updates}</td></tr>
          ))}</tbody></table>
        <Stats items={[
          { label: "windows right first time", value: `${r.complete} of ${r.windows.length}`, tone: r.complete === r.windows.length ? "ok" : "warn" },
          { label: "average wait after a window closes", value: secs(r.delay) },
          { label: "late events dropped", value: String(r.dropped.length), tone: r.dropped.length ? "bad" : "ok" },
          { label: "late events in the side output", value: String(r.side.length) },
        ]} />
        <Verdict>{r.dropped.length ? `Events ${r.dropped.join(", ")} arrived after the watermark had passed their window's end plus the allowed lateness, so they were dropped silently.` : r.side.length ? "Nothing was lost: too-late events went to a side output, where a correction job can pick them up." : "Nothing was dropped. Check what that cost in waiting."}</Verdict>
      </div>
    </div>
  );
};

// ---------- Checkpoints ----------
const Checkpoints: Sim = ({ api }) => {
  const [interval, setInterval] = useState(60);
  const [state, setState] = useState(200);
  const [incremental, setInc] = useState(false);
  const [unaligned, setUnaligned] = useState(false);
  const [skewSec, setSkew] = useState(5);
  const r = checkpoint({ intervalSec: interval, stateGb: state, incremental, unaligned, skewSec, uploadMbps: 400 });
  useEffect(() => { api.metrics({ duration: Math.round(r.durationSec), failed: r.failed ? 1 : 0, visibility: Math.round(r.visibilitySec), incremental: incremental ? 1 : 0, unaligned: unaligned ? 1 : 0, skew: skewSec }); }, [r, incremental, unaligned, skewSec, api]);
  const t = <T,>(f: (v: T) => void) => (v: T) => { api.touched(); f(v); };
  return (
    <div className="sim-body">
      <div className="sim-controls">
        <Range label="Checkpoint interval" value={interval} min={10} max={600} step={10} show={secs(interval)} onChange={t(setInterval)} />
        <Range label="State size" value={state} min={1} max={1000} show={`${state} GB`} onChange={t(setState)} />
        <Toggle label="Incremental checkpoints (RocksDB)" value={incremental} onChange={t(setInc)} />
        <Range label="Barrier delay on the slowest input" value={skewSec} min={0} max={900} step={5} show={secs(skewSec)} onChange={t(setSkew)} />
        <Toggle label="Unaligned checkpoints" value={unaligned} onChange={t(setUnaligned)} />
        <p className="de-note">Uploads to S3 at 400 MB/s; checkpoints time out after 10 minutes.</p>
      </div>
      <div className="sim-view">
        <Stats items={[
          { label: "aligning barriers", value: secs(r.alignSec) },
          { label: "uploading state", value: secs(r.uploadSec) },
          { label: "checkpoint takes", value: secs(r.durationSec), tone: r.failed ? "bad" : r.durationSec > interval ? "warn" : "ok" },
          { label: "results visible to read_committed readers after", value: secs(r.visibilitySec) },
          { label: "work redone after a crash (average)", value: secs(r.replaySec) },
          { label: "restoring state on restart", value: secs(r.restoreSec) },
        ]} />
        {unaligned && <p className="de-note">Unaligned checkpoints also store about {num(r.inflightMb)} MB of in-flight records.</p>}
        <Verdict tone={r.failed ? "bad" : r.durationSec > interval ? "warn" : "ok"}>{r.failed ? "The checkpoint times out. Every failure leaves the job further from its last good checkpoint, and an exactly-once sink commits nothing in the meantime." : r.durationSec > interval ? "Checkpoints take longer than the interval, so they run back to back and the job spends its time checkpointing." : "Checkpoints finish well inside the interval."}</Verdict>
      </div>
    </div>
  );
};

// ---------- Spark stages ----------
const Stages: Sim = ({ api }) => {
  const [c, setC] = useState({ join: true, broadcast: false, groupBy: true, orderBy: true, prune: true, udfFilter: false });
  const r = plan(c);
  useEffect(() => { api.metrics({ stages: r.stages.length, shuffle: Math.round(r.shuffleGb), scan: Math.round(r.scanGb), broadcast: c.broadcast ? 1 : 0, udf: c.udfFilter ? 1 : 0 }); }, [r, c, api]);
  const set = (k: keyof typeof c) => (v: boolean) => { api.touched(); setC({ ...c, [k]: v }); };
  return (
    <div className="sim-body">
      <div className="sim-controls">
        <p className="de-note">events (600 GB of Parquet, 12 columns) → last week → join users (4 GB) → count by country → sort → write.</p>
        <Toggle label="Read only the columns used" value={c.prune} onChange={set("prune")} />
        <Toggle label="Filter with a Python UDF" value={c.udfFilter} onChange={set("udfFilter")} />
        <Toggle label="Join users" value={c.join} onChange={set("join")} />
        {c.join && <Toggle label="Broadcast the users table" value={c.broadcast} onChange={set("broadcast")} />}
        <Toggle label="groupBy country" value={c.groupBy} onChange={set("groupBy")} />
        <Toggle label="orderBy count" value={c.orderBy} onChange={set("orderBy")} />
      </div>
      <div className="sim-view">
        <div className="de-stages">{r.stages.map((s) => (
          <div key={s.id} className="de-stage">
            <b>Stage {s.id}</b><small>reads {num(s.readGb, s.readGb < 10 ? 1 : 0)} GB</small>
            <ul>{s.ops.map((o) => <li key={o}>{o}</li>)}</ul>
            {s.note && <span className="cs-chip is-warn">{s.note}: writes {num(s.shuffleWriteGb, s.shuffleWriteGb < 1 ? 3 : 0)} GB</span>}
          </div>
        ))}</div>
        <Stats items={[
          { label: "stages", value: String(r.stages.length) },
          { label: "read from storage", value: `${num(r.scanGb)} GB` },
          { label: "shuffled", value: `${num(r.shuffleGb, r.shuffleGb < 10 ? 1 : 0)} GB`, tone: r.shuffleGb > 20 ? "warn" : "ok" },
          { label: "rough run time", value: `${num(r.minutes, 1)} min` },
        ]} />
      </div>
    </div>
  );
};

// ---------- Skew ----------
const Skew: Sim = ({ api }) => {
  const [hot, setHot] = useState(30);
  const [fix, setFix] = useState<SkewFix>("none");
  const [salts, setSalts] = useState(16);
  const r = skew({ hotShare: hot / 100, fix, salts, partitions: 200, cores: 50, totalRows: 2e9 });
  const top = [...r.tasks].sort((a, b) => b - a).slice(0, 12);
  useEffect(() => { api.metrics({ stage: Math.round(r.stageSec), ratio: Math.round(r.ratio), hot, fixed: fix === "none" ? 0 : 1, salt: fix === "salt" ? 1 : 0, aqe: fix === "aqe" ? 1 : 0 }); }, [r, hot, fix, api]);
  const t = <T,>(f: (v: T) => void) => (v: T) => { api.touched(); f(v); };
  return (
    <div className="sim-body">
      <div className="sim-controls">
        <Range label="Share of rows on the hottest customer_id" value={hot} min={0} max={60} show={`${hot}%`} onChange={t(setHot)} />
        <Select label="Fix" value={fix} options={[["none", "None"], ["salt", "Salt the hot key"], ["aqe", "AQE skew join"], ["broadcast", "Broadcast the small side"]]} onChange={t(setFix)} />
        {fix === "salt" && <Range label="Salt buckets" value={salts} min={2} max={64} onChange={t(setSalts)} />}
        <p className="de-note">2 billion rows joined on customer_id, 200 shuffle partitions, 50 cores.</p>
      </div>
      <div className="sim-view">
        <div className="de-tasks" aria-label="Slowest tasks">{top.map((s, i) => <span key={i} className="de-task"><Bar share={s / top[0]} tone={i === 0 && r.ratio > 5 ? "bad" : undefined} /><small>{secs(s)}</small></span>)}</div>
        <Stats items={[
          { label: "median task", value: secs(r.medianSec) },
          { label: "slowest task", value: secs(r.maxSec), tone: r.ratio > 5 ? "bad" : "ok" },
          { label: "stage time", value: secs(r.stageSec) },
          { label: "slowest ÷ median", value: `${num(r.ratio, 1)}×`, tone: r.ratio > 5 ? "bad" : "ok" },
        ]} />
        <Verdict tone={r.ratio > 5 ? "warn" : "ok"}>{fix === "broadcast" ? "Broadcasting the small side means the big side isn't shuffled at all, so no task gets the hot key's rows in one place. It only works while the small side fits in every executor's memory." : r.ratio > 5 ? "One task holds the hot key's rows and the other 199 finish and wait. Adding executors won't help; the work has to be split." : "The work is spread evenly enough that the stage ends when the cores run out of tasks, not when one task finishes."}</Verdict>
      </div>
    </div>
  );
};

// ---------- File pruning ----------
const Pruning: Sim = ({ api }) => {
  const [partitionBy, setPart] = useState<PartitionBy>("none");
  const [clustered, setClustered] = useState(false);
  const [fileMb, setFileMb] = useState(256);
  const [compacted, setCompacted] = useState(true);
  const r = prune({ partitionBy, clustered, fileMb, compacted });
  useEffect(() => { api.metrics({ gb: Math.round(r.gbScanned * 10) / 10, files: r.files, small: r.smallFiles ? 1 : 0, date: partitionBy === "date" ? 1 : 0, clustered: clustered ? 1 : 0 }); }, [r, partitionBy, clustered, api]);
  const t = <T,>(f: (v: T) => void) => (v: T) => { api.touched(); f(v); };
  return (
    <div className="sim-body">
      <div className="sim-controls">
        <p className="de-note">3 TB of events over two years, 20,000 customers. The query: one customer's events on one day.</p>
        <Select label="Partition by" value={partitionBy} options={[["none", "Nothing"], ["date", "event_date"], ["date-customer", "event_date and customer_id"]]} onChange={t(setPart)} />
        <Toggle label="Sort (cluster) files by customer_id" value={clustered} onChange={t(setClustered)} />
        <Select label="Target file size" value={fileMb} options={[[32, "32 MB"], [128, "128 MB"], [256, "256 MB"], [1024, "1 GB"]]} onChange={t(setFileMb)} />
        <Toggle label="Small files compacted" value={compacted} onChange={t(setCompacted)} />
      </div>
      <div className="sim-view">
        <Stats items={[
          { label: "files in the table", value: num(r.files), tone: r.files > 1e6 ? "bad" : undefined },
          { label: "files the query opens", value: num(r.filesScanned) },
          { label: "data read", value: r.gbScanned >= 1 ? `${num(r.gbScanned, 1)} GB` : `${num(r.gbScanned * 1024, 1)} MB`, tone: r.gbScanned > 100 ? "bad" : r.gbScanned > 2 ? "warn" : "ok" },
          { label: "average file", value: `${num(r.avgFileMb, r.avgFileMb < 10 ? 1 : 0)} MB`, tone: r.smallFiles ? "warn" : undefined },
          { label: "planning (listing and reading metadata)", value: secs(r.planningSec), tone: r.planningSec > 30 ? "bad" : undefined },
        ]} />
        <Verdict tone={r.smallFiles ? "warn" : undefined}>{partitionBy === "date-customer" ? "Partitioning by customer as well makes millions of tiny files. Each is cheap to read, but listing and planning them all costs more than the reads they save." : partitionBy === "none" ? "With no partitions and no useful statistics, every query reads the whole table." : clustered ? "The date partition picks one day's files, and min and max statistics on customer_id skip nearly all of them, because sorted files each cover a narrow range of customers." : "The date partition narrows the read to one day. Within the day, every file contains some of every customer, so min/max statistics can't skip any."}</Verdict>
      </div>
    </div>
  );
};

// ---------- Idempotent runs ----------
const Backfill: Sim = ({ api }) => {
  const [mode, setMode] = useState<WriteMode>("append");
  const [date, setDate] = useState<DateSource>("now");
  const [event, setEvent] = useState<RunEvent>("retry");
  const r = runs({ mode, date, event });
  useEffect(() => { api.metrics({ wrong: r.wrong, overwrite: mode === "overwrite" ? 1 : 0, logical: date === "logical" ? 1 : 0 }); }, [r.wrong, mode, date, api]);
  const t = <T,>(f: (v: T) => void) => (v: T) => { api.touched(); f(v); };
  return (
    <div className="sim-body">
      <div className="sim-controls">
        <Select label="What happens" value={event} options={[["retry", "A failed run is retried"], ["backfill", "Days 3 to 6 are backfilled"], ["late", "Late data: day 4 is rerun"]]} onChange={t(setEvent)} />
        <Select label="How the job writes" value={mode} options={[["append", "INSERT INTO (append)"], ["overwrite", "Overwrite its partition"]]} onChange={t(setMode)} />
        <Select label="Which day it writes" value={date} options={[["now", "today = date.today()"], ["logical", "The run's logical date ({{ ds }})"]]} onChange={t(setDate)} />
      </div>
      <div className="sim-view">
        <p className="fin-brief">{r.story}</p>
        <table className="fs-table"><thead><tr><th>Partition</th><th>Rows</th><th>Should be</th><th></th></tr></thead>
          <tbody>{r.days.map((d) => (
            <tr key={d.day} className={d.rows !== d.expected ? "is-on" : ""}><td>day {d.day}</td><td>{num(d.rows)}</td><td>{num(d.expected)}</td>
              <td>{d.rows === d.expected ? <span className="cs-chip is-ok">right</span> : <span className="cs-chip is-bad">{d.rows > d.expected ? `+${num(d.rows - d.expected)}` : `−${num(d.expected - d.rows)}`}</span>}</td></tr>
          ))}</tbody></table>
        <Verdict tone={r.wrong ? "bad" : "ok"}>{r.wrong ? `${num(r.wrong)} rows are wrong. Running the same task twice must leave the table as if it ran once.` : "Every partition is right. This job can be retried, backfilled or rerun as often as you like."}</Verdict>
      </div>
    </div>
  );
};

// ---------- StatefulSet ----------
const StatefulSets: Sim = ({ api }) => {
  const [kind, setKind] = useState<Workload>("deployment");
  const [storage, setStorage] = useState<Storage>("emptydir");
  const [s, setS] = useState(() => initialPods("deployment", "emptydir"));
  const reset = (k: Workload, st: Storage) => { setKind(k); setStorage(st); setS(initialPods(k, st)); };
  const act = (a: PodAction) => { api.touched(); setS(podAction(s, kind, storage, a)); };
  const pending = s.pods.filter((p) => p.status === "Pending").length;
  const empty = s.pods.filter((p) => p.status === "Running" && !p.data).length;
  useEffect(() => { api.metrics({ sts: kind === "statefulset" ? 1 : 0, pvc: storage === "pvc" ? 1 : 0, pending, empty, steps: s.log.length - 1 }); }, [kind, storage, pending, empty, s.log.length, api]);
  return (
    <div className="sim-body">
      <div className="sim-controls">
        <Select label="Workload" value={kind} options={[["deployment", "Deployment"], ["statefulset", "StatefulSet"]]} onChange={(v) => { api.touched(); reset(v, storage); }} />
        <Select label="Storage" value={storage} options={[["emptydir", "emptyDir"], ["pvc", "PersistentVolumeClaim (zonal disk)"]]} onChange={(v) => { api.touched(); reset(kind, v); }} />
        <button type="button" className="button sim-btn" onClick={() => act("kill")}>Delete the second pod</button>
        <button type="button" className="button sim-btn" onClick={() => act("zone")}>Lose node-b (zone-b)</button>
        <button type="button" className="button sim-btn" onClick={() => act("scaleDown")}>Scale to 2</button>
        <button type="button" className="button sim-btn" onClick={() => act("scaleUp")}>Scale to 3</button>
        <button type="button" className="button sim-btn" onClick={() => { api.touched(); reset(kind, storage); }}>Start again</button>
      </div>
      <div className="sim-view">
        <table className="fs-table"><thead><tr><th>Pod</th><th>Node</th><th>Volume</th><th>Data</th><th>Status</th></tr></thead>
          <tbody>{s.pods.map((p, i) => (
            <tr key={i}><td><code>{p.name}</code></td><td>{p.node} ({p.zone})</td><td>{p.volume ?? "emptyDir"}</td><td>{p.data ? "its partitions" : "empty"}</td>
              <td><span className={`cs-chip ${p.status === "Running" ? (p.data ? "is-ok" : "is-warn") : "is-bad"}`}>{p.status}</span></td></tr>
          ))}</tbody></table>
        <Steps items={s.log.slice(-4)} />
      </div>
    </div>
  );
};

// ---------- Autoscaling consumers ----------
const LagScale: Sim = ({ api }) => {
  const [signal, setSignal] = useState<Signal>("cpu");
  const [ioBound, setIo] = useState(true);
  const [partitions, setPartitions] = useState(12);
  const [maxReplicas, setMax] = useState(20);
  const pts = autoscale({ signal, partitions, maxReplicas, ioBound, perPod: 1500 });
  const maxLag = Math.max(...pts.map((p) => p.lag));
  const peak = Math.max(...pts.map((p) => p.replicas));
  useEffect(() => { api.metrics({ maxLag, peak, idle: Math.max(0, peak - partitions), lag: signal === "lag" ? 1 : 0, io: ioBound ? 1 : 0 }); }, [maxLag, peak, partitions, signal, ioBound, api]);
  const t = <T,>(f: (v: T) => void) => (v: T) => { api.touched(); f(v); };
  return (
    <div className="sim-body">
      <div className="sim-controls">
        <Select label="Scale on" value={signal} options={[["cpu", "CPU (HPA, target 60%)"], ["lag", "Consumer lag (KEDA Kafka scaler)"]]} onChange={t(setSignal)} />
        <Toggle label="Consumers wait on a database (I/O-bound)" value={ioBound} onChange={t(setIo)} />
        <Range label="Topic partitions" value={partitions} min={2} max={24} onChange={t(setPartitions)} />
        <Range label="maxReplicaCount" value={maxReplicas} min={2} max={30} onChange={t(setMax)} />
        <p className="de-note">Each consumer handles 1,500 records/s. Traffic quadruples from minute 20 to 50.</p>
      </div>
      <div className="sim-view">
        <LineChart series={[{ label: "lag (thousand records)", points: pts.map((p) => [p.t, p.lag / 1000]) }]} x={[0, 90]} y={[0, Math.max(10, maxLag / 1000)]} xLabel="minutes" yLabel="lag" fmtY={(v) => num(v)} />
        <LineChart series={[{ label: "replicas", points: pts.map((p) => [p.t, p.replicas]), tone: "b" }, { label: "CPU % ÷ 10", points: pts.map((p) => [p.t, p.cpu / 10]), tone: "c" }]} x={[0, 90]} y={[0, Math.max(12, peak + 2)]} refY={partitions} xLabel="minutes" yLabel="replicas" />
        <Stats items={[
          { label: "worst lag", value: num(maxLag), tone: maxLag > 1e6 ? "bad" : maxLag > 1e5 ? "warn" : "ok" },
          { label: "most replicas", value: String(peak) },
          { label: "replicas with no partition at peak", value: String(Math.max(0, peak - partitions)), tone: peak > partitions ? "warn" : undefined },
        ]} />
        <Verdict>{signal === "cpu" && ioBound ? "The consumers spend their time waiting on the database, so CPU never crosses the target and the HPA doesn't add pods while lag climbs. Scale on the thing you care about: lag." : peak > partitions ? `Pods past ${partitions} (the dashed line) sit idle: a consumer group can't use more consumers than partitions.` : "Replicas follow the backlog, and lag drains soon after the surge."}</Verdict>
      </div>
    </div>
  );
};

const SIMS: Record<string, Sim> = {
  isr: Isr, batching: Batching, rebalance: Rebalance, eos: Eos, compaction: Compaction, backpressure: Backpressure, watermarks: Watermarks,
  checkpoints: Checkpoints, stages: Stages, skew: Skew, pruning: Pruning, backfill: Backfill, statefulset: StatefulSets, lagscale: LagScale,
};
// The registrations below are also how scripts/build_course_sims.py and the tests find these widgets.
const names: [string, Sim][] = [];
const reg = (name: string, sim: Sim) => names.push([name, sim]);
reg("isr", SIMS.isr);
reg("producerbatch", SIMS.batching);
reg("rebalance", SIMS.rebalance);
reg("eos", SIMS.eos);
reg("compaction", SIMS.compaction);
reg("backpressure", SIMS.backpressure);
reg("watermarks", SIMS.watermarks);
reg("checkpoints", SIMS.checkpoints);
reg("stages", SIMS.stages);
reg("skew", SIMS.skew);
reg("pruning", SIMS.pruning);
reg("backfill", SIMS.backfill);
reg("statefulset", SIMS.statefulset);
reg("lagscale", SIMS.lagscale);

/** Adds the Data Engineering widgets to the lesson simulator registry. Called once the legacy modules have loaded. */
export function registerDataSims() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const register = (window as any).SDSims?.register;
  if (!register) return;
  for (const [name, Comp] of names)
    register(name, (el: HTMLElement, cfg: Cfg, api: Api) => {
      const root = createRoot(el);
      root.render(<Comp api={api} cfg={cfg || {}} />);
      return { destroy() { root.unmount(); } };
    });
}
