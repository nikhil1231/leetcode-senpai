import type { Detail, DiagramEdge, DiagramNode } from "./types";

// The system as deployed by compose.yaml, laid out left to right in the order data flows. Coordinates are in the
// SVG's own units (viewBox 0 0 1280 650).
export const NODES: DiagramNode[] = [
  { id: "venue", kind: "group", x: 16, y: 50, w: 180, h: 500, label: "Hyperliquid", sub: "the venue" },
  { id: "rest", kind: "venue", x: 30, y: 100, w: 152, h: 90, label: "Info API", sub: "POST /info · REST" },
  { id: "ws", kind: "venue", x: 30, y: 270, w: 152, h: 90, label: "WebSocket", sub: "wss://api…/ws" },

  { id: "connector", kind: "group", x: 246, y: 50, w: 250, h: 500, label: "connector-hyperliquid" },
  { id: "backfiller", x: 260, y: 88, w: 222, h: 54, label: "PagingBackfiller", sub: "REST pages from the watermark" },
  { id: "ratelimit", x: 260, y: 150, w: 222, h: 44, label: "Rate limiter", sub: "1100 weight / min" },
  { id: "loop", x: 260, y: 204, w: 222, h: 58, label: "ReconnectingConnector", sub: "open → backfill → follow → retry" },
  { id: "stream", x: 260, y: 272, w: 222, h: 54, label: "HyperliquidStream", sub: "4 subscriptions · ping 20 s" },
  { id: "tracker", x: 260, y: 336, w: 222, h: 54, label: "CompletenessTracker", sub: "produces the watermark" },
  { id: "mapper", x: 260, y: 400, w: 222, h: 54, label: "HyperliquidMapper", sub: "perp filter · neutral events" },
  { id: "publisher", x: 260, y: 466, w: 222, h: 70, label: "KafkaPublisher", sub: "acks=all · idempotent" },
  { id: "connector2", kind: "ghost", x: 246, y: 576, w: 250, h: 54, label: "connector-hyperliquid-2", sub: "optional · compose.two-connectors.yaml" },

  { id: "kafka", kind: "group", x: 556, y: 50, w: 210, h: 500, label: "Kafka 4.1", sub: "KRaft" },
  { id: "topicsinit", x: 570, y: 88, w: 182, h: 50, label: "kafka-topics job", sub: "create-topics.sh, then exits" },
  { id: "t-fills", kind: "topic", x: 570, y: 162, w: 182, h: 104, label: "fills", sub: "venue|account" },
  { id: "t-states", kind: "topic", x: 570, y: 284, w: 182, h: 104, label: "account-states", sub: "venue|account|marginAccount" },
  { id: "t-flows", kind: "topic", x: 570, y: 406, w: 182, h: 104, label: "cash-flows", sub: "venue|account|marginAccount" },

  { id: "core", kind: "group", x: 826, y: 50, w: 230, h: 500, label: "core", sub: "Java 21 · Javalin · JDBI" },
  { id: "ingest", x: 840, y: 88, w: 202, h: 70, label: "Ingest loops ×3", sub: "one consumer group per topic" },
  { id: "reconstruct", x: 840, y: 168, w: 202, h: 62, label: "ReconstructingFillIngest", sub: "one lock per market" },
  { id: "gaps", x: 840, y: 240, w: 202, h: 50, label: "Chain gap detector", sub: "positionBefore chain" },
  { id: "drift", x: 840, y: 300, w: 202, h: 50, label: "Drift classifier", sub: "match · pending · break" },
  { id: "residual", x: 840, y: 360, w: 202, h: 50, label: "Account-value reconciler", sub: "the residual" },
  { id: "api", x: 840, y: 430, w: 202, h: 104, label: "REST API + charts", sub: ":8080 · /health · uPlot page" },

  { id: "postgres", kind: "store", x: 1094, y: 50, w: 180, h: 330, label: "PostgreSQL 17", sub: ":5432 · Flyway V1, V2" },
  { id: "browser", kind: "node", x: 1094, y: 420, w: 180, h: 130, label: "You, the reviewer", sub: "charts · curl · psql" },
];

export const EDGES: DiagramEdge[] = [
  { id: "e-rest", from: "rest", to: "backfiller", label: "history" },
  { id: "e-ws", from: "ws", to: "stream", label: "live" },
  { id: "e-pub-fills", from: "publisher", to: "t-fills" },
  { id: "e-pub-states", from: "publisher", to: "t-states" },
  { id: "e-pub-flows", from: "publisher", to: "t-flows" },
  { id: "e-checkpoint", from: "t-fills", to: "tracker", fromSide: "l", toSide: "r", dashed: true, label: "checkpoint" },
  { id: "e-c2", from: "connector2", to: "t-flows", dashed: true, toSide: "b", label: "same topics, same keys" },
  { id: "e-fills-ingest", from: "t-fills", to: "ingest" },
  { id: "e-states-ingest", from: "t-states", to: "ingest" },
  { id: "e-flows-ingest", from: "t-flows", to: "ingest" },
  { id: "e-core-pg", from: "reconstruct", to: "postgres", label: "write" },
  { id: "e-api-pg", from: "api", to: "postgres", label: "read" },
  { id: "e-browser-api", from: "browser", to: "api", fromSide: "l", toSide: "r", label: "HTTP" },
  { id: "e-browser-pg", from: "browser", to: "postgres", fromSide: "t", toSide: "b", label: "psql" },
];

export const TABLE_NAMES = ["fill", "account_state", "reported_position", "cash_flow", "watermark", "position_point", "position_opening", "gap"];

