// Open questions to answer out loud, the live demo script, the code map and the opening pitch.

export interface GrillQ { id: string; topic: string; q: string; a: string; level: 1 | 2 | 3 }

export const GRILL_TOPICS = ["Overview", "Connector", "Watermark", "Kafka", "Reconstruction", "Gaps", "Reconciliation", "Storage", "Operations", "Scale", "AI and process"];

export const GRILL: GrillQ[] = [
  // Overview
  { id: "o1", topic: "Overview", level: 1, q: "Explain the system in two minutes.", a: "A Hyperliquid connector publishes venue-neutral events (fills, account states, cash flows) to three Kafka topics. Core consumes them into Postgres, rebuilds each market's position from fills using the venue's startPosition chain, and compares it with the exchange's own snapshots every 5 s. Differences are classified as breaks or pending using a fills watermark the connector publishes. Account value is reconciled to a residual of cents. A REST API answers positions now or at any time with an honest status, and a static chart page shows both series, gaps and drift." },
  { id: "o2", topic: "Overview", level: 1, q: "What's the hardest part of this problem?", a: "Knowing what you don't know. A position from fills is only as good as the fills you have: the window is limited, the stream can drop, and fills within a millisecond have no order. Most of the design is about labelling positions honestly (RECONSTRUCTED, INCOMPLETE, UNKNOWN with a reason) and telling a real break from one that a fill in transit will heal." },
  { id: "o3", topic: "Overview", level: 2, q: "What are you proudest of?", a: "The chain check. Using startPosition, a millisecond's single unmatched start and a union-find, it finds exactly one start in all 3,941 shared milliseconds, and catches 18,471 of 18,518 single-fill losses, measured by deleting each fill in turn, as wired." },
  { id: "o4", topic: "Overview", level: 2, q: "What would you do with another day?", a: "Openings from the hourly szi in userFunding, which would turn most of the 39 unknown markets into known ones. Then pausing only the partition of a poison record." },
  { id: "o5", topic: "Overview", level: 2, q: "What's the weakest part?", a: "Coverage: 39 of 55 markets are UNKNOWN because they weren't traded in the fill window. And a single unstorable record stops its whole topic." },
  // Connector
  { id: "c1", topic: "Connector", level: 1, q: "Why open the WebSocket before the REST backfill?", a: "So they overlap. Backfill first and fills between the last REST call and the subscribe are lost. Opened first, the stream buffers them; duplicates are stored once by tid." },
  { id: "c2", topic: "Connector", level: 1, q: "How does the connector know where to resume after a restart?", a: "It reads the latest FillsWatermark for its account back from the fills topic, scanning its partition backwards in steps of 2,000. It keeps no local state." },
  { id: "c3", topic: "Connector", level: 2, q: "Why backfill from the epoch?", a: "The API's window is a count of fills, not a time span. A fixed lookback like 24 h would silently stop short on a quiet wallet. The epoch means 'as far as the API holds'." },
  { id: "c4", topic: "Connector", level: 2, q: "How do you decide a coin is a perp?", a: "By what a perp looks like: ^[A-Za-z0-9]+$ on the main dex, ^dex:[A-Za-z0-9]+$ on HIP-3. Spot (@n, PURR/USDC) and outcome (#n) are dropped; anything else is dropped with one warning. All 582 perp names on 11 dexes match. Better would be membership in allPerpMetas." },
  { id: "c5", topic: "Connector", level: 2, q: "Why is tid the fill id and not the hash?", a: "One taker order fills many makers under one hash: 2,000 fills had 1,536 hashes. TWAP fills have hash 0x0." },
  { id: "c6", topic: "Connector", level: 2, q: "How do you stay under the rate limit?", a: "A sliding one-minute window of spent weight, 1,100 of the venue's 1,200. Each request spends 20 up front and items÷20 once the response is known. Waits are slept in 1 s slices that report liveness." },
  { id: "c7", topic: "Connector", level: 3, q: "What if the mapper meets a value it can't map?", a: "An unrecognised coin is dropped with a warning. An impossible value (a side other than B or A) throws, the connector reconnects and backfills again. That stalls rather than skipping a financial event silently, so the throw is only on values the docs and 27,656 live fills say never occur." },
  { id: "c8", topic: "Connector", level: 3, q: "Why round startPosition to 5 dp?", a: "WLD positions arrive as -5885205.8999999996: float noise from the venue, which gave 48 false gaps. No size has more than 5 decimals (max szDecimals is 5), so rounding loses nothing real." },
  // Watermark
  { id: "w1", topic: "Watermark", level: 1, q: "What does the watermark guarantee?", a: "That the connector's sources were connected and overlapping, and Kafka acknowledged every fill it received, before W. Not that no fill is missing: a fill the venue never sent wouldn't stop it." },
  { id: "w2", topic: "Watermark", level: 2, q: "Why does it travel on the fills topic?", a: "So it arrives after the fills it covers. Same key, same partition, published after the acks. On its own topic, core could store the mark before the fills and show a false break." },
  { id: "w3", topic: "Watermark", level: 2, q: "Why t − 1 µs and not t?", a: "One millisecond's fills can arrive in separate messages, so claiming the whole millisecond could show a momentary false break. Microseconds because Postgres stores µs: t − 1 ns would round back to t." },
  { id: "w4", topic: "Watermark", level: 2, q: "Why a 5 s margin after a backfill?", a: "'through' is our clock at the last request, live fills carry the exchange's clock. The margin covers our clock running ahead and REST lagging the chain. Its only cost is a 5 s overlap that dedupes." },
  { id: "w5", topic: "Watermark", level: 3, q: "Why not set the watermark to min(last request, latest exchange time)?", a: "On a quiet wallet the latest exchange time doesn't move, so the gap never closes and the watermark stalls until a reconnect. A fixed margin always closes." },
  { id: "w6", topic: "Watermark", level: 3, q: "Two connectors: min or max of their watermarks?", a: "Max. Each mark follows its own connector's fills on the same partition, so by the time core sees the later mark, the fills that connector saw are already ahead of it." },
  { id: "w7", topic: "Watermark", level: 2, q: "Why don't account states move the watermark?", a: "They're on a different subscription with no ordering against fills. A state at T doesn't prove the fills before T have arrived." },
  // Kafka
  { id: "k1", topic: "Kafka", level: 1, q: "What are the topics and their keys?", a: "fills keyed venue|account (fills and watermarks); account-states and cash-flows keyed venue|account|marginAccount. Six partitions, RF 1, delete policy, 30-day retention." },
  { id: "k2", topic: "Kafka", level: 1, q: "What delivery semantics do you have?", a: "At-least-once end to end: acks=all with idempotence on the producer, manual commit after the write on the consumer. Duplicates are absorbed by keyed inserts and idempotent recompute." },
  { id: "k3", topic: "Kafka", level: 2, q: "Why not compaction?", a: "Compaction keeps the latest record per key. The reported series and every fill are history, and replay rebuilds Postgres from them." },
  { id: "k4", topic: "Kafka", level: 2, q: "What happens if you change the partition count?", a: "Keys remap, so an account's new records go to a different partition from its old ones and ordering, including watermark-after-fills, breaks. create-topics.sh exits 1 rather than let that happen." },
  { id: "k5", topic: "Kafka", level: 3, q: "Why one consumer group per topic?", a: "Independent offsets and independent failure: a stuck fills batch doesn't hold account states. Each loop is one KafkaConsumer on its own virtual thread, since the consumer isn't thread-safe." },
  { id: "k6", topic: "Kafka", level: 3, q: "Why was auto-create turned off?", a: "With it on, a typo in a topic name silently creates a topic with broker defaults, and the consumer never sees data. Off, it fails loudly, and partitions and retention are deliberate." },
  // Reconstruction
  { id: "r1", topic: "Reconstruction", level: 1, q: "How do you reconstruct a position?", a: "Find the market's opening, the first millisecond whose fills form one chain, starting at that millisecond's startPosition. Then sum signed sizes, storing the position at the end of each traded millisecond." },
  { id: "r2", topic: "Reconstruction", level: 2, q: "Why not just take the first fill's startPosition?", a: "Fills in the first millisecond have no order. If several share it, you need the one whose start no other fill ends at, and only if they join into one chain. If one is missing, you can't tell, so you move to the next millisecond." },
  { id: "r3", topic: "Reconstruction", level: 2, q: "Why not infer the opening backwards from a later millisecond?", a: "If the skipped millisecond hid a missing fill, the whole prefix is wrong and labelled RECONSTRUCTED. Before the opening the position is UNKNOWN instead." },
  { id: "r4", topic: "Reconstruction", level: 2, q: "What's extend versus rebuild?", a: "Extend: the market has an opening, the batch's earliest fill is after it, and a point exists before it, so replay from that point and replace later points. Rebuild otherwise: find the opening over all stored fills and replay everything." },
  { id: "r5", topic: "Reconstruction", level: 3, q: "Why recompute from the batch's earliest fill and not the earliest new fill?", a: "Crash safety. A crash after storing fills but before recomputing would redeliver a batch where nothing is new, leaving positions stale for ever. From the whole batch it's idempotent." },
  { id: "r6", topic: "Reconstruction", level: 3, q: "How do two core instances not corrupt a series?", a: "Each market's reconstruction runs in one transaction under pg_advisory_xact_lock(hashtextextended('position|venue|account|instrument', 0)), and it's rebuilt from stored fills, not from the batch, so whoever goes second gets the same answer. ConcurrentReconstructionTest forces the race." },
  { id: "r7", topic: "Reconstruction", level: 2, q: "Why does order inside a batch not matter?", a: "Fills are grouped by millisecond and summed; only end-of-millisecond positions are stored. Tests shuffle one history into many batchings and orders and expect the same series." },
  { id: "r8", topic: "Reconstruction", level: 2, q: "What does UNKNOWN mean, and why not 0?", a: "No size can be given: NO_FILLS_IN_WINDOW, BEFORE_FILL_WINDOW (before the first fill held) or NO_START_POSITION (before any unambiguous millisecond). 0 would be a claim, and wrong for 39 open markets." },
  // Gaps
  { id: "g1", topic: "Gaps", level: 1, q: "How do you detect a missing fill?", a: "Each millisecond should start where the previous ended. Compare the previous millisecond's start plus sizes with the next millisecond's start; a mismatch is a gap of that size." },
  { id: "g2", topic: "Gaps", level: 2, q: "Why compare against the chain and not your running total?", a: "Against the running total, one missed fill makes every later boundary disagree. Against the chain, it's exactly one gap." },
  { id: "g3", topic: "Gaps", level: 2, q: "What can't the chain catch?", a: "Losses that net to zero (position right, fees and PnL missing), a loss in a market's first or last millisecond (nothing to compare with: the 47 misses), and anything about fees or PnL." },
  { id: "g4", topic: "Gaps", level: 3, q: "How do you find a millisecond's start when fills have no order?", a: "Count each fill's end. Walk the starts, consuming a matching end; the start left unmatched is the beginning. Require exactly one, and that a union-find joins every fill into one chain. Otherwise no start." },
  { id: "g5", topic: "Gaps", level: 2, q: "What do you do when you find a gap?", a: "Record it with expected and reported, and mark positions after it INCOMPLETE. Don't repair: a re-anchor would hide what drift exists to show." },
  { id: "g6", topic: "Gaps", level: 3, q: "A millisecond doesn't chain. How does the detector carry on?", a: "It carries the previous link's end through that millisecond plus its sizes, keeping the previous 'known through' time, so the next comparison spans both. A missing positionBefore breaks the chain entirely." },
  // Reconciliation
  { id: "x1", topic: "Reconciliation", level: 1, q: "What's drift and how is it classified?", a: "Reported size minus reconstructed size at the snapshot's own time. Zero is MATCH; non-zero at or before the watermark is BREAK; after it, PENDING. Unknown reconstructions have no drift." },
  { id: "x2", topic: "Reconciliation", level: 2, q: "Why is drift not stored?", a: "It's derived from fills, snapshots and the watermark. A late fill or a moved watermark would make a stored value stale." },
  { id: "x3", topic: "Reconciliation", level: 2, q: "Walk me through the account-value residual.", a: "Per margin account, between consecutive snapshots: Δ account value − (realised PnL − fees + funding + transfers + Δ unrealised PnL). Events on a boundary belong to the interval they end." },
  { id: "x4", topic: "Reconciliation", level: 3, q: "Where does the residual come from?", a: "Partial closes. The exchange appears to compute closedPnl from the displayed entry price, rounded to about six significant figures, while cash moves by the exact cost basis. Constant per unit while the entry is unchanged: xyz:GOLD gave 0.005634 a unit in two runs." },
  { id: "x5", topic: "Reconciliation", level: 3, q: "Why not correct the residual?", a: "That needs each position's true cost basis, so every fill since it was last flat, mostly outside the window. Fitting offsets from the residual is circular." },
  { id: "x6", topic: "Reconciliation", level: 2, q: "Why compare at the snapshot's time and not now?", a: "The snapshot is up to 5 s old. Comparing with the reconstruction now flags every fill since the snapshot as a difference." },
  // Storage
  { id: "s1", topic: "Storage", level: 1, q: "What are the tables and their keys?", a: "Raw: fill (venue, account, fill_id), account_state (+ margin_account, exchange_time), reported_position (+ instrument), cash_flow (venue, account, flow_id), watermark (venue, account). Derived: position_point (venue, account, instrument, time), position_opening (venue, account, instrument), gap (venue, account, instrument, before_time)." },
  { id: "s2", topic: "Storage", level: 2, q: "How is a position at time T answered?", a: "The latest position_point at or before T for the market: one backward scan of the primary key, 0.18 ms on 17,000 fills. Then status from the opening and any gap with after_time before T." },
  { id: "s3", topic: "Storage", level: 2, q: "Why plain Postgres and not a time-series database?", a: "Positions are step functions and the query is one index seek. No need for chunks or continuous aggregates at this size, and one less moving part." },
  { id: "s4", topic: "Storage", level: 2, q: "Why numeric and BigDecimal?", a: "The venue sends decimal strings. Doubles would add float noise; WLD already shows what that does to a chain check." },
  { id: "s5", topic: "Storage", level: 3, q: "Which table grows fastest and what would you do?", a: "account_state and reported_position: a row per margin account every 5 s, plus one per position. Time-partition them, keep a downsampled copy for charts, and drop old partitions per retention policy." },
  // Operations
  { id: "p1", topic: "Operations", level: 1, q: "What does /health check?", a: "/health/live: the process is up. /health: the database answers and every ingest loop is consuming, where an empty poll counts only if the broker then answers a metadata request. 503 names the failing part, down to partition@offset." },
  { id: "p2", topic: "Operations", level: 2, q: "What happens to a batch that can't be stored?", a: "Retried every 5 s from the committed offsets, never skipped and never fatal. Only its topic waits; /health names it. Moving past it is a manual --to-offset." },
  { id: "p3", topic: "Operations", level: 2, q: "Why not exit and let compose restart it?", a: "That was the first version. A crash loop took down the API and the healthy topics too, for a failure only one topic had." },
  { id: "p4", topic: "Operations", level: 2, q: "How do you replay?", a: "Stop core, reset each core-<topic> group to earliest, start core. A replay left fill, position_point, position_opening and gap identical." },
  { id: "p5", topic: "Operations", level: 3, q: "How did you test durability?", a: "Stop Kafka for 25 s, then up --force-recreate. Topics, messages and offsets kept, no fill lost. Before KAFKA_LOG_DIRS was set, stop/start passed but recreate would have lost everything." },
  { id: "p6", topic: "Operations", level: 3, q: "What alerts would you add?", a: "Watermark lag beyond a minute, any BREAK, any new gap, /health 503 for more than a minute, residual beyond a threshold per interval, and fill window remaining (time since the oldest fill the API returns)." },
  // Scale
  { id: "z1", topic: "Scale", level: 2, q: "What breaks first at 100 wallets?", a: "The connector: 10 WebSocket users and 1,200 weight a minute per IP. You need a pool of IPs and a scheduler. Then the startup scan, which needs a compacted checkpoint topic." },
  { id: "z2", topic: "Scale", level: 2, q: "A venue has no startPosition. What then?", a: "Anchor on a snapshot with a sequence number and apply fills after it, checking completeness by feed sequence numbers. Core treats positionBefore as optional, so until then those markets are UNKNOWN, not wrong." },
  { id: "z3", topic: "Scale", level: 3, q: "How would you make recompute cheaper?", a: "Checkpoint position state periodically per market, recompute from the nearest checkpoint before the batch's earliest fill, and skip the full rebuild unless the opening changes." },
  { id: "z4", topic: "Scale", level: 3, q: "Live-live across two sites in one sentence?", a: "Stretched Kafka with RF 4, min ISR 3 and a third-site KRaft voter, a synchronous Postgres standby with offsets in the same transaction, and accepting that the side without quorum stops." },
  // AI and process
  { id: "a1", topic: "AI and process", level: 1, q: "How did you use AI, and how did you check it?", a: "Claude Code wrote most of the code from my design and reviewed specs. I checked the API against the live venue, read every change, broke the running system, and had a second model review code and notes twice without context. The notes list every mistake found." },
  { id: "a2", topic: "AI and process", level: 2, q: "What's the worst mistake the AI made?", a: "Kafka wasn't durable: the volume was mounted but KAFKA_LOG_DIRS wasn't set. Every drill used stop/start, so they all passed. Found by recreating the container." },
  { id: "a3", topic: "AI and process", level: 2, q: "What's the general lesson?", a: "Tests written by the code's author encode its assumptions. Measure as wired, test with different batch boundaries, check that health signals go red, and source every number." },
  { id: "a4", topic: "AI and process", level: 3, q: "Did you write the core logic yourself?", a: "No, Claude wrote nearly all of it. I'd planned to write the core myself, as a way to learn the system, but ran out of time. I set the design, reviewed every change and overruled it where it was wrong. For example, I caught the backfill starting at now minus 24 hours, which a test had locked in." },
  { id: "a5", topic: "AI and process", level: 2, q: "Why did you cut the dashboard service?", a: "1,418 lines, 27% of the Java, plus a Docker socket mount, for the least-weighted part of the brief. Charts served by core do the job." },
];

