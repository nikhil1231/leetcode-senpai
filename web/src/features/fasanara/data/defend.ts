// What the interview will push on: the five design questions, the limits and cuts, the AI pitfalls, and the
// numbers worth having to hand. Source: NOTES.md, AI-PITFALLS.md and DECISIONS.md in the take-home.
import type { Decision } from "./types";

export interface DesignQ { n: number; title: string; asked: string; short: string; points: { heading: string; text: string }[]; followups: { q: string; a: string }[] }

export const DESIGN_QS: DesignQ[] = [
  {
    n: 1, title: "Down for twelve hours", asked: "The system is down for 12 hours. What happens when it comes back?",
    short: "It depends on what was down. Core alone: nothing lost, Kafka holds 30 days. The connector too: it backfills from its watermark, but the API holds only 4 to 19 hours of this wallet, so the oldest part can be gone for good, and the chain shows where.",
    points: [
      { heading: "Only core down", text: "Kafka keeps 30 days. Core resumes from its committed offsets and works through the backlog. Nothing lost." },
      { heading: "Connector down", text: "It backfills from the watermark. The fill window is a count of fills, which was 4 to 19 hours of this wallet on the days observed, so the start of the outage may be beyond reach." },
      { heading: "What the chain shows", text: "A market that traded before and after the lost fills gets one gap of their net size; positions after it are INCOMPLETE. Lost fills that net to zero leave the position right but lose their fees and PnL. A market opened and closed inside the outage doesn't appear at all." },
      { heading: "What's gone regardless", text: "The reported series for the outage: the venue keeps no past account state. The residual's first interval spans the outage." },
      { heading: "What can be recovered", text: "Funding and the ledger over REST. The hourly szi in userFunding is the nearest substitute for lost positions." },
      { heading: "Storage lost", text: "If Postgres was wiped, replay Kafka. If Kafka was too, only the API's window comes back." },
    ],
    followups: [
      { q: "How would you get fills older than the window?", a: "Not through the public API. Hyperliquid's node data on S3 is requester-pays and needs AWS credentials. Practically, the answer is not to be down for longer than the window, and to alert well before." },
      { q: "How do you know which markets were affected?", a: "GET /gaps lists every break with the net size missing and the interval it's in, and /positions marks sizes after it INCOMPLETE with coverage.gapsBefore." },
      { q: "What would you add for this case?", a: "Openings from the hourly szi in userFunding (cut item 1), which would re-anchor markets with no fills after the outage, and an alert on the watermark falling behind." },
    ],
  },
  {
    n: 2, title: "Live-live in two datacentres", asked: "Run it live-live across two datacentres, losing nothing if either goes down.",
    short: "One connector per site is already safe. The real issue is that across two sites you can't have both 'losing a site loses nothing' and 'either site keeps writing alone': a partition looks like a site failure. Zero loss means synchronous replication and a third-site tiebreaker, and accepting that writes stop when quorum is lost.",
    points: [
      { heading: "Connectors", text: "One per site, both publishing; duplicates already share a partition and are stored once." },
      { heading: "Kafka", text: "Zero loss: one cluster stretched over both sites, acks=all, rack-aware placement. min.insync.replicas counts replicas, not sites, so with two replicas per site (RF 4) it must be 3. Losing a site stops producers until an operator lowers it and accepts loss." },
      { heading: "Quorum", text: "A KRaft voter in a third site keeps the metadata quorum and decides which side carries on in a partition. It holds no data and adds no durability." },
      { heading: "The alternative", text: "MirrorMaker 2 between two clusters keeps both writable but is asynchronous: a site failure loses its last seconds, and failover needs offset translation." },
      { heading: "Postgres", text: "A synchronous standby in the other site gives zero loss, but every commit waits for it, and it blocks while unreachable unless the cluster manager drops to async, which reopens the window. Commit consumer offsets in the same transaction as the rows so a promoted standby resumes exactly." },
      { heading: "Targets", text: "RPO 0 for acknowledged data. RTO: leader election (seconds), standby promotion (tens of seconds) and a rebalance. The side without quorum stops." },
      { heading: "Fencing", text: "Two core instances can briefly own one partition in a failover. Each market is rebuilt under an advisory lock in one transaction from stored fills, so a stale owner recomputes from current data, and Kafka rejects its offset commits." },
      { heading: "What isn't covered", text: "The guarantee is for acknowledged events. Unpublished fills come back with the next backfill within the window; snapshots from that time are lost because the venue keeps none." },
    ],
    followups: [
      { q: "Why RF 4 and min ISR 3, not RF 3?", a: "With RF 3 over two sites one site holds two replicas. Losing that site leaves one replica: with min ISR 2 writes stop, with min ISR 1 an acknowledged write may exist only in the lost site. RF 4 with two per site and min ISR 3 guarantees every acknowledged write is in both sites." },
      { q: "What about Postgres advisory locks across sites?", a: "There's one primary at a time, so locks are taken on it. After promotion, the new primary has no locks held, and any stale instance's connection to the old primary is gone." },
      { q: "What's the latency cost?", a: "Every acks=all produce and every synchronous commit pays a round trip between sites. Fine at this volume (a few fills a second); it matters for a market maker's order flow, not for a position tracker." },
    ],
  },
  {
    n: 3, title: "100 wallets across 20 venues", asked: "Scale to 100 wallets across 20 venues. What survives and what doesn't?",
    short: "The contract survives: events, keys, topics, idempotent writes, the schema keyed by venue and account, the connector interfaces, per-account watermarks and the per-market lock. What doesn't: one wallet per connector process, the startup scan, and above all gap detection and openings, which rely on Hyperliquid's startPosition.",
    points: [
      { heading: "Survives", text: "Venue-neutral events and keys; keyed idempotent writes; the schema; VenueStream and Backfiller; per-account watermarks; the per-market lock; reconciliation per margin account." },
      { heading: "Connector processes", text: "Hyperliquid allows 10 WebSocket users and 1,200 weight a minute per IP, so 100 wallets need a pool of IPs and a scheduler that assigns wallets to connector instances." },
      { heading: "Positions on other venues", text: "Most venues have no startPosition. There the method is a snapshot at a known sequence number plus fills after it, with completeness from feed sequence numbers. Core already treats positionBefore as optional, so those markets stay UNKNOWN until snapshot anchors exist." },
      { heading: "Checkpoints", text: "Scanning a partition backwards for the latest watermark gets slow with many accounts on it. It belongs in a compacted topic: one record per account." },
      { heading: "Partitions", text: "Six partitions, and one stuck record holding its whole topic, become real problems. More partitions (decided up front, since changing the count remaps keys) and per-partition pause and quarantine." },
      { heading: "Recompute cost", text: "Each batch recomputes its markets from the earliest fill. With busy accounts that wants incremental checkpoints of position state." },
    ],
    followups: [
      { q: "How many partitions would you pick?", a: "Enough for the largest number of core consumers I'd want, with headroom, because changing it later remaps keys: say 48 or 64. Partitions are cheap; repartitioning isn't." },
      { q: "Does the schema need to change?", a: "No: every key starts with (venue, account). Possibly partitioning the big raw tables (account_state, reported_position) by time once they grow." },
      { q: "One topic per venue?", a: "No. The events are venue-neutral by design and venue is in the key. One set of topics means core doesn't change when a venue is added." },
    ],
  },
  {
    n: 4, title: "Proving positions are correct", asked: "How would you prove the positions are correct?",
    short: "You can't prove it, only gather evidence, per position and continuously. Four kinds, of different strength: the watermark, the chain, snapshot agreement and the residual. What's missing is an independent second path, alerting, and provenance for openings.",
    points: [
      { heading: "Protocol completeness", text: "A recent watermark: the connector's sources were connected and overlapping. A fill the venue never sent wouldn't break it." },
      { heading: "Chain consistency", text: "No gap since the opening, else INCOMPLETE. Misses losses that net to zero." },
      { heading: "Snapshot agreement", text: "The latest snapshot matches before the watermark. Both numbers come from the venue, and it checks size, not fees or PnL." },
      { heading: "Residual", text: "Near zero and explained. This one does cover fees and PnL." },
      { heading: "Where it's visible", text: "GET /checks and the charts show the first three per market." },
      { heading: "What's missing", text: "Independent verification (re-read REST on a schedule and compare with what's stored), alerts on breaks and stale data, and provenance: position_opening stores time and size, not the fill or source that set it." },
    ],
    followups: [
      { q: "Isn't comparing with the exchange snapshot circular?", a: "Partly: both come from the venue. But they come from different feeds by different paths (fills from userFills and REST, sizes from the clearinghouse state), so agreement does show the fill pipeline lost nothing that changed size." },
      { q: "What about the tests?", a: "Tests give confidence in the logic: shuffled batchings must give the same series, two workers racing must agree, and the gap detector was measured by deleting each of 18,518 fills in turn. That's evidence about the code, not about a given day's data." },
    ],
  },
  {
    n: 5, title: "A late fill", asked: "A fill arrives late. What happens, and can you answer 'what did we believe at T'?",
    short: "It's stored with its original exchange time, its market is recomputed from that millisecond (rebuilt if before the opening), gaps are rechecked and drift is derived at read time, so history corrects itself. 'What did we believe at T' isn't stored, but it's derivable: fills are insert-only with ingested_at, so it's a replay of fills with ingested_at ≤ D.",
    points: [
      { heading: "What happens", text: "Stored with its exchange time and a new ingested_at. Market recomputed from that millisecond; rebuilt and opened again if before the opening. Gaps rechecked, so one it explains disappears." },
      { heading: "History changes", text: "Drift is computed at read time, so a past break becomes a match, and API answers for times after the fill change." },
      { heading: "Limitation", text: "A correction that reuses the fill id is dropped as a duplicate." },
      { heading: "As believed at D", text: "position_point, position_opening and gap are rewritten in place. But inputs are insert-only, every fill has ingested_at, and derived state is a pure function of fills, so 'position at T as believed at D' is a replay of fills with ingested_at ≤ D from the opening those fills give." },
      { heading: "What else that needs", text: "Drift as of D needs snapshots filtered by when they were stored (only observed_at exists) and the watermark as of D, which is one overwritten row. Corrections would need superseding rows. Closing derived rows with recorded_from / recorded_to instead of deleting them turns the replay into a lookup." },
    ],
    followups: [
      { q: "Why didn't you build it?", a: "The brief doesn't require it, and it was cut item 5. The design keeps the door open: raw tables are insert-only with ingested_at." },
      { q: "How would you model a correction?", a: "A new row with its own ingestion time that supersedes the old one by fill id, and readers take the latest version as of D. The primary key would become (venue, account, fill_id, version) or similar." },
    ],
  },
];