export const DETAILS: Record<string, Detail> = {
  venue: {
    id: "venue", kicker: "External", title: "Hyperliquid",
    summary: "A perpetual-futures exchange running on its own chain. Everything the system knows comes from two public, read-only, rate-limited interfaces: the Info REST API for history and a WebSocket for live pushes. Nothing past Kafka ever talks to it.",
    facts: [
      { k: "Wallet", v: "0x7fdafde5cfb5465924316eced2d3715494c517d1 (HYPERLIQUID_WALLET)" },
      { k: "Margin accounts", v: "main dex plus one per HIP-3 dex (xyz on this wallet); 11 dexes exist, 9 are empty here" },
      { k: "Book size", v: "about $13M across main and xyz, -1,149 BTC alone on 12 December" },
      { k: "Open markets", v: "55 positions on the first live run, 39 of them with no fills in the window" },
      { k: "Rate limit", v: "1200 weight a minute per IP, shared by REST" },
    ],
    gotchas: [
      "The docs are wrong in places: the fill window, the page size for fills, and they give no rule for telling a perp from spot by coin name.",
      "No endpoint returns past account state, so the reported series exists only from the moment the system starts watching.",
    ],
    ask: [
      { q: "Why not read positions straight from the exchange and skip reconstruction?", a: "The brief asks for both series, and the drift between them is the point: it exposes missed fills and bugs. If the reconstruction were overwritten by the exchange's numbers, there would be nothing to reconcile. The exchange snapshot is evidence, not input." },
    ],
  },
  rest: {
    id: "rest", kicker: "External · REST", title: "Info API",
    summary: "One POST endpoint with a type field. The connector uses three types, all paged forward by time: fills for history, funding and non-funding ledger updates for the cash flows the account-value reconciliation needs.",
    facts: [
      { k: "Endpoint", v: "POST https://api.hyperliquid.xyz/info (HYPERLIQUID_INFO_URL)" },
      { k: "userFillsByTime", v: "2,000 fills a page, oldest first, startTime inclusive" },
      { k: "userFunding", v: "500 a page; every entry has hash 0x000…0, so funding is keyed on (time, coin)" },
      { k: "userNonFundingLedgerUpdates", v: "deposits, withdrawals, sends between dexes, class transfers, vault deposits" },
      { k: "Weight", v: "20 per request plus 1 per 20 items returned: a full fill page costs about 120; clearinghouseState costs 2" },
      { k: "Timeouts", v: "connect 10 s, request 20 s" },
    ],
    sections: [
      { heading: "The fill window is a count, not a time span", items: [
        "The docs say only the 10,000 most recent fills are available. Paging the whole window returned 16,555 fills on 8 December (8.5 hours of this wallet) and about 16,500 on 11 December (3.9 hours). On 12 December core stored 13,624 perp fills covering 19 hours.",
        "The window start moved about 2.5 hours in one hour of wall time: it rolls with the count of fills.",
        "So 'as far back as the API allows' is a backfill from the epoch, and the system measures the window rather than assuming it.",
      ] },
      { heading: "Paging", items: [
        "Page forward from the latest timestamp seen. The boundary millisecond comes back again on the next page (about one duplicate a page), which the database dedupes.",
        "Stop when a page is empty or its latest time is not after the cursor.",
        "If one millisecond ever held more than 2,000 fills, paging would stall at it and lose the rest. Not seen; listed as a limitation.",
      ] },
    ],
    gotchas: [
      "userFills (no time range) returns newest first; userFillsByTime returns oldest first. In each endpoint's own order the startPosition chain holds.",
      "Docs say time-range responses return at most 500 elements. True for funding, wrong for fills (2,000).",
      "Older fills exist on chain but not through the public API: Hyperliquid's S3 node data is requester-pays and needs AWS credentials, so it is not the public API.",
    ],
    ask: [
      { q: "How did you find the window size?", a: "By paging userFillsByTime from startTime 0 until nothing newer came back, counting unique tids and noting the first and last times, on several days. Then by watching the start move. The docs' 10,000 was wrong, and I wrote down measured numbers with dates rather than a constant." },
      { q: "What happens on a 429?", a: "HttpInfoApi throws VenueUnavailableException on any non-200, the connector's loop treats it like a lost connection: back off, reopen the stream and backfill again from the watermark. Slower, but nothing is lost because fills are deduplicated by tid." },
    ],
    code: ["connectors/hyperliquid/…/HttpInfoApi.java", "connectors/hyperliquid/…/InfoApi.java", "connectors/hyperliquid/…/wire/HlFill.java"],
  },
  ws: {
    id: "ws", kicker: "External · WebSocket", title: "WebSocket",
    summary: "Live pushes for four subscriptions on one connection. It is where real-time fills and the exchange's own view of positions come from. Its snapshot is far too small to recover from, which is why every connect is followed by a REST backfill.",
    facts: [
      { k: "URL", v: "wss://api.hyperliquid.xyz/ws (HYPERLIQUID_WS_URL)" },
      { k: "userFills", v: "a snapshot of only 30 fills (isSnapshot: true), then live fills, usually 1 or 2 a message; HIP-3 fills included" },
      { k: "allDexsClearinghouseState", v: "every ~5 s, every dex in one push, each with its own time and the same value across dexes" },
      { k: "userFundings", v: "hourly funding; items are flat here but wrapped in a delta on REST" },
      { k: "userNonFundingLedgerUpdates", v: "same item shape as REST" },
      { k: "Keep-alive", v: "{\"method\":\"ping\"} every 20 s, answered by {\"channel\":\"pong\"}" },
      { k: "Latency", v: "fill to receipt 300–450 ms; account state about 0.8 s" },
      { k: "Limits per IP", v: "10 connections, 30 new a minute, 1,000 subscriptions, 10 unique users, 2,000 messages a minute" },
    ],
    gotchas: [
      "The snapshot held the last 30 fills, about 2.5 minutes. Any real reconnect gap needs REST.",
      "Account states come on a different subscription from fills with no ordering between them, so a state at T does not prove the fills before T have arrived. That is why only fills move the watermark.",
      "An error channel message is treated as a closed stream.",
    ],
    ask: [
      { q: "Do account-state times and fill times share a clock?", a: "Checked on 30 (state, market) pairs: szi equalled the end of the last fill with time at or before state.time every time, and fills at exactly state.time were included. Small sample, rechecked at scale by the drift chart staying at MATCH. That is why the drift store compares a snapshot with position_point at time <= exchange_time." },
    ],
    code: ["HyperliquidStream.java", "HyperliquidSession.java", "connectors/common/…/transport/WebSocketTextStream.java"],
  },
  connector: {
    id: "connector", kicker: "Service", title: "connector-hyperliquid",
    summary: "Publishes what the venue says to Kafka, and nothing else. It holds no state of its own: on start it reads its last watermark back from the fills topic, opens the WebSocket, backfills over REST from that watermark, then follows live. Several can follow one wallet at once.",
    facts: [
      { k: "Image", v: "one Dockerfile for both services, ARG MODULE=connectors/hyperliquid, eclipse-temurin:21" },
      { k: "Health", v: "GET :8081/health, 200 while the liveness tracker has heard something in the last 30 s" },
      { k: "Compose health check", v: "curl every 10 s, 3 retries, 30 s start period; restart unless-stopped" },
      { k: "Modules", v: "connectors/common (venue-neutral loop) and connectors/hyperliquid (the app)" },
      { k: "Config", v: "tracker.env, prefixed HYPERLIQUID_; missing or malformed values stop start-up naming the variable" },
    ],
    decisions: [
      { what: "Venue-neutral loop in connectors/common behind two seams, VenueStream and Backfiller", why: "Fasanara runs 15+ venues. A second venue reuses the loop, the watermark rules, backoff, rate limiting and the publisher, and the compiler stops common code seeing a venue.", rejected: "Generalising InfoApi or the paging (Hyperliquid's inclusive time cursor; other venues page by id or cursor)." },
      { what: "The checkpoint lives in Kafka, not a local file or core's database", why: "The connector stays stateless and the brief has connectors only publish. A local file is lost with the container; reading core's Postgres would tie the publisher to one consumer." },
      { what: "Virtual threads, blocking code, not Reactor", why: "JDBI, Flyway and Javalin block; reactor-kafka was discontinued in May 2025; flatMap silently breaks ordering; stack traces are easier to read and defend." },
    ],
    ask: [
      { q: "How do you add a second venue?", a: "A new module under connectors/ that implements VenueStream (open, subscribe, parse to Fill, AccountState and CashFlow) and Backfiller (resumeFrom and backfillFrom), with its own prefixed settings in tracker.env, and a compose service. The events, topics, keys and core do not change. If the venue has no positionBefore, core never anchors its markets, so those positions stay UNKNOWN until snapshot anchors are built." },
    ],
  },
  backfiller: {
    id: "backfiller", kicker: "Connector", title: "PagingBackfiller",
    summary: "Reads history over REST and publishes it page by page. Two entry points: a cold start from HYPERLIQUID_BACKFILL_START, and a resume from the watermark. Returns the wall-clock time of its last request, which the tracker uses to decide whether REST and the stream now overlap.",
    sections: [
      { heading: "backfillFrom(earliest), cold start", items: [
        "Fills from earliest (the epoch, 1970-01-01T00:00:00Z, shipped).",
        "Funding and ledger from the earliest fill the API returned, or from 'through' if there were none.",
        "Why not funding from the epoch: about a million entries back to 2024-09-27, roughly 2,000 pages and hours at the rate limit, and reconciliation only runs between observed snapshots anyway.",
      ] },
      { heading: "resumeFrom(watermark), every reconnect and restart", items: [
        "All three streams from the watermark. Starting cash flows at the first later fill would skip funding between the watermark and that fill.",
        "The watermark sits 5 s before the last request (the backfill margin), so resumes overlap by a few seconds, which dedupes.",
      ] },
      { heading: "One page", items: [
        "Note the request time, fetch, map to events, publish and wait for Kafka's acknowledgement, log the page, move the cursor to the page's latest time.",
        "Stop when the page is empty or its latest time is not after the cursor. 'through' is the time of the last request.",
      ] },
    ],
    decisions: [
      { what: "Backfill from the epoch, not now − 24 h", why: "The window is a count of fills. On a quiet wallet a 24 h start silently stops short of what the API holds. The scaffold default came with a test that locked it in; Nikhil caught it." },
    ],
    facts: [
      { k: "Measured cold start", v: "about 14,000 fills plus funding and ledger in 14 s at 1100 weight with no rate-limit wait (that backfill costs roughly 1,000 weight)" },
      { k: "Restart", v: "found its watermark, backfilled 84 fills, live 6 s after starting" },
    ],
    ask: [
      { q: "Why open the WebSocket before the REST backfill?", a: "So they overlap. If you backfill first and then subscribe, fills between the last REST request and the subscription are lost. Opened first, the stream buffers those, and duplicates from the overlap are stored once." },
    ],
    code: ["PagingBackfiller.java", "PagingBackfillerTest: pagesForwardFromTheLatestTimeSeenUntilNothingNewerArrives, resumeStartsFundingAndLedgerAtItsStart…"],
  },
  ratelimit: {
    id: "ratelimit", kicker: "Connector", title: "SlidingWindowRateLimiter",
    summary: "Keeps the connector under the venue's per-IP REST budget. A deque of (time, weight) spends from the last minute; acquire waits until the oldest spend leaves the window if the next one would go over.",
    facts: [
      { k: "Budget", v: "HYPERLIQUID_RATE_LIMIT_WEIGHT_PER_MINUTE=1100 (venue allows 1200 per IP); two connectors get 550 each" },
      { k: "Window", v: "one minute, a venue fact kept in code (HttpInfoApi.RATE_LIMIT_WINDOW)" },
      { k: "Spend", v: "20 before each request, then items ÷ 20 once the response size is known" },
      { k: "Oversized spend", v: "allowed when nothing else is in the window, so it can never deadlock" },
    ],
    decisions: [
      { what: "1100, not 1200", why: "Headroom if anything else on the same IP calls the API. It was 600 (a backfill paused 42 s, read as a hang), then 1200, then 1100." },
      { what: "Waits are slept in one-second slices that report liveness (HeartbeatSleeper)", why: "A 52 s wait exceeded the 30 s liveness timeout and the first live cold start failed two health checks." },
      { what: "No runtime detection of how many connectors share the IP", why: "Connectors don't know about each other; coordinating through Kafka for something compose already expresses is not worth it." },
    ],
    code: ["SlidingWindowRateLimiter.java", "HeartbeatSleeper.java", "SlidingWindowRateLimiterTest (3 cases)"],
  },
  loop: {
    id: "loop", kicker: "Connector · the heart", title: "ReconnectingConnector",
    summary: "The venue-independent loop. Open the stream, backfill to now, publish the watermark, then follow live; on any failure or silence, freeze the watermark, back off and start again. It is the only place the watermark rules are driven from.",
    sections: [
      { heading: "run()", items: [
        "while not interrupted: open the stream (try-with-resources), start(), followLive(session).",
        "catch any RuntimeException: tracker.observeStreamLoss(), wait backoff.next() (1 s doubling to 60 s), loop.",
      ] },
      { heading: "start()", items: [
        "observeStreamOpen(now) and mark liveness.",
        "Backfill from the watermark if there is one, otherwise from HYPERLIQUID_BACKFILL_START.",
        "observeBackfillThrough(through), publish the watermark if it advanced, reset the backoff.",
      ] },
      { heading: "followLive(session)", items: [
        "poll(1 s): present means heard (even an empty pong), absent means nothing this second.",
        "Publish the events and wait for Kafka, then feed each fill's exchange time to the tracker and publish the watermark if it moved.",
        "If nothing has been heard for 30 s, throw StreamClosedException and reconnect.",
      ] },
    ],
    decisions: [
      { what: "The watermark is published only after Kafka acknowledged the fills it covers", why: "The watermark is a claim about what Kafka holds. Published after the acks, on the same partition, it can never overtake its fills." },
      { what: "A thrown mapper exception reconnects rather than skips", why: "Skipping a financial event would present incomplete positions as complete. The cost: a message that can never be mapped would stall the stream, so the side switch only throws on values the docs and 27,656 live fills say never occur." },
    ],
    facts: [
      { k: "Liveness", v: "HYPERLIQUID_LIVENESS_TIMEOUT=PT30S, checked every PT1S" },
      { k: "Backoff", v: "HYPERLIQUID_RECONNECT_BACKOFF_INITIAL=PT1S, _MAX=PT1M; reset after a successful start" },
    ],
    ask: [
      { q: "Walk me through a WebSocket disconnect.", a: "The read fails or 30 s pass in silence, so followLive throws. The tracker freezes the watermark (isGapClosed false, streamOpenedAt cleared), we back off from 1 s, reopen the WebSocket and subscribe, then backfill all three REST streams from the watermark. When that backfill's last request is after the stream opened, the gap is closed: the watermark moves to through − 5 s and live fills move it again. Duplicates from the overlap share a tid and are stored once." },
    ],
    code: ["connectors/common/…/ReconnectingConnector.java", "ReconnectingConnectorTest: aSilentStreamIsDroppedAndReopened, anAccountStateDoesNotMoveTheWatermark, …"],
  },
  stream: {
    id: "stream", kicker: "Connector", title: "HyperliquidStream and HyperliquidSession",
    summary: "The venue's half of the VenueStream seam. open() connects through WebSocketTextStream (the JDK's HttpClient WebSocket), sends four subscribe messages and starts a ping thread; poll() parses one text frame and hands it to the mapper.",
    facts: [
      { k: "Subscriptions", v: "userFills, allDexsClearinghouseState, userFundings, userNonFundingLedgerUpdates, each with the wallet" },
      { k: "Ping", v: "a virtual thread sends {\"method\":\"ping\"} every HYPERLIQUID_WS_PING_INTERVAL (20 s)" },
      { k: "Connect timeout", v: "HYPERLIQUID_WS_CONNECT_TIMEOUT=PT10S" },
      { k: "Errors", v: "channel 'error' throws StreamClosedException" },
    ],
    decisions: [
      { what: "transport (raw text frames) is separate from venue (parsed VenueEvents)", why: "TextStream and TextSession move text over any WebSocket; VenueStream and VenueSession are what a venue implements. The shared word 'stream' had made the levels unclear, so the packages say it." },
      { what: "Ping stays per venue", why: "Keep-alive differs by venue: some use protocol pings, some app messages." },
    ],
    code: ["HyperliquidStream.java", "HyperliquidSession.java", "WebSocketTextStream.java", "HyperliquidStreamTest (6 cases)"],
  },
  tracker: {
    id: "tracker", kicker: "Connector · correctness", title: "CompletenessTracker and the watermark",
    summary: "Produces the fills watermark W: the connector's claim that its sources were connected and overlapping, and that Kafka acknowledged every fill it received, before W. Core uses it to tell drift a fill in transit may still correct (pending) from drift it will not (a break).",
    sections: [
      { heading: "The rules (StreamCompletenessTracker)", items: [
        "observeCheckpoint(t): at start-up, the last watermark read back from the fills topic. W = max(W, t).",
        "observeStreamOpen(t): remember when the stream opened; the gap is open.",
        "observeBackfillThrough(through): the gap is closed if through is not before the stream opened; W = max(W, through − 5 s).",
        "observeExchangeTime(t) for each live fill: only if the gap is closed, W = max(W, t − 1 µs).",
        "observeStreamLoss(): the gap is open again and W freezes until the next backfill.",
        "W never goes backwards.",
      ] },
      { heading: "Why each number", items: [
        "5 s margin: 'through' is our clock at the last request, while live fills carry the exchange's clock; the margin covers our clock running ahead and REST lagging the chain. The only cost is a 5 s overlap, which dedupes.",
        "1 µs, not the fill's own millisecond: one millisecond's fills can arrive in separate messages, so claiming the whole millisecond could show a false break for a moment.",
        "1 µs, not 1 ns: Postgres stores microseconds, so T − 1 ns would round back up to T.",
      ] },
      { heading: "What it does not guarantee", items: [
        "A fill the WebSocket silently omits without disconnecting would not stop it. The startPosition chain is what catches that.",
        "Only fills move it, so a snapshot after the last fill stays pending until the next fill (about 2 s on this wallet).",
      ] },
    ],
    decisions: [
      { what: "The watermark travels on the fills topic, keyed by account, not on its own topic", why: "On two topics with two consumer loops, core could store 'complete through T' before the fills up to T were written and show a false break. On one partition, Kafka's order delivers the mark after its fills, and core writes a batch's fills before its marks.", rejected: "A separate fills-complete topic with offset coordination in core; a flag on Fill (no fill to carry it in quiet periods)." },
      { what: "A fixed margin, not min(requestedAt, latest exchange time)", why: "On a quiet wallet the min never closes the gap, so the watermark stalls until a reconnect. Caught while implementing." },
      { what: "Two connectors: core keeps the later watermark (greatest), not the minimum", why: "Each mark follows its own connector's fills on the same partition, so the later one is safe. The notes once said 'minimum' while the code kept the maximum; the code was right." },
    ],
    ask: [
      { q: "Is the watermark 'all fills up to W are stored'?", a: "No, and that wording was an AI pitfall. It means the connector knows of no break in its coverage before W, and Kafka acknowledged what it received. A fill the venue never sent would not stop it. The chain check is the independent evidence for missing fills." },
    ],
    code: ["connectors/common/…/completeness/StreamCompletenessTracker.java", "KafkaTopicCheckpointReader.java", "StreamCompletenessTrackerTest (9 cases)"],
    more: { view: "algorithms", label: "Watermark and drift lab" },
  },
  mapper: {
    id: "mapper", kicker: "Connector", title: "HyperliquidMapper",
    summary: "Turns wire messages into the venue-neutral events: Fill, AccountState, CashFlow. Decides what is a perp, which margin account a coin belongs to, the sign of a size, and the identity of each event.",
    sections: [
      { heading: "Which coins are perps", items: [
        "Main dex perp: ^[A-Za-z0-9]+$ (BTC), margin account main.",
        "HIP-3 perp: ^<dex>:[A-Za-z0-9]+$ (xyz:TSLA), margin account = the dex.",
        "Spot: @<index> or PURR/USDC. Outcome (HIP-4): #<encoding>. Both dropped.",
        "Anything else is dropped with a one-off warning (Unrecognised).",
        "All 582 perp names across 11 dexes matched; 360 of 361 spot pairs are @n, one is PURR/USDC.",
      ] },
      { heading: "Identity", items: [
        "Fill id = tid. The hash is not unique: one taker order fills many makers (2,000 fills had 1,536 hashes), and TWAP fills have hash 0x0.",
        "Funding id = funding|time|coin (REST funding hashes are all zero).",
        "Transfer id = hash|marginAccount|direction, so the two legs of a send are distinct.",
      ] },
      { heading: "Numbers", items: [
        "All numbers are decimal strings, mapped to BigDecimal and stored as numeric; never double.",
        "Side B is +size, A is −size; anything else throws.",
        "startPosition and szi are rounded to 5 dp when they have more: WLD arrives as -5885205.8999999996, which gave 48 false gaps. No size has more than 5 decimals (max szDecimals is 5).",
        "Fees can be negative (maker rebates).",
      ] },
      { heading: "Ledger", items: [
        "deposit: inflow to main. withdraw: outflow of usdc + fee. accountClassTransfer: in or out by toPerp. vaultDeposit: outflow.",
        "send: two legs, out of the sender's dex and into the receiver's, a leg on the spot dex dropped.",
        "spotTransfer ignored on purpose; any other type logged and skipped (it would show in the residual).",
      ] },
      { heading: "Account states", items: [
        "One AccountState per dex in each push. An empty margin account is published unless the last state this process published for it was also empty, so a restart republishes everything once (11 states, then only main and xyz).",
      ] },
    ],
    decisions: [
      { what: "Recognise what a perp looks like rather than list what it isn't", why: "The old check only listed spot forms, so outcome coins (#…, live in userFills) would have been booked as perps in main.", rejected: "Classifying by dir (not a closed set; 'Spot Dust Conversion' exists); checking membership of allPerpMetas (more robust, but needs fetching and refreshing; written up as the better fix)." },
    ],
    code: ["HyperliquidMapper.java", "HlMarket.java (sealed: Perp, Spot, Outcome, Unrecognised)", "HyperliquidMapperTest (22 cases)"],
  },
  publisher: {
    id: "publisher", kicker: "Connector", title: "KafkaPublisher",
    summary: "Sends a list of events and does not return until Kafka has acknowledged every one. Topic and key come from the event itself (VenueEvent.topic() and key()), so the connector cannot put an event on the wrong topic.",
    facts: [
      { k: "acks", v: "all (constant: changing it would lose fills)" },
      { k: "enable.idempotence", v: "true (constant): broker dedupes producer retries and keeps per-partition order" },
      { k: "linger.ms", v: "HYPERLIQUID_KAFKA_LINGER=PT0.02S (20 ms)" },
      { k: "compression.type", v: "HYPERLIQUID_KAFKA_COMPRESSION=zstd" },
      { k: "client.id", v: "the connector id (hyperliquid-1)" },
      { k: "Serialisation", v: "String key, JSON value via Jackson with a type discriminator on the fills topic" },
    ],
    sections: [
      { heading: "publish(events)", items: [
        "send every record, flush, then get() every future.",
        "Any rejection throws, the connector reconnects and republishes from the watermark. At-least-once from here on.",
      ] },
    ],
    gotchas: ["Linger and compression had no measurable effect at this volume; they are there because they are the right defaults for a high-rate venue."],
    ask: [
      { q: "Does idempotence give you exactly-once?", a: "It stops a producer's own retries creating duplicates or reordering within a partition for one producer session. It does nothing about a restarted connector republishing a backfill, or two connectors publishing the same fill. Those are deduplicated where it counts, by the fill table's primary key." },
    ],
    code: ["connectors/common/…/publish/KafkaPublisher.java", "ProgressObservingPublisher.java (feeds liveness during backfill)"],
  },
  connector2: {
    id: "connector2", kicker: "Optional", title: "A second connector",
    summary: "docker compose -f compose.yaml -f compose.two-connectors.yaml up runs a second Hyperliquid connector on the same wallet. The brief asks that more than one connector can publish at once without the downstream changing; this is the proof.",
    facts: [
      { k: "How", v: "extends the first service, CONNECTOR_ID=hyperliquid-2, both on 550 weight a minute" },
      { k: "Same fill twice", v: "same key, so the same partition; same (venue, account, fill_id), so one row" },
      { k: "Two watermarks", v: "core keeps the greatest; each follows its own fills on that partition" },
      { k: "Tested", v: "both stopped for 10 minutes, both resumed from the watermark, every fill published twice and stored once" },
    ],
    ask: [
      { q: "What if the two connectors see a fill with different contents?", a: "The first one stored wins and the second is dropped by on conflict do nothing. For an honest venue the contents are identical. A real correction that reuses the fill id would also be dropped, which is listed as a limitation; superseding rows would be the fix." },
    ],
  },
  kafka: {
    id: "kafka", kicker: "Infrastructure", title: "Kafka broker",
    summary: "The boundary between what the venue said and what the system made of it. One KRaft node acting as broker and controller, three topics, logs on a named volume so topics, messages and offsets survive a recreate.",
    facts: [
      { k: "Image", v: "apache/kafka:4.1.2" },
      { k: "Roles", v: "KAFKA_PROCESS_ROLES=broker,controller, node 1, voters 1@kafka:9093" },
      { k: "Listeners", v: "INTERNAL :9092 (kafka:9092 in compose), EXTERNAL :29092 (localhost:29092 on the host), CONTROLLER :9093" },
      { k: "Log dirs", v: "KAFKA_LOG_DIRS=/var/lib/kafka/data on the kafka-data volume" },
      { k: "Auto-create", v: "KAFKA_AUTO_CREATE_TOPICS_ENABLE=false" },
      { k: "Internal topics", v: "offsets and transaction state replication factor 1, min ISR 1" },
      { k: "Rebalance delay", v: "KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS=0" },
      { k: "Health check", v: "nc -z localhost 9092 every 5 s, polled every 1 s in the first 120 s" },
    ],
    decisions: [
      { what: "Auto-create off; topics made by a one-shot job", why: "With it on, a typo in a topic name silently creates a topic with broker defaults and the consumer never sees data. Off, it fails loudly, and partitions and retention are deliberate." },
      { what: "Health check is an open port, not kafka-broker-api-versions.sh", why: "Each CLI call starts a JVM. The port can open before the broker is fully ready; the topic script's admin client waits for it. Kafka healthy in 14 s instead of 53 on a loaded box." },
    ],
    gotchas: [
      "The biggest AI pitfall: KAFKA_LOG_DIRS was not set, so the broker wrote to /tmp inside the container and the volume stayed empty. Every drill used stop/start, which keeps the container's files, so they all passed. Found by recreating the container in the independent review.",
    ],
    ask: [
      { q: "How do you know Kafka is durable now?", a: "docker compose stop kafka for 25 s, then up --force-recreate kafka: topics, messages and committed offsets were kept and no fill was lost. The lesson: test a durability claim by recreating the container and checking the volume fills up." },
      { q: "Replication factor 1 in production?", a: "No. It is a single-node demo. In production: 3 brokers, replication factor 3, min.insync.replicas 2 with acks=all, so one broker can fail without losing an acknowledged write. Question 2's answer goes further for two sites." },
    ],
    more: { view: "kafka", label: "Kafka deep dive" },
  },
  topicsinit: {
    id: "topicsinit", kicker: "Infrastructure", title: "kafka-topics job",
    summary: "A compose service that runs kafka/create-topics.sh once Kafka is healthy, then exits. Both Java services wait for it to complete successfully.",
    sections: [
      { heading: "What the script does", items: [
        "One --describe call for all topics.",
        "Creates any missing topic in parallel: KAFKA_TOPIC_PARTITIONS=6, KAFKA_TOPIC_REPLICATION_FACTOR=1, retention.ms=2592000000 (30 days), cleanup.policy=delete.",
        "If an existing topic has a different partition count, exits 1: changing the count remaps keys and breaks per-account ordering, so it must be done deliberately.",
        "Alters retention only when it differs.",
      ] },
    ],
    decisions: [
      { what: "A compose job, not an AdminClient in the app", why: "Kept the services free of topic administration; Nikhil chose to keep the compose service.", rejected: "Wrapping the broker entrypoint (depends on the image's internals and SIGTERM isn't forwarded); auto-create with a producer-side enum (consumers can still auto-create strays)." },
    ],
    code: ["kafka/create-topics.sh", "compose.yaml: kafka-topics (restart: \"no\")"],
  },
  "t-fills": {
    id: "t-fills", kicker: "Topic", title: "fills",
    summary: "Every perp fill and every fills watermark for an account, on one partition. A sealed FillsTopicEvent: Fill or FillsWatermark, told apart by a type field in the JSON.",
    facts: [
      { k: "Key", v: "venue|account, e.g. hyperliquid|0x7fda…d1" },
      { k: "Partition", v: "murmur2(key) mod 6: one account always on one partition; accounts share partitions" },
      { k: "Values", v: "{type: fill, …} or {type: fillsWatermark, venue, account, watermark, observedAt, connectorId}" },
      { k: "Consumer group", v: "core-fills" },
      { k: "Retention", v: "30 days, delete policy, 6 partitions, not compacted" },
    ],
    sections: [
      { heading: "Fill fields", items: [
        "venue, account, marginAccount, instrument, fillId (tid), size (signed), price, fee, feeCurrency, realizedPnl, positionBefore (optional), exchangeTime, observedAt, connectorId.",
        "positionBefore is optional and venue-neutral: Hyperliquid's startPosition. A venue without it never anchors.",
      ] },
      { heading: "Why one topic for both", items: [
        "The watermark must arrive after the fills it covers. One key means one partition, and Kafka orders a partition.",
        "The connector publishes the mark only after the fills were acknowledged; core writes a batch's fills before its marks. So a stored watermark never runs ahead of stored fills.",
      ] },
      { heading: "Why the key is the account, not the instrument", items: [
        "It was venue|account|instrument at first. Nothing relied on per-instrument order: positions are recomputed by exchange time, not arrival order. The real need was the watermark arriving after all of the account's fills.",
      ] },
      { heading: "The start-up checkpoint", items: [
        "KafkaTopicCheckpointReader computes the account's partition with the same murmur2 hash, then reads backwards in steps of 2,000 records from the end until it finds a FillsWatermark with the account's key.",
        "At scale this belongs in a compacted topic (one record per account).",
      ] },
    ],
    ask: [
      { q: "What happens if you add partitions?", a: "Keys remap, so an account's new records land on a different partition from its old ones and ordering between the two is lost, including the watermark-after-fills guarantee. create-topics.sh refuses with exit 1. To change it, create a new topic and migrate deliberately." },
      { q: "Six partitions with one wallet: why?", a: "With one wallet everything lands on one partition, so six buy nothing today. They give room for more accounts and more core instances in a group. It was a scaffold default at first, and I had to decide to keep it consciously rather than leave it unexamined." },
    ],
  },
  "t-states": {
    id: "t-states", kicker: "Topic", title: "account-states",
    summary: "The exchange's own view of one margin account at one instant: account value and every position with size, entry price and unrealised PnL. About one per margin account every 5 s.",
    facts: [
      { k: "Key", v: "venue|account|marginAccount" },
      { k: "Value", v: "AccountState{venue, account, marginAccount, exchangeTime, accountValue, positions[{instrument, size, entryPrice, unrealizedPnl}], observedAt, connectorId}" },
      { k: "Consumer group", v: "core-account-states" },
      { k: "Stored as", v: "one account_state row plus one reported_position row per position" },
    ],
    decisions: [
      { what: "Time retention, not compaction", why: "Compaction would keep only the latest state per key. The reported series is history, and replaying it is how the database is rebuilt." },
      { what: "Empty margin accounts published once a run", why: "Publishing every empty state is about 155k rows a day (9 of 11 dexes are empty); never publishing an empty one means a margin account that empties looks stuck at its last positions." },
    ],
    gotchas: ["No ordering with the fills topic. A state at T can be stored before the fills at T, which is why drift after the watermark is only pending."],
  },
  "t-flows": {
    id: "t-flows", kicker: "Topic", title: "cash-flows",
    summary: "Funding payments and transfers, per margin account. Needed only for the account-value residual: positions don't use them.",
    facts: [
      { k: "Key", v: "venue|account|marginAccount" },
      { k: "Value", v: "CashFlow{venue, account, marginAccount, flowId, kind FUNDING|TRANSFER, amount, instrument?, exchangeTime, observedAt, connectorId}" },
      { k: "Consumer group", v: "core-cash-flows" },
      { k: "Ids", v: "funding|time|coin for funding; hash|marginAccount|direction for transfers" },
    ],
    gotchas: [
      "Nothing checks funding for completeness: it has no chain like fills. A missed payment would show only in the residual, as unexplained.",
      "Read over REST only on connect, from the watermark. A background re-read was cut.",
    ],
  },
  core: {
    id: "core", kicker: "Service", title: "core",
    summary: "Everything downstream of Kafka in one Java process: three ingest loops writing Postgres, the reconstruction, drift and residual logic, the REST API and the charts page. It never calls the venue.",
    facts: [
      { k: "Stack", v: "Javalin (virtual threads), raw kafka-clients, JDBI, HikariCP, Flyway, Jackson 3" },
      { k: "Pool", v: "CORE_DB_POOL_SIZE=10, CORE_DB_CONNECTION_TIMEOUT=PT3S (then 503)" },
      { k: "Start-up", v: "connect, Flyway migrate, start three loops on virtual threads, start the API" },
      { k: "Packages", v: "api, ingest, service, store, model (by layer, Nikhil's call)" },
      { k: "Health", v: "/health/live always 200 while running; /health 200 only if the DB answers and every loop is consuming" },
    ],
    decisions: [
      { what: "No framework: Javalin, kafka-clients, JDBI, Flyway", why: "Behaviour visible in code you can read and defend, not annotations; the problem is SQL-shaped, so no JPA.", rejected: "Spring Boot, JPA, Reactor." },
      { what: "A failed batch is retried in place, never skipped and never fatal", why: "Skipping silently presents incomplete positions as complete; exiting took the API and the healthy topics down in a crash loop. The topic waits, the rest carries on, and /health names the record." },
      { what: "Core packaged by layer", why: "Nikhil finds one directory per kind of thing easier to review against the schema, at about 45 files.", rejected: "Package by feature (Claude's preference); conceded that the 'hiding' argument was hollow because everything was public for wiring anyway." },
    ],
    ask: [
      { q: "Could you run two core instances?", a: "Yes. Each topic's consumer group splits partitions between them, every write is keyed and idempotent, and each market's reconstruction runs in one transaction under a Postgres advisory lock, rebuilt from stored fills rather than its batch. ConcurrentReconstructionTest forces two workers to race; it fails with a no-op lock." },
    ],
  },
  ingest: {
    id: "ingest", kicker: "Core", title: "KafkaIngestLoop ×3",
    summary: "One consumer and one loop per topic, each on its own virtual thread with its own consumer group. Poll, hand the batch to the topic's handler, and commit the offsets only after the handler has written it. That is at-least-once, made safe by idempotent writes.",
    facts: [
      { k: "Groups", v: "core-fills, core-account-states, core-cash-flows" },
      { k: "enable.auto.commit", v: "false: commitSync after the batch is stored" },
      { k: "auto.offset.reset", v: "earliest: a new group reads the whole topic" },
      { k: "max.poll.records", v: "CORE_KAFKA_MAX_POLL_RECORDS=2000" },
      { k: "Poll timeout", v: "CORE_KAFKA_POLL_TIMEOUT=PT0.2S" },
      { k: "Retry", v: "CORE_INGEST_RETRY_DELAY=PT5S" },
      { k: "Broker probe", v: "after an empty poll, listTopics within CORE_KAFKA_BROKER_TIMEOUT=PT5S" },
    ],
    sections: [
      { heading: "A failed batch", items: [
        "Record the failure (first time at ERROR with the stack, then a WARN per attempt), mark a rewind, wait 5 s.",
        "Rewind: seek every assigned partition back to its committed offset (or the beginning if none).",
        "Poll again: the same records come back. Nothing is skipped.",
        "A RecordDeserializationException names its partition@offset; any other failure names the first offset of each partition in the batch.",
      ] },
      { heading: "Handlers", items: [
        "fills: FillsTopicHandler writes the batch's fills (ReconstructingFillIngest), then its watermarks.",
        "account-states: insert the state and its positions, on conflict do nothing.",
        "cash-flows: insert, on conflict do nothing.",
      ] },
      { heading: "Health honesty", items: [
        "The Kafka client does not throw when it cannot connect; polls just come back empty. So an empty poll counts as consuming only if the broker then answers a metadata request.",
        "The probe has its own 5 s timeout because a healthy broker's answer, queued behind the pending fetch, took about 300 ms: longer than the 0.2 s poll timeout the first fix used.",
      ] },
    ],
    gotchas: [
      "One record that can never be stored stops its whole topic: one consumer polls all six partitions and a failed batch rewinds them all. Pausing only that partition, then quarantining, was cut.",
      "Offsets live in Kafka and rows in Postgres: they can disagree if one store is wiped.",
    ],
    ask: [
      { q: "Why not commit offsets in the same Postgres transaction as the rows?", a: "That would make offsets and rows agree by construction (the exactly-once-into-a-database pattern) and is what I'd do for two datacentres: a promoted standby would know exactly where to resume. Here, idempotent writes make redelivery harmless, so committing after the write is enough and simpler." },
      { q: "How would you move past a poison record?", a: "Stop core and move that one partition's group offset past it with kafka-consumer-groups --reset-offsets --to-offset on that partition. It's a documented manual step on purpose: an automatic skip would drop a financial event silently." },
    ],
    code: ["core/…/ingest/KafkaIngestLoop.java", "FillsTopicHandler.java", "KafkaConsumers.java", "KafkaIngestLoopTest (7 cases)"],
  },
  reconstruct: {
    id: "reconstruct", kicker: "Core · the hard part", title: "ReconstructingFillIngest",
    summary: "Stores a batch of fills and brings each affected market's position series up to date. Per market, under an advisory lock in one transaction: either extend the series from the batch's earliest fill, or rebuild the whole market and find its opening again.",
    sections: [
      { heading: "accept(batch)", items: [
        "insertNew: every fill, on conflict do nothing (outside the lock; idempotent).",
        "Group the batch by PositionKey (venue, account, instrument).",
        "For each market: whileHolding(lock) → reconstruct(key, the batch's fills for it).",
      ] },
      { heading: "reconstruct(key, fills)", items: [
        "from = the earliest exchange time in the batch, new fills or not.",
        "If the market has an opening, from is after it, and a point exists before from: extend.",
        "Otherwise: rebuild.",
      ] },
      { heading: "extend", items: [
        "Replay the stored fills at or after from, starting at the previous point's size.",
        "replaceFrom(from): delete points at or after from, insert the new ones.",
        "Recheck gaps from the last millisecond before from that stands alone (chains on its own, or lacks positionBefore), so the incremental result equals a full pass.",
      ] },
      { heading: "rebuild", items: [
        "Opening = the first millisecond, over all stored fills, whose fills form one chain, at that millisecond's own start.",
        "Replay from the opening; replace every point; store the opening; recheck every gap.",
        "No opening found: no points, so the position is UNKNOWN rather than 0.",
      ] },
      { heading: "The lock", items: [
        "select pg_advisory_xact_lock(hashtextextended('position|venue|account|instrument', 0)), then the reads and writes to points, openings and gaps in the same transaction (JDBI joins nested calls on the thread's handle). Released at commit.",
      ] },
    ],
    decisions: [
      { what: "Recompute from the batch's earliest fill, not the earliest new fill", why: "A crash after storing fills but before recomputing left positions stale for good: on redelivery nothing was new. The tests encoded the bug. Recomputing from the whole batch is idempotent, so any crash point heals on redelivery.", rejected: "One transaction around the whole accept (every store would take a Handle)." },
      { what: "The opening is never inferred backwards", why: "A later millisecond's start less the sizes before it gives a wrong prefix, labelled RECONSTRUCTED, if the skipped millisecond hid a missing fill. Four tests asserted the back-projection. Before the opening the position is UNKNOWN." },
      { what: "Openings stored in position_opening", why: "Inferring the opening from the first stored point couldn't tell 'anchored' from 'fell back to 0', and the result depended on batch boundaries: the same fills in two batches gave 0, 1 instead of 100, 101." },
      { what: "An advisory lock per market", why: "Two core instances (or a rebalance) could interleave writes to one series.", rejected: "An owner epoch column (more schema for the same guarantee)." },
    ],
    gotchas: [
      "Every batch recomputes its markets from its earliest fill: seconds at 17,000 fills. Fine here, quadratic in the worst case.",
      "A late fill before the opening rebuilds the whole market.",
    ],
    ask: [
      { q: "Why is a late fill safe?", a: "Its exchange time is earlier than points already stored, so 'from' is earlier: the series is replayed from that millisecond, replaceFrom deletes everything after it, and the gaps are rechecked, so a gap it explains disappears. If it is before the opening, the market is rebuilt and opened again." },
      { q: "Why does order inside a batch not matter?", a: "Fills are grouped by exchange millisecond and summed; only the position at the end of a millisecond is stored, and it is the same in any order. Tests shuffle one history into many batchings and orders and expect the same series." },
    ],
    code: ["core/…/service/ReconstructingFillIngest.java", "RunningSumPositionCalculator.java", "JdbiAdvisoryLock.java", "ReconstructingFillIngestTest (21 cases)", "ConcurrentReconstructionTest"],
    more: { view: "algorithms", label: "Try it in the chain lab" },
  },
  gaps: {
    id: "gaps", kicker: "Core", title: "PositionBeforeChainDetector",
    summary: "Finds missing fills from the exchange's own chain. Every Hyperliquid fill carries startPosition, the position just before it, so each millisecond should begin where the previous one ended. A mismatch is a gap, stored with the position expected and the one reported: the difference is the size of what is missing.",
    sections: [
      { heading: "Per market, millisecond by millisecond", items: [
        "Group fills by exchange time.",
        "Link: if the millisecond has a single start, (start, start + its sizes). If it doesn't chain, carry the previous link's end through it plus its sizes, keeping the previous 'known through' time.",
        "A millisecond with a fill lacking positionBefore breaks the chain: no comparison on either side.",
        "Compare previous end with next start; unequal means a Gap(after, before, expected, reported).",
      ] },
      { heading: "MillisecondChain.startOf", items: [
        "Fills inside a millisecond are in no order: tid is not ordered within one (sorting by tid gave 760 false breaks).",
        "Count each fill's end; walk the starts, consuming a matching end. The start left unmatched is where the millisecond begins.",
        "Require exactly one unmatched start and that all fills join into one chain (a small union-find), else no start: a missing fill, a cycle, or two unjoined chains.",
      ] },
      { heading: "Measured on the live window (18,518 fills)", items: [
        "64% of fills share a millisecond with another; buckets hold up to 16.",
        "The 'start no other fill ends at' rule found exactly one start in all 3,941 shared milliseconds, the right one every time.",
        "Removing each fill alone: 18,471 of 18,518 losses caught. The 47 missed are all in a market's first or last millisecond, where there is nothing to compare with.",
      ] },
    ],
    decisions: [
      { what: "Compare against the exchange's chain, not our running total", why: "Against our running total, one missed fill makes every later boundary disagree. Against the chain, one missed fill is exactly one gap." },
      { what: "A gap is recorded, not repaired", why: "Re-anchoring after a gap would hide the very thing drift exists to show. The series after it stays wrong by its size and is marked INCOMPLETE. A labelled re-anchor was cut because it needs a rule for which snapshot to trust." },
      { what: "Renamed from StartPositionChainDetector and kept in core", why: "It reads Fill.positionBefore, an optional venue-neutral field, so it isn't Hyperliquid code. Core must not name a venue." },
    ],
    gotchas: [
      "Lost fills that net to zero leave the chain intact; the chain says nothing about fees or realised PnL.",
      "A fill missing from the middle of a shared millisecond was first written off as a corner case. Measured, it was 22% of single-fill losses.",
    ],
    code: ["PositionBeforeChainDetector.java", "MillisecondChain.java", "PositionBeforeChainDetectorTest (9)", "MillisecondChainTest (5)"],
    more: { view: "algorithms", label: "Lose fills in the chain lab" },
  },
  drift: {
    id: "drift", kicker: "Core · reconciliation", title: "Drift classifier",
    summary: "Drift is the exchange's reported size less the reconstructed size, at the snapshot's own time, per market. It is derived at read time, never stored, so a recovered fill corrects history. The watermark decides whether a difference is a break or still pending.",
    sections: [
      { heading: "statusOf", items: [
        "Drift exactly zero: MATCH.",
        "Non-zero and the snapshot is at or before the watermark: BREAK. Every fill before then is accounted for, so the difference will not heal on its own.",
        "Non-zero after the watermark, or no watermark yet: PENDING. A fill in transit may still correct it.",
        "An unknown reconstruction has no drift at all (shown as –), never a fake difference.",
      ] },
      { heading: "Where it's computed", items: [
        "JdbiDriftStore: for each account_state of a margin account, the reported size (0 if the instrument isn't listed) against the position_point at time <= exchange_time.",
        "SnapshotTimePositionChecker (/checks): each margin account's own latest snapshot against the reconstruction at that snapshot's time.",
      ] },
    ],
    decisions: [
      { what: "Compare at the snapshot's time, not now", why: "The first dashboard compared the reconstruction now with the latest snapshot (up to 5 s older), so a fill after the snapshot showed red while the backend said MATCH. Unknown markets were also counted as matching." },
      { what: "Drift is never stored", why: "It is derived. Stored drift would be stale the moment a late fill arrived or the watermark moved." },
    ],
    code: ["WatermarkDriftClassifier.java", "SnapshotTimePositionChecker.java", "JdbiDriftStore.java", "WatermarkDriftClassifierTest (5)"],
    more: { view: "algorithms", label: "Drift lab" },
  },
  residual: {
    id: "residual", kicker: "Core · reconciliation", title: "ComponentAccountValueReconciler",
    summary: "The monetary reconciliation. For each margin account, the change in account value between two snapshots is compared with what the fills and cash flows say it should be. What is left is the residual.",
    sections: [
      { heading: "The formula, per interval (previous state, this state]", items: [
        "explained = realised PnL − fees + funding + transfers + Δ unrealised PnL",
        "residual = Δ account value − explained",
        "Events exactly on a boundary belong to the interval they end. Checked live: that rule leaves at most 0.000332 per interval; [previous, this) left up to 9.19.",
      ] },
      { heading: "Measured", items: [
        "Runs of 17 to 43 minutes: total residual 0.012 to 0.164 USDC on main (against about $105k of movement in the 17-minute run), about 0.37 USDC on xyz.",
        "Intervals with no fills or cash flows: 0 to six decimals. Funding and fees reconcile exactly.",
      ] },
      { heading: "What the residual is made of", items: [
        "Fills that partly close a position. The exchange appears to compute closedPnl from the displayed entry price, rounded to about six significant figures, while cash moves by the exact cost basis.",
        "Constant per unit closed while the entry price is unchanged: xyz:GOLD at 3758.57 gave +0.005634 a unit in two runs two hours apart. One constant per market and entry takes xyz from 0.362 to 0.0018 USDC.",
        "A hypothesis that fits two 11 December runs, analysed with scripts outside the repo on data now outside the window.",
      ] },
    ],
    decisions: [
      { what: "Reconcile changes in account value per margin account, not absolute values", why: "Absolute value needs every flow since inception. Changes between observed snapshots need only what happened between them." },
      { what: "Explained, not corrected", why: "Correcting needs each position's true cost basis, so every fill since it was last flat, mostly older than the window. Fitting offsets from the residual itself is circular: it makes the residual zero by definition." },
      { what: "States sampled in the store before loading positions", why: "One state every 5 s is a lot of rows; the store samples at most one per stepMillis and loads their positions in one batched query." },
    ],
    gotchas: ["Claude wrote three untested guesses at the residual into the notes (rounding, marks at another time, missing HIP-3 fees). All wrong; splitting the residual by fill found the real cause."],
    code: ["ComponentAccountValueReconciler.java", "Residual.java", "ComponentAccountValueReconcilerTest (7, one on live intervals across a funding payment)"],
  },
  api: {
    id: "api", kicker: "Core", title: "REST API and charts",
    summary: "Javalin on virtual threads, port 8080. Positions now and at any time, with an honest status; the series, drift and residuals behind the charts; and health. The charts are a static page served by core, uPlot with no build step, polling every 5 s.",
    sections: [
      { heading: "Routes (under /api/{venue}/{account}, account case-insensitive)", items: [
        "GET /positions?at=T: every market held at T, reconstructed or in the latest snapshot at or before T.",
        "GET /positions/{instrument}?at=T: one market. Times ISO-8601 or epoch ms.",
        "GET /checks: each margin account's latest snapshot against the reconstruction at its time.",
        "GET /series/{marginAccount}/{instrument}?from&to: reconstructed, reported and classified drift.",
        "GET /residuals/{marginAccount}?from&to&stepMillis: residual per interval.",
        "GET /instruments, /reported, /watermark, /gaps, /backfill; GET /api/accounts.",
      ] },
      { heading: "Status of a position", items: [
        "RECONSTRUCTED or FLAT: from an unbroken chain since the opening.",
        "INCOMPLETE: a size, but a known gap lies between the opening and T (coverage.gapsBefore lists it).",
        "UNKNOWN with a reason: NO_FILLS_IN_WINDOW, BEFORE_FILL_WINDOW or NO_START_POSITION. Never 0.",
        "reported: the exchange's size from the latest snapshot at or before T, never a later one.",
      ] },
      { heading: "Errors and health", items: [
        "Malformed time: 400. No DB connection within 3 s: 503 'Database unavailable', not a 30 s hang and a 500.",
        "/health/live: 200 while core runs (liveness). /health: 200 only if the DB answers and every loop is consuming, else 503 naming the failing part down to partition@offset (readiness).",
      ] },
    ],
    facts: [
      { k: "At-time query", v: "one backward scan of position_point's primary key: 0.18 ms on 17,000 fills" },
      { k: "Defaults", v: "CORE_API_DEFAULT_WINDOW=P1D, CORE_API_DEFAULT_STEP=PT1M" },
    ],
    decisions: [
      { what: "Own page instead of Grafana", why: "Drift status and the residual are computed in Java; Grafana would mean writing them again in SQL, and one more container. The brief says UI isn't graded." },
      { what: "The dashboard service was cut", why: "1,418 lines of main Java (27% of the total) plus a Docker socket mount, for the least-weighted part of the brief." },
    ],
    code: ["ApiServer.java", "PositionRoutes.java", "ReconciliationRoutes.java", "CoverageAwarePositionQuery.java", "public/app.js"],
  },
  postgres: {
    id: "postgres", kicker: "Infrastructure", title: "PostgreSQL",
    summary: "Raw tables hold what the connector published, inserted once and never changed. Derived tables are computed by core from fill and rewritten when a fill arrives; a replay rebuilds them. Plain Postgres, no extensions.",
    facts: [
      { k: "Image", v: "postgres:17-alpine, volume postgres-data" },
      { k: "Connect", v: "psql postgresql://tracker:tracker@localhost:5432/tracker" },
      { k: "Health check", v: "pg_isready every 2 s, 30 retries" },
      { k: "Migrations", v: "Flyway on core start: V1__schema.sql, V2__position_opening.sql" },
      { k: "Types", v: "sizes, prices, amounts numeric; times timestamptz; the rest text" },
    ],
    sections: [
      { heading: "Tables and primary keys", items: [
        "fill (raw): (venue, account, fill_id)",
        "account_state (raw): (venue, account, margin_account, exchange_time)",
        "reported_position (raw): (venue, account, margin_account, exchange_time, instrument)",
        "cash_flow (raw): (venue, account, flow_id)",
        "watermark (raw, latest only): (venue, account)",
        "position_point (derived): (venue, account, instrument, time)",
        "position_opening (derived): (venue, account, instrument)",
        "gap (derived): (venue, account, instrument, before_time)",
      ] },
      { heading: "Secondary indexes", items: [
        "fill (venue, account, instrument, exchange_time): replaying one market from a time.",
        "fill (venue, account, margin_account, exchange_time): the fills between two snapshots for the residual.",
      ] },
    ],
    decisions: [
      { what: "Plain Postgres, not TimescaleDB", why: "A position is a step function and the at-time query is one index seek backwards. No need for chunks or continuous aggregates at this size." },
      { what: "Every table keyed by venue and account first", why: "Many wallets and venues in one schema, and every query filters by them, so the primary keys serve as the main indexes." },
      { what: "Table names singular", why: "fill, position_point, watermark: one row is one of the thing." },
    ],
    more: { view: "data", label: "Every column, index and query" },
  },
  browser: {
    id: "browser", kicker: "Who reads it", title: "You, the reviewer",
    summary: "The brief says they will clone it, run it, watch, then psql in and query the tables themselves. Everything they touch is on the host.",
    facts: [
      { k: "Charts", v: "http://localhost:8080/ (HTTP_PORT)" },
      { k: "Postgres", v: "localhost:5432, tracker / tracker (POSTGRES_PORT)" },
      { k: "Kafka", v: "localhost:29092 (KAFKA_HOST_PORT)" },
      { k: "Start", v: "docker compose up -d --build; both services healthy after about 15 s; first backfill done about 90 s after up" },
    ],
    sections: [
      { heading: "The charts page", items: [
        "Snapshot table: the latest snapshot against the reconstruction at its time, split into markets rebuilt from fills and markets unknown from fills (with the reason). A size crossing a known gap is marked *.",
        "Per market: both series, gaps, the watermark, drift by status, on one synced time axis.",
        "Cumulative residual by component, per margin account.",
        "A progress bar during the first backfill, which explains a rate-limit pause.",
      ] },
    ],
    more: { view: "demo", label: "Demo script" },
  },
};