export const DEMO: { title: string; say: string; cmd?: string }[] = [
  { title: "Start it", say: "One command builds both images and starts Postgres, Kafka, the topic job, the connector and core.", cmd: "docker compose up -d --build && docker compose ps" },
  { title: "Watch the backfill", say: "The connector logs each page; core fills its progress bar.", cmd: "docker compose logs -f connector-hyperliquid core" },
  { title: "Open the charts", say: "Snapshot table first: known markets with MATCH, unknown ones with a reason. Then BTC's two series and drift.", cmd: "open http://localhost:8080/" },
  { title: "A position now and in the past", say: "Status, size, coverage and the reported size at or before T.", cmd: "curl -s localhost:8080/api/hyperliquid/0x7fdafde5cfb5465924316eced2d3715494c517d1/positions/BTC | jq\ncurl -s 'localhost:8080/api/hyperliquid/0x7fdafde5cfb5465924316eced2d3715494c517d1/positions?at=2026-12-18T10:00:00Z' | jq '.[0:5]'" },
  { title: "The checks", say: "Each margin account's latest snapshot against the reconstruction at its time.", cmd: "curl -s localhost:8080/api/hyperliquid/0x7fdafde5cfb5465924316eced2d3715494c517d1/checks | jq" },
  { title: "Query the tables", say: "Raw versus derived, and the drift query from the notes.", cmd: "psql postgresql://tracker:tracker@localhost:5432/tracker" },
  { title: "Kill the connector", say: "Restart: it finds its watermark on the topic and is live in seconds.", cmd: "docker compose restart connector-hyperliquid && docker compose logs -f connector-hyperliquid" },
  { title: "Stop Kafka", say: "/health goes 503 within seconds and names the loops; recreate and it recovers with nothing lost.", cmd: "docker compose stop kafka; curl -si localhost:8080/health\ndocker compose up -d --force-recreate kafka" },
  { title: "Two connectors", say: "Same fills published twice, stored once.", cmd: "docker compose -f compose.yaml -f compose.two-connectors.yaml up -d" },
  { title: "Replay", say: "Rewind every group; derived tables come back identical.", cmd: "docker compose stop core\nfor topic in fills account-states cash-flows; do docker compose exec kafka /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 --group core-$topic --topic $topic --reset-offsets --to-earliest --execute; done\ndocker compose start core" },
];