export const LIMITS: { title: string; text: string }[] = [
  { title: "The fill window isn't a constant", text: "The docs say 10,000 fills. Paging returned 16,555 (8.5 h) on 8 December, about 16,500 (3.9 h) on 11 December, and core stored 13,624 perp fills over 19 hours on 12 December." },
  { title: "Most open positions can't be reconstructed", text: "A position opened before the window and not traded since has no fills: 39 of 55 markets were UNKNOWN on 12 December." },
  { title: "Thin venue data", text: "tid isn't ordered within a millisecond. The WebSocket snapshot holds 30 fills, too few to recover from. No endpoint returns past account state." },
  { title: "Funding has no completeness check", text: "REST funding hashes are all zero, so funding is keyed on (time, coin). A missed payment shows only in the residual." },
  { title: "Only fills move the watermark", text: "A snapshot after the last fill stays PENDING until the next fill." },
  { title: "Millisecond limits", text: "Over 2,000 fills in one millisecond would stall paging and lose the rest. Movement inside a millisecond is lost, understating peak exposure. A correction reusing a fill id is dropped." },
  { title: "One bad record stops its topic", text: "One consumer polls all partitions and a failed batch rewinds them all." },
  { title: "Two stores for offsets and rows", text: "Postgres wiped: replay Kafka. Kafka wiped: the watermark goes too, and only the API's window can be backfilled." },
  { title: "Recompute cost", text: "Every batch recomputes its markets from its earliest fill: seconds at 17,000 fills." },
  { title: "Perps recognised by name", text: "A perp listed under a new naming form would be dropped with a warning until the pattern is updated. The robust check is membership in allPerpMetas, refreshed when an unknown coin appears." },
  { title: "Unmapped ledger types", text: "Anything but deposit, withdraw, send, accountClassTransfer and vaultDeposit is logged and skipped, and would land in the residual. subAccountTransfer was seen on other wallets." },
];

