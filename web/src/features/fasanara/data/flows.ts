// Scenarios to walk through on the architecture diagram, one step at a time. Each step lights up the parts involved;
// `down` marks parts that are failing. Numbers are from the live runs written up in NOTES.md.

export interface FlowStep { title: string; text: string; nodes: string[]; edges?: string[]; down?: string[] }
export interface Flow { id: string; title: string; question: string; steps: FlowStep[]; takeaway: string }

export const FLOWS: Flow[] = [
  {
    id: "cold", title: "Cold start", question: "What happens on docker compose up with empty volumes?",
    steps: [
      { title: "Infrastructure", text: "Postgres and Kafka start. Kafka's health check is an open port, polled every second for the first two minutes, so it reports healthy within about 14 s.", nodes: ["postgres", "kafka"] },
      { title: "Topics", text: "The kafka-topics job describes the three topics, creates the missing ones in parallel (6 partitions, RF 1, 30 days, delete policy) and exits 0. Both services wait for it.", nodes: ["topicsinit", "t-fills", "t-states", "t-flows"] },
      { title: "Core starts", text: "Core connects to Postgres, Flyway applies V1 and V2, three ingest loops start on virtual threads, and the API listens on 8080. With auto.offset.reset=earliest the new groups will read every topic from the start.", nodes: ["ingest", "api", "postgres"], edges: ["e-core-pg"] },
      { title: "No checkpoint", text: "The connector scans its fills partition backwards for a FillsWatermark with its account key. The topic is empty, so there is none: it will backfill from HYPERLIQUID_BACKFILL_START, the epoch.", nodes: ["tracker", "t-fills"], edges: ["e-checkpoint"] },
      { title: "Stream first", text: "It opens the WebSocket and subscribes to the four feeds before any REST call, and the tracker records when the stream opened. Live messages queue while the backfill runs.", nodes: ["ws", "stream", "loop", "tracker"], edges: ["e-ws"] },
      { title: "Backfill", text: "userFillsByTime from 0, 2,000 a page, each page published and acknowledged before the next. Funding and ledger from the first fill returned. About 14,000 fills in 14 s at 1100 weight a minute.", nodes: ["rest", "backfiller", "ratelimit", "mapper", "publisher", "t-fills", "t-flows"], edges: ["e-rest", "e-pub-fills", "e-pub-flows"] },
      { title: "Gap closed", text: "The last REST request was after the stream opened, so REST and the stream overlap. The watermark moves to that request time less 5 s, and is published on the fills topic after the fills.", nodes: ["tracker", "publisher", "t-fills"], edges: ["e-pub-fills"] },
      { title: "Core catches up", text: "core-fills reads 2,000 records at a time, stores them, reconstructs each touched market under its lock, finds each market's opening, checks the chain, then stores the watermark. The page's progress bar fills as it goes.", nodes: ["ingest", "reconstruct", "gaps", "postgres"], edges: ["e-fills-ingest", "e-core-pg"] },
      { title: "Live", text: "The queued and new WebSocket messages are published. Each live fill moves the watermark to its time less 1 µs. Snapshots every ~5 s start the reported series. First fills at 63 s and the watermark at 86 s after up, on a busy machine.", nodes: ["ws", "stream", "publisher", "t-fills", "t-states", "ingest", "api", "browser"], edges: ["e-ws", "e-pub-fills", "e-pub-states", "e-states-ingest", "e-browser-api"] },
    ],
    takeaway: "Stateless connector, everything recoverable from the topic; stream opened before REST so the two overlap.",
  },
  {
    id: "live", title: "One live fill", question: "Follow a single fill from the exchange to the API.",
    steps: [
      { title: "On the wire", text: "Hyperliquid pushes a userFills message 300 to 450 ms after the trade, usually with 1 or 2 fills, each with tid, coin, px, sz, side, time, startPosition, fee and closedPnl.", nodes: ["ws", "stream"], edges: ["e-ws"] },
      { title: "Mapped", text: "The mapper keeps it if the coin is a perp, sets the margin account (main, or xyz for xyz:TSLA), signs the size (B is +), rounds startPosition to 5 dp, and makes a Fill with id = tid.", nodes: ["mapper"] },
      { title: "Published", text: "KafkaPublisher sends it with key hyperliquid|0x7fda…d1 and waits for acks=all. Only then is the fill's exchange time given to the tracker.", nodes: ["publisher", "t-fills"], edges: ["e-pub-fills"] },
      { title: "Watermark", text: "The gap is closed and the stream is up, so W moves to the fill's time less 1 µs and a FillsWatermark is published behind it on the same partition.", nodes: ["tracker", "publisher", "t-fills"], edges: ["e-pub-fills"] },
      { title: "Stored", text: "core-fills polls it (0.2 s timeout). insertNew stores it; its market is locked; the previous point exists and is after the opening, so the series is extended from this fill's millisecond. The chain is rechecked from the last standalone millisecond. Then the watermark row is upserted with greatest(). Offsets committed.", nodes: ["ingest", "reconstruct", "gaps", "postgres"], edges: ["e-fills-ingest", "e-core-pg"] },
      { title: "Checked", text: "The next snapshot, ~5 s later, has the exchange's szi. Drift at that snapshot's time is 0: MATCH. Had it differed before the watermark it would be a BREAK.", nodes: ["t-states", "ingest", "drift", "postgres"], edges: ["e-states-ingest"] },
      { title: "Served", text: "GET /positions/BTC replays nothing: one backward index scan of position_point, 0.18 ms, with status RECONSTRUCTED and the latest reported size at or before T.", nodes: ["api", "postgres", "browser"], edges: ["e-api-pg", "e-browser-api"] },
    ],
    takeaway: "Publish, then acknowledge, then watermark; store fills, then recompute, then watermark, then commit.",
  },
  {
    id: "wsdrop", title: "WebSocket drops", question: "The connection dies, or goes silent, for a minute. What is lost?",
    steps: [
      { title: "Detected", text: "Either the read fails, or the liveness tracker sees no message (not even a pong) for 30 s. followLive throws StreamClosedException.", nodes: ["ws", "stream", "loop"], down: ["ws"] },
      { title: "Frozen", text: "observeStreamLoss: the tracker forgets when the stream opened, so live fills can no longer move the watermark. W stays at the last good value. Snapshots after W now show PENDING, not BREAK.", nodes: ["tracker", "drift"] },
      { title: "Back off", text: "Wait 1 s, doubling to at most 60 s, then reopen the WebSocket and resubscribe. The tracker records the new open time.", nodes: ["loop", "ws", "stream"], edges: ["e-ws"] },
      { title: "Backfill from W", text: "resumeFrom(W): fills, funding and ledger from the watermark over REST. The minute of missed fills comes back, plus a few seconds of overlap.", nodes: ["rest", "backfiller", "publisher", "t-fills", "t-flows"], edges: ["e-rest", "e-pub-fills", "e-pub-flows"] },
      { title: "Overlap closes the gap", text: "The backfill's last request is after the stream reopened, so the gap is closed again and W moves to that request less 5 s. Live fills move it on.", nodes: ["tracker", "t-fills"], edges: ["e-pub-fills"] },
      { title: "Duplicates absorbed", text: "Fills seen by both REST and the stream share a tid, so the second insert does nothing. The recompute is the same either way.", nodes: ["reconstruct", "postgres"], edges: ["e-core-pg"] },
    ],
    takeaway: "Nothing is lost, as long as the outage is shorter than the API's fill window (4 to 19 hours for this wallet). Account snapshots during the outage are lost for good: the venue keeps none.",
  },
  {
    id: "restart", title: "Connector restart", question: "The connector container is killed and restarted.",
    steps: [
      { title: "No local state", text: "The connector kept nothing on disk. Its only memory is what it published.", nodes: ["loop"], down: ["loop"] },
      { title: "Read the checkpoint", text: "KafkaTopicCheckpointReader hashes the account key with murmur2 to find its partition, then reads backwards from the end in steps of 2,000 until it meets a FillsWatermark for the account.", nodes: ["tracker", "t-fills"], edges: ["e-checkpoint"] },
      { title: "Resume", text: "Open the stream, backfill from the watermark. Measured: found the watermark, backfilled 84 fills, live 6 s after starting.", nodes: ["ws", "rest", "backfiller", "publisher", "t-fills"], edges: ["e-ws", "e-rest", "e-pub-fills"] },
    ],
    takeaway: "The checkpoint lives where the data lives. At 100 wallets the scan becomes a compacted topic with one watermark per account.",
  },
  {
    id: "corecrash", title: "Core crashes mid-batch", question: "Core dies after storing fills but before recomputing positions.",
    steps: [
      { title: "The crash", text: "insertNew has committed the fills. The process dies before the market's recompute transaction, and before the offsets are committed.", nodes: ["ingest", "reconstruct", "postgres"], down: ["reconstruct"] },
      { title: "Redelivery", text: "On restart the group resumes from the last committed offset, so the same batch comes back.", nodes: ["t-fills", "ingest"], edges: ["e-fills-ingest"] },
      { title: "Nothing is new", text: "Every insert hits the primary key. If the recompute started from the earliest new fill, there'd be nothing to recompute and positions would stay stale for ever. That was the original code, and its tests encoded it.", nodes: ["postgres"] },
      { title: "The fix", text: "Recompute from the earliest fill in the batch, new or not. It's idempotent, so any crash point heals on redelivery.", nodes: ["reconstruct", "gaps", "postgres"], edges: ["e-core-pg"] },
    ],
    takeaway: "At-least-once plus idempotent writes only works if every write is idempotent, including the derived ones.",
  },
  {
    id: "poison", title: "A record that can't be stored", question: "One record on fills can never be deserialised or written.",
    steps: [
      { title: "Fails", text: "KafkaIngestLoop catches the failure. A RecordDeserializationException names its partition and offset. Logged once at ERROR with the stack, then a WARN per retry.", nodes: ["ingest"], down: ["ingest"] },
      { title: "Rewind, retry", text: "Seek every assigned partition back to its committed offset, wait 5 s, poll again. Never skipped: skipping would present incomplete positions as complete.", nodes: ["ingest", "t-fills"], edges: ["e-fills-ingest"] },
      { title: "Contained", text: "Only that topic waits. The other two loops, the API and the charts carry on. /health returns 503 naming fills-3@0.", nodes: ["api", "t-states", "t-flows", "browser"], edges: ["e-states-ingest", "e-flows-ingest", "e-browser-api"] },
      { title: "Operator", text: "Stop core, move that one partition's offset past the record with --to-offset, start core. Deliberately manual.", nodes: ["t-fills"] },
    ],
    takeaway: "Weakness: one bad record holds all six partitions of its topic. The cut fix is pausing only that partition, then quarantining it and stopping that account's watermark.",
  },
  {
    id: "two", title: "Two connectors", question: "Run a second connector on the same wallet. What changes downstream?",
    steps: [
      { title: "Start it", text: "docker compose -f compose.yaml -f compose.two-connectors.yaml up -d. CONNECTOR_ID=hyperliquid-2; both share the IP's REST budget at 550 each.", nodes: ["connector2", "loop"], edges: ["e-c2"] },
      { title: "Same events, same keys", text: "Both publish the same fill with the same key, so to the same partition, with the same (venue, account, fill_id).", nodes: ["publisher", "connector2", "t-fills"], edges: ["e-pub-fills", "e-c2"] },
      { title: "Stored once", text: "The second insert does nothing. Test: both stopped for 10 minutes, both resumed from the watermark, every fill published twice and stored once.", nodes: ["ingest", "reconstruct", "postgres"], edges: ["e-fills-ingest", "e-core-pg"] },
      { title: "Two watermarks", text: "Each connector's watermark follows its own fills on the partition, so whichever is later is safe. Core keeps the greatest.", nodes: ["tracker", "postgres"] },
    ],
    takeaway: "Downstream changes nothing: identity is in the event, not in who sent it.",
  },
  {
    id: "late", title: "A late fill", question: "A fill from 10 minutes ago arrives now.",
    steps: [
      { title: "Stored as it was", text: "Inserted with its original exchange_time and a new ingested_at.", nodes: ["ingest", "postgres"], edges: ["e-fills-ingest"] },
      { title: "Recompute from its millisecond", text: "from = its exchange time, earlier than stored points. If that is after the opening, extend: replay from the previous point and replaceFrom(from). If before the opening, rebuild the whole market and find the opening again.", nodes: ["reconstruct", "postgres"], edges: ["e-core-pg"] },
      { title: "Gap explained", text: "The chain is rechecked, so the gap it filled disappears (gaps are replaced, not appended). The INCOMPLETE status after it goes back to RECONSTRUCTED.", nodes: ["gaps"] },
      { title: "History changes", text: "Drift is computed at read time, so a past BREAK becomes a MATCH. The system answers 'what was the position at T', not 'what did we believe at T yesterday'.", nodes: ["drift", "api", "browser"], edges: ["e-browser-api"] },
    ],
    takeaway: "Question 5: inputs are insert-only with ingested_at, so 'as believed at D' is a replay of fills with ingested_at ≤ D. Not built.",
  },
  {
    id: "kafkadown", title: "Kafka goes down", question: "Kafka stops for 25 s and its container is recreated.",
    steps: [
      { title: "Connector", text: "Publishing fails, so the connector reconnects with backoff. The watermark doesn't move: nothing unacknowledged is claimed.", nodes: ["publisher", "loop"], down: ["kafka", "t-fills", "t-states", "t-flows"] },
      { title: "Core notices", text: "The Kafka client doesn't throw; polls just come back empty. After an empty poll core asks the broker for metadata with a 5 s timeout, fails, and /health turns 503 within 4 s.", nodes: ["ingest", "api"], down: ["kafka"] },
      { title: "Recreated", text: "up --force-recreate kafka: logs are on the volume (KAFKA_LOG_DIRS), so topics, messages and committed offsets are all still there.", nodes: ["kafka", "t-fills", "t-states", "t-flows"] },
      { title: "Recovered", text: "Core resumes from its committed offsets; the connector backfills from the watermark. /health 200 again 8 s after Kafka restarted. No fill lost.", nodes: ["ingest", "backfiller", "publisher"], edges: ["e-pub-fills", "e-fills-ingest"] },
    ],
    takeaway: "This drill once passed with Kafka writing to /tmp in the container, because stop/start kept the container. Recreate it to test durability.",
  },
  {
    id: "pgdown", title: "Postgres goes down", question: "Postgres stops for a minute.",
    steps: [
      { title: "API fails fast", text: "Hikari's connection timeout is 3 s, so requests get 503 'Database unavailable' rather than hanging. /health is 503 within 3 s.", nodes: ["api", "browser"], down: ["postgres"] },
      { title: "Ingest waits", text: "Each loop's batch fails, rewinds to its committed offsets and retries every 5 s. Nothing is committed, so nothing is skipped. Kafka keeps buffering.", nodes: ["ingest", "t-fills", "t-states", "t-flows"], down: ["postgres"] },
      { title: "Back", text: "Ingest resumed 11 s after Postgres returned and caught up from Kafka. The connector never noticed.", nodes: ["ingest", "postgres", "reconstruct"], edges: ["e-core-pg"] },
    ],
    takeaway: "Kafka is the buffer that decouples the venue from storage.",
  },
  {
    id: "replay", title: "Rebuild from Kafka", question: "Wipe the derived tables (or all of Postgres). How do you get it back?",
    steps: [
      { title: "Stop core, rewind", text: "Reset each group (core-fills, core-account-states, core-cash-flows) to the earliest offset.", nodes: ["t-fills", "t-states", "t-flows"] },
      { title: "Read everything again", text: "Raw inserts all conflict (or are fresh after a wipe). Each market is rebuilt and opened again, every gap rechecked.", nodes: ["ingest", "reconstruct", "gaps", "postgres"], edges: ["e-fills-ingest", "e-states-ingest", "e-flows-ingest", "e-core-pg"] },
      { title: "Identical", text: "fill, position_point, position_opening and gap were identical afterwards.", nodes: ["postgres"] },
    ],
    takeaway: "Derived state is a pure function of raw events. With Kafka gone as well, only the API's window comes back.",
  },
];