export interface CodeModule { name: string; path: string; role: string; packages: { name: string; classes: string[] }[] }

export const CODE_MAP: CodeModule[] = [
  { name: "events", path: "events/", role: "Venue-neutral records that cross Kafka, their topics and keys, and JSON serialisation. Nothing Hyperliquid-specific.", packages: [
    { name: "tracker.events", classes: ["VenueEvent (topic(), key())", "FillsTopicEvent (sealed: Fill | FillsWatermark)", "Fill", "FillsWatermark", "AccountState", "ReportedPosition", "CashFlow", "Topics", "JsonSerializer / JsonDeserializer"] },
  ] },
  { name: "connectors/common", path: "connectors/common/", role: "The venue-independent connector: the loop, the watermark rules, liveness, retry, rate limiting, the publisher and the transport.", packages: [
    { name: "connector", classes: ["ReconnectingConnector", "Connector", "ConnectorSettings", "HealthServer"] },
    { name: "connector.venue", classes: ["VenueStream", "VenueSession", "Backfiller", "Source", "VenueUnavailableException"] },
    { name: "connector.completeness", classes: ["CompletenessTracker", "StreamCompletenessTracker", "CheckpointReader", "KafkaTopicCheckpointReader"] },
    { name: "connector.liveness", classes: ["LivenessTracker", "TimeoutLivenessTracker", "HeartbeatSleeper"] },
    { name: "connector.retry", classes: ["Backoff", "ExponentialBackoff", "RateLimiter", "SlidingWindowRateLimiter", "Sleeper"] },
    { name: "connector.publish", classes: ["Publisher", "KafkaPublisher", "ProgressObservingPublisher"] },
    { name: "connector.transport", classes: ["TextStream", "TextSession", "WebSocketTextStream", "StreamClosedException"] },
  ] },
  { name: "connectors/hyperliquid", path: "connectors/hyperliquid/", role: "The Hyperliquid app: REST client, WebSocket session, mapping to events, paging backfill, config.", packages: [
    { name: "connector.hyperliquid", classes: ["Main", "HyperliquidConfig", "HttpInfoApi / InfoApi", "HyperliquidStream", "HyperliquidSession", "HyperliquidMapper", "HlMarket (sealed: Perp, Spot, Outcome, Unrecognised)", "PagingBackfiller"] },
    { name: "connector.hyperliquid.wire", classes: ["HlFill", "HlClearinghouseState", "HlAssetPosition", "HlPosition", "HlMarginSummary", "HlFunding / HlFundingEntry", "HlLedgerEntry", "HlWsMessage, HlWsFills, HlWsFundings, HlWsLedgerUpdates"] },
  ] },
  { name: "core", path: "core/", role: "Consumes Kafka into Postgres, reconstructs, reconciles, serves the API and the charts. Packaged by layer.", packages: [
    { name: "core", classes: ["Main", "Core (wiring)", "CoreConfig"] },
    { name: "core.ingest", classes: ["IngestLoop", "KafkaIngestLoop", "KafkaConsumers", "BatchHandler", "FillsTopicHandler"] },
    { name: "core.service", classes: ["FillIngest / ReconstructingFillIngest", "PositionCalculator / RunningSumPositionCalculator", "MillisecondChain", "GapDetector / PositionBeforeChainDetector", "PositionQuery / CoverageAwarePositionQuery", "PositionChecker / SnapshotTimePositionChecker", "DriftClassifier / WatermarkDriftClassifier", "AccountValueReconciler / ComponentAccountValueReconciler", "HealthCheck / DatabaseAndIngestHealthCheck"] },
    { name: "core.store", classes: ["Database", "FillStore / JdbiFillStore", "PositionStore / JdbiPositionStore", "OpeningStore / JdbiOpeningStore", "GapStore / JdbiGapStore", "WatermarkStore / JdbiWatermarkStore", "AccountStateStore / JdbiAccountStateStore", "CashFlowStore / JdbiCashFlowStore", "DriftStore / JdbiDriftStore", "PositionKeyLock / JdbiAdvisoryLock", "BackfillProgressStore"] },
    { name: "core.api", classes: ["ApiServer", "Routes", "PositionRoutes", "ReconciliationRoutes", "BackfillRoutes", "Params", "Series"] },
    { name: "core.model", classes: ["PositionKey", "PositionPoint", "PositionAt", "PositionStatus", "UnknownReason", "Coverage", "Opening", "Gap", "DriftPoint", "DriftStatus", "ClassifiedDrift", "Residual", "Health", "IngestState / IngestFailure"] },
  ] },
];