export const CUTS: { n: number; title: string; what: string; why: string }[] = [
  { n: 1, title: "Openings from funding szi", what: "Anchor markets with no fills in the window from the hourly szi in userFunding (checked live: every open position has an entry and it matches). Most UNKNOWN positions would become known.", why: "A second source of openings needs its own rule for lining an hourly szi up with fills around it, and a field saying where an opening came from." },
  { n: 2, title: "Labelled re-anchor after a gap", what: "End INCOMPLETE at the next trustworthy snapshot, labelled as a re-anchor.", why: "Needs a rule for which snapshot to trust. Without one, a re-anchor hides the gap that drift exists to show." },
  { n: 3, title: "Quarantine a poison record", what: "Pause only its partition, then move it aside and stop that account's watermark.", why: "A lot of machinery for a failure not seen live. The topic waits and /health names the record." },
  { n: 4, title: "Background REST reconcile of funding and ledger", what: "Periodically re-read funding and the ledger to find payments the stream missed.", why: "The residual already shows a missed payment, as unexplained." },
  { n: 5, title: "Bitemporal 'as of' query", what: "Question 5's 'what did we believe at T' as a feature.", why: "The brief doesn't require building it; the design is described." },
];

export const PITFALLS: { severity: "data" | "health" | "claims" | "design" | "quality"; title: string; text: string; lesson: string }[] = [
  { severity: "data", title: "Kafka was not persistent", text: "The volume was mounted at /var/lib/kafka/data but KAFKA_LOG_DIRS wasn't set, so the broker wrote to /tmp/kraft-combined-logs in the container. Every drill used stop/start, which keeps the container's files, and Claude's review said every Kafka drill passed. Found in the independent review by recreating the container.", lesson: "Test durability by recreating the container and checking the volume fills up." },
  { severity: "data", title: "Fill ingest was not crash-safe", text: "Recompute started at the earliest new fill, and each store committed its own transaction. A crash between storing and recomputing left positions stale for ever: on redelivery nothing was new. The tests encoded it. Claude then cited a grep piped through head as proof that nothing in core used a transaction, which was false.", lesson: "Don't truncate a search you'll cite as 'none found'." },
  { severity: "data", title: "Openings inferred backwards", text: "A later millisecond's start less the sizes before it. If the skipped millisecond hid a missing fill the whole prefix was wrong and labelled RECONSTRUCTED. Four tests asserted it.", lesson: "A test written by the code's author encodes the author's assumption." },
  { severity: "data", title: "Openings depended on batch boundaries", text: "When the first millisecond didn't chain, the opening fell back to 0 and was stored as a point, and the next batch trusted it: the same fills in two batches gave 0, 1 instead of 100, 101.", lesson: "For anything fed by Kafka batches, test that different batch boundaries give the same result." },
  { severity: "data", title: "The gap detector was measured as a function, not as wired", text: "18,471 of 18,518 came from one pass over the whole window. Core ran it per batch from the previous point, which had no anchor when that millisecond didn't chain, so most losses inside shared milliseconds went unreported.", lesson: "Measure the code as it is wired." },
  { severity: "data", title: "A fill missing inside a millisecond was called a corner case", text: "Written up as an accepted blind spot. Measured: 22% of single-fill losses, because 64% of fills share a millisecond.", lesson: "Measure before calling something rare." },
  { severity: "data", title: "Backfill from now − 24 h", text: "Chosen while scaffolding and locked in by a test. The window is a count, so a quiet wallet would silently stop short. I caught it.", lesson: "Question scaffold defaults." },
  { severity: "data", title: "Gap tests compared with our own running total", text: "After one missed fill every later boundary would have reported a gap. Rewritten against the exchange's chain.", lesson: "Compare against the independent source." },
  { severity: "data", title: "Unknown positions shown as 0", text: "The first table compared the reconstruction now with a 5 s old snapshot, and counted unknown markets as matching. Replaced by /checks with UNKNOWN as a status.", lesson: "Check both halves agree when one model builds both." },
  { severity: "health", title: "/health green with Kafka down", text: "An empty poll counted as consuming, and the client doesn't throw when it can't connect. The first fix probed within the 0.2 s poll timeout and failed against a healthy broker (~300 ms).", lesson: "Check that a health signal turns red, and time a probe before choosing its timeout." },
  { severity: "health", title: "Connector unhealthy during backfill", text: "A 52 s rate-limit sleep exceeded the 30 s liveness timeout; the first live cold start failed two health checks. Fixed with HeartbeatSleeper.", lesson: "Long waits must report liveness." },
  { severity: "health", title: "The Docker build was broken", text: "Spotless was removed from Gradle but the Dockerfile still skipped its task, so every image build failed while ./gradlew test was green.", lesson: "Build the images: it's what a reviewer runs first." },
  { severity: "claims", title: "'Only 10,000 fills, about 10 hours'", text: "The docs' figure, plus an inference from one call. Paging the window gave 16,555 over 8.5 hours.", lesson: "Measure the venue, don't quote it." },
  { severity: "claims", title: "Sorting by (time, tid)", text: "Gave 760 false breaks. tid isn't ordered within a millisecond.", lesson: "Test the assumption on the data." },
  { severity: "claims", title: "'The chain held for all 1,985 links'", text: "That sample had no WLD, whose float noise gave 48 false gaps over the full window. Now rounded to 5 dp.", lesson: "Small samples hide cases." },
  { severity: "claims", title: "'The coin grammar holds without exception'", text: "Missed outcome coins (#…), listed in the docs and live in userFills.", lesson: "Read the docs fully." },
  { severity: "claims", title: "'Classify spot from dir'", text: "A spot fill had dir 'Spot Dust Conversion', which would have been booked as a perp.", lesson: "Open sets make bad classifiers." },
  { severity: "claims", title: "Three guesses at the residual", text: "Rounding, marks at another time, missing HIP-3 fees, all wrong. Quiet intervals were exactly 0 and fees reconciled exactly; splitting by fill found closedPnl from the displayed entry price.", lesson: "Decompose the error before explaining it." },
  { severity: "design", title: "Watermark as 'fills complete through'", text: "It only means no known break in coverage. A fill the WebSocket omits without disconnecting wouldn't stop it.", lesson: "Name what a guarantee actually covers." },
  { severity: "design", title: "'Two connectors need the minimum'", text: "The notes said minimum while the code kept the maximum, which is right.", lesson: "Notes and code drift; check them against each other." },
  { severity: "design", title: "A watermark fix that would stall", text: "min(requestedAt, latest exchange time) never closes on a quiet wallet. A fixed margin is used instead.", lesson: "Think through the quiet case." },
  { severity: "design", title: "'Each wallet gets its own partition'", text: "Wallets share partitions; only one wallet's fills share one partition.", lesson: "Hashing onto a fixed count isn't ownership." },
  { severity: "design", title: "Partitions and keys presented as settled", text: "Six partitions without discussion, and the instrument key justified by an order nothing used.", lesson: "Find the real ordering requirement." },
  { severity: "design", title: "First answer to question 5", text: "Said 'what did we believe' needs append-only inputs and new columns. Inputs were already insert-only; a replay by ingested_at answers it, plus the watermark as of D.", lesson: "Check what the system already has." },
  { severity: "design", title: "Real-time charts 'by appending points'", text: "Drift status changes when the watermark moves and the residual is cumulative, so appended points go stale. Built as a reload.", lesson: "Derived values aren't append-only." },
  { severity: "quality", title: "Unchecked numbers in the notes", text: "'Every market matched' from three markets; 'two 52 s waits' where the log showed one; residual totals from different runs unlabelled.", lesson: "Every number needs a source a reader can check." },
  { severity: "quality", title: "Tunables hard-coded in leaf classes", text: "Only wallet and backfill start were config; a venue fact sat in the venue-neutral module. Now all in tracker.env.", lesson: "" },
  { severity: "quality", title: "Oversized tooling", text: "A monitoring console grew to 53 files and 1,710 lines, as big as core. Slimmed, then removed for charts in core.", lesson: "Report size along with 'done'." },
  { severity: "quality", title: "Tests asserting one run's accident", text: "An order from Map.copyOf; an exact call count that allMatch short-circuits; a racy pipeline test waiting for a proxy.", lesson: "Wait for the end state; assert what's guaranteed." },
];

export const NUMBERS: { group: string; rows: { n: string; what: string }[] }[] = [
  { group: "The venue", rows: [
    { n: "16,555", what: "fills in the window on 8 December, 8.5 hours of this wallet" },
    { n: "~16,500", what: "on 11 December, only 3.9 hours" },
    { n: "13,624", what: "perp fills core stored on 12 December, covering 19 hours" },
    { n: "2,000", what: "fills per userFillsByTime page (docs say 500 for time-range calls; true for funding)" },
    { n: "30", what: "fills in the WebSocket userFills snapshot, about 2.5 minutes" },
    { n: "~5 s", what: "between account-state pushes, all 11 dexes in one" },
    { n: "300–450 ms", what: "fill to receipt over the WebSocket" },
    { n: "1,200", what: "REST weight a minute per IP (shipped at 1,100)" },
    { n: "20 + n/20", what: "weight of one info request returning n items" },
    { n: "1,536", what: "distinct hashes in 2,000 fills: hash isn't an id" },
    { n: "~$13M", what: "book across main and xyz; −1,149 BTC on 12 December" },
  ] },
  { group: "The chain", rows: [
    { n: "64%", what: "of fills share a millisecond with another" },
    { n: "3,941", what: "shared milliseconds, up to 16 fills each, all with exactly one start" },
    { n: "18,471 / 18,518", what: "single-fill losses caught; the 47 missed are in first or last milliseconds" },
    { n: "22%", what: "of single-fill losses are inside a shared millisecond" },
    { n: "760", what: "false breaks when sorting by tid within a millisecond" },
    { n: "48", what: "false gaps from WLD float noise before rounding to 5 dp" },
    { n: "39 of 55", what: "markets UNKNOWN on 12 December (no fills in the window)" },
  ] },
  { group: "The system", rows: [
    { n: "14 s", what: "to backfill ~14,000 fills at 1,100 weight (14 December)" },
    { n: "~90 s", what: "from up to the first watermark on a busy machine" },
    { n: "6 s", what: "connector restart to live, after backfilling 84 fills" },
    { n: "0.18 ms", what: "at-time query on 17,000 fills" },
    { n: "< 4 s", what: "for /health to go red when Kafka stops; 8 s to recover" },
    { n: "3 s", what: "for the API to fail fast when Postgres stops; ingest back 11 s after" },
    { n: "0.012–0.164", what: "USDC total residual on main over 17 to 43 minutes" },
    { n: "~0.37 → 0.0018", what: "USDC on xyz, before and after one constant per market and entry price" },
    { n: "0.005634", what: "USDC per unit closed on xyz:GOLD at entry 3758.57, in two runs two hours apart" },
    { n: "228", what: "JUnit tests across 36 test classes, Testcontainers for Kafka and Postgres" },
    { n: "1,418", what: "lines of Java in the dashboard service that was cut (27% of the total)" },
  ] },
];