export const KEY_TESTS: { cls: string; n: number; proves: string }[] = [
  { cls: "ReconstructingFillIngestTest", n: 21, proves: "Batchings and orders give the same series; late fills; openings; crash redelivery heals" },
  { cls: "HyperliquidMapperTest", n: 22, proves: "Perp grammar, signs, ids, ledger legs, rounding, empty margin accounts" },
  { cls: "PositionBeforeChainDetectorTest", n: 9, proves: "One loss is one gap; shared milliseconds; unchained milliseconds carried" },
  { cls: "StreamCompletenessTrackerTest", n: 9, proves: "Watermark rules: overlap, margin, 1 µs, freeze on loss, never backwards" },
  { cls: "CoverageAwarePositionQueryTest", n: 9, proves: "Statuses and unknown reasons; INCOMPLETE after a gap" },
  { cls: "ReconnectingConnectorTest", n: 8, proves: "Silent stream reopened; states don't move the watermark; backoff reset" },
  { cls: "KafkaIngestLoopTest", n: 7, proves: "Commit after write; failed batch rewound and retried; health names partition@offset" },
  { cls: "ComponentAccountValueReconcilerTest", n: 7, proves: "Residual per interval, boundary rule, live intervals across funding" },
  { cls: "MillisecondChainTest", n: 5, proves: "Single unmatched start; cycles and two chains give no start" },
  { cls: "ConcurrentReconstructionTest", n: 1, proves: "Two workers race on one market; fails with a no-op lock" },
  { cls: "CorePipelineTest", n: 5, proves: "Core in-process against real Kafka and Postgres (Testcontainers)" },
  { cls: "ReconstructionReadCostTest", n: 1, proves: "The at-time query uses the index" },
];

export const PITCH = {
  oneLiner: "A position tracker for one Hyperliquid wallet: it rebuilds every perp position from fills, checks it against the exchange's own numbers every five seconds, and says plainly when it doesn't know.",
  thirty: [
    "A stateless connector reads the wallet's history over REST and follows the WebSocket, publishing venue-neutral fills, account states and cash flows to Kafka, plus a watermark saying how far its coverage is unbroken.",
    "Core stores them in Postgres, rebuilds each market's position from fills using the venue's startPosition chain, and records a gap wherever the chain breaks.",
    "Drift against the exchange's snapshots is a break or pending depending on the watermark, and account value reconciles to a residual of cents, which I traced to how the exchange rounds entry prices.",
  ],
  pillars: [
    { title: "Honest positions", text: "RECONSTRUCTED, FLAT, INCOMPLETE or UNKNOWN with a reason. Never a guessed 0, never a back-projected opening." },
    { title: "Nothing silently lost", text: "At-least-once everywhere, idempotent writes, batches retried and never skipped, Kafka durable on a volume." },
    { title: "Evidence, not proof", text: "Watermark, chain, snapshot agreement and residual, each with what it does and doesn't cover." },
    { title: "Measured, not assumed", text: "Fill window, page sizes, shared milliseconds and the gap detector's catch rate, all measured on live data with dates." },
  ],
};