/** Decisions not tied to one component (the component ones are in architecture.ts). */
export const GENERAL_DECISIONS: (Decision & { area: string })[] = [
  { area: "Process", what: "Java 21, not Kotlin", why: "A Java role, a 6 to 8 hour budget and every line to defend; learning a language at the same time is a cost. Kotlin was allowed and was the first instinct." },
  { area: "Process", what: "I set the design and reviewed every change; Claude wrote the code", why: "I have to defend every line. I'd planned to write the core myself to learn the system, but ran out of time. The notes say Claude wrote the code." },
  { area: "Process", what: "Two independent reviews by a second model, plus breaking the live system", why: "The author's tests encode the author's assumptions. The reviews found the Kafka durability bug, the back-projected openings and the health check that stayed green." },
  { area: "Style", what: "No framework; final everywhere; Optional not null; unchecked exceptions; an interface per service", why: "Behaviour visible in code. I overrode Claude on final everywhere and interfaces per service; later interfaces were kept only where a test fakes them." },
  { area: "Style", what: "JUnit 5, AssertJ, Testcontainers for real Kafka and Postgres", why: "The bugs that matter live at the boundaries: SQL, offsets, serialisation. CorePipelineTest runs core in-process against real containers." },
  { area: "Data", what: "Dedupe on (venue, account, tid), not the hash", why: "Hashes repeat across makers of one taker order, and TWAP fills have hash 0x0." },
  { area: "Data", what: "Millisecond granularity for positions", why: "Order within a millisecond isn't recoverable, and the end of a millisecond is the same in any order." },
  { area: "Data", what: "Never overwrite the reconstruction with the venue's numbers", why: "The drift exists to expose missed fills and bugs. The reconstruction is changed only by fills." },
  { area: "Data", what: "Margin account on every event, set by the connector", why: "Main and each HIP-3 dex have separate account values; core must never parse instrument names." },
  { area: "Data", what: "Cash flows are their own events, inter-dex sends are two legs", why: "Needed for the residual per margin account." },
  { area: "Ops", what: "Every tunable in tracker.env, validated at start-up", why: "A missing or malformed value stops the service naming the variable. Delivery settings stay constants because changing them would lose fills." },
  { area: "Ops", what: "One Dockerfile, ARG MODULE", why: "Both services build the same way on one locked Gradle cache." },
  { area: "Ops", what: "Faster start-up: port health check, start_interval, rebalance delay 0", why: "Kafka healthy in 14 s instead of 53 on a loaded box; core consumes immediately." },
  { area: "Scope", what: "Priority: fills pipeline, positions and at-time, reconciliation and chart, written answers, then Q5, then funding openings", why: "The brief weights correctness over UI. The last two were cut." },
];
