// Kafka as compose.yaml, create-topics.sh, KafkaPublisher and KafkaConsumers configure it.
import type { Fact } from "./types";

export interface Topic { name: string; key: string; values: string; group: string; why: string; example: string }

export const TOPICS: Topic[] = [
  {
    name: "fills", key: "venue|account", values: "Fill or FillsWatermark (type field)", group: "core-fills",
    why: "The watermark has to arrive after the fills it covers. One key per account puts both on one partition, and a partition is ordered.",
    example: `key   hyperliquid|0x7fdafde5cfb5465924316eced2d3715494c517d1
value {"type":"fill","venue":"hyperliquid","account":"0x7fda…d1","marginAccount":"xyz",
       "instrument":"xyz:GOOGL","fillId":"1119624585924532","size":-2.883,"price":288.43,
       "fee":-0.000831,"feeCurrency":"USDC","realizedPnl":0.0,"positionBefore":-15300.923,
       "exchangeTime":"2026-12-07T13:48:33.030Z","observedAt":"2026-12-07T13:48:33.430Z",
       "connectorId":"hyperliquid-1"}

value {"type":"fillsWatermark","venue":"hyperliquid","account":"0x7fda…d1",
       "watermark":"2026-12-07T13:48:33.029999Z","observedAt":"…","connectorId":"hyperliquid-1"}`,
  },
  {
    name: "account-states", key: "venue|account|marginAccount", values: "AccountState with its positions", group: "core-account-states",
    why: "Each margin account is its own series. Nothing needs states ordered against fills: drift copes with that through the watermark.",
    example: `key   hyperliquid|0x7fda…d1|xyz
value {"venue":"hyperliquid","account":"0x7fda…d1","marginAccount":"xyz",
       "exchangeTime":"2026-12-07T13:48:33.030Z","accountValue":11398259.7352670003,
       "positions":[{"instrument":"xyz:NVDA","size":-32366.643,"entryPrice":180.1,"unrealizedPnl":12.5}],
       "observedAt":"…","connectorId":"hyperliquid-1"}`,
  },
  {
    name: "cash-flows", key: "venue|account|marginAccount", values: "CashFlow: FUNDING or TRANSFER", group: "core-cash-flows",
    why: "Only the residual uses them, per margin account. Order doesn't matter: the residual sums flows by exchange time.",
    example: `key   hyperliquid|0x7fda…d1|main
value {"venue":"hyperliquid","account":"0x7fda…d1","marginAccount":"main",
       "flowId":"funding|1765112400000|BTC","kind":"FUNDING","amount":-412.77,
       "instrument":"BTC","exchangeTime":"2026-12-07T13:00:00Z","observedAt":"…","connectorId":"hyperliquid-1"}`,
  },
];

export const TOPIC_CONFIG: Fact[] = [
  { k: "Partitions", v: "6 per topic (KAFKA_TOPIC_PARTITIONS). One wallet uses one of them; the rest are room for more accounts and more core instances." },
  { k: "Replication factor", v: "1 (single broker). Production: 3 with min.insync.replicas 2." },
  { k: "cleanup.policy", v: "delete. Not compact: the reported series is history and a replay must see all of it." },
  { k: "retention.ms", v: "2592000000 (30 days). Core can be down for a month and lose nothing." },
  { k: "Created by", v: "kafka/create-topics.sh in the kafka-topics job; exits 1 if a topic's partition count differs" },
  { k: "Auto-create", v: "off on the broker, so a typo in a topic name fails loudly" },
];

export const PRODUCER_CONFIG: Fact[] = [
  { k: "acks", v: "all: the leader waits for every in-sync replica. A constant." },
  { k: "enable.idempotence", v: "true: retries can't duplicate or reorder within a partition. A constant." },
  { k: "linger.ms", v: "20 (HYPERLIQUID_KAFKA_LINGER=PT0.02S)" },
  { k: "compression.type", v: "zstd" },
  { k: "client.id", v: "the connector id, hyperliquid-1" },
  { k: "key / value", v: "StringSerializer / JSON (Jackson), type discriminator on fills" },
  { k: "Send", v: "send all, flush, get() every future; any failure throws and the connector reconnects" },
];

export const CONSUMER_CONFIG: Fact[] = [
  { k: "group.id", v: "core-fills, core-account-states, core-cash-flows: one group per topic so each topic's offsets are independent" },
  { k: "enable.auto.commit", v: "false: commitSync only after the handler stored the batch. A constant." },
  { k: "auto.offset.reset", v: "earliest: a new group (or a reset one) reads the whole topic" },
  { k: "max.poll.records", v: "2000 (CORE_KAFKA_MAX_POLL_RECORDS)" },
  { k: "poll timeout", v: "0.2 s (CORE_KAFKA_POLL_TIMEOUT)" },
  { k: "Retry delay", v: "5 s after a failed batch, then seek back to the committed offsets" },
  { k: "Broker probe", v: "listTopics with a 5 s timeout after an empty poll" },
  { k: "Threads", v: "one consumer per topic, each on its own virtual thread (KafkaConsumer is not thread-safe)" },
];

export const BROKER_CONFIG: Fact[] = [
  { k: "Image", v: "apache/kafka:4.1.2, KRaft (no ZooKeeper)" },
  { k: "KAFKA_PROCESS_ROLES", v: "broker,controller (one node does both)" },
  { k: "KAFKA_CONTROLLER_QUORUM_VOTERS", v: "1@kafka:9093" },
  { k: "KAFKA_LISTENERS", v: "INTERNAL://:9092, EXTERNAL://:29092, CONTROLLER://:9093" },
  { k: "KAFKA_ADVERTISED_LISTENERS", v: "INTERNAL://kafka:9092, EXTERNAL://localhost:29092" },
  { k: "KAFKA_LOG_DIRS", v: "/var/lib/kafka/data, the mounted volume (the missing line that made Kafka not durable)" },
  { k: "KAFKA_AUTO_CREATE_TOPICS_ENABLE", v: "false" },
  { k: "Offsets topic RF", v: "1, transaction state log RF 1, min ISR 1" },
  { k: "KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS", v: "0: core starts consuming at once instead of waiting 3 s" },
  { k: "Health check", v: "nc -z localhost 9092, interval 5 s, start_interval 1 s for 120 s" },
];

export const DELIVERY: { heading: string; items: string[] }[] = [
  { heading: "Connector to Kafka: at least once", items: [
    "A page or live message is published and every future awaited before the connector moves on.",
    "Any failure reconnects and backfills from the watermark, so some events are sent again. Idempotence only covers the producer's own retries.",
    "The watermark is sent after its fills were acknowledged, on the same partition.",
  ] },
  { heading: "Kafka to Postgres: at least once, made effectively once", items: [
    "Offsets are committed after the batch is stored. A crash before the commit redelivers the batch.",
    "Every insert is keyed on the event's identity with on conflict do nothing, so a duplicate is stored once.",
    "Every batch recomputes its markets from its earliest fill, so a crash between storing fills and recomputing heals when the batch comes again.",
    "That is the whole of the exactly-once story: no Kafka transactions, no offsets in Postgres.",
  ] },
  { heading: "Ordering", items: [
    "Kafka orders a partition, not a topic. What the design relies on: an account's watermark arrives after that account's fills.",
    "Nothing relies on fill order: positions are recomputed by exchange time, so a fill arriving late or out of order lands in the right place.",
    "Within a batch, core writes all fills before any watermark.",
  ] },
];

export const KAFKA_QA: { q: string; a: string }[] = [
  { q: "Why Kafka at all, instead of the connector writing to Postgres?", a: "The brief requires it, and it earns its place: the connector stays a pure publisher with no knowledge of storage; 30 days of retention means core can be down, rebuilt or replaced and replay everything; two connectors can publish the same events and core dedupes; and other consumers could read the same topics." },
  { q: "Why is the key not the instrument?", a: "It was venue|account|instrument at first, and the notes claimed it kept one instrument's fills in order. Nothing used that order: positions are recomputed by exchange time. What did need order was the watermark arriving after all of the account's fills, and that needs the account as the key." },
  { q: "Isn't one partition per wallet a hot spot?", a: "For one wallet, 16,000 fills in a few hours is nothing for one partition. With 100 wallets the hash spreads them over the six partitions. A single huge account could be split by margin account, but then the watermark would need to be per margin account too." },
  { q: "What does at-least-once cost you?", a: "Duplicates, which the primary keys absorb, and repeated recompute work, which is idempotent. In exchange there are no transactions across Kafka and Postgres." },
  { q: "Why not Kafka transactions or exactly-once semantics?", a: "Kafka's exactly-once covers read-process-write within Kafka. The sink here is Postgres, so it wouldn't help; the equivalent would be storing offsets in Postgres in the same transaction as the rows. Idempotent writes give the same result more simply. For the two-datacentre question I'd move offsets into Postgres, so a promoted standby knows exactly where to resume." },
  { q: "How does the connector find its watermark on start-up?", a: "KafkaTopicCheckpointReader assigns itself the account's partition (murmur2 of the key mod the partition count, same as the producer), seeks to the end, and reads backwards in steps of 2,000 records until it finds a FillsWatermark with the account's key. No watermark at all means a cold start from HYPERLIQUID_BACKFILL_START. At scale, a compacted topic of one watermark per account replaces the scan." },
  { q: "What happens on a consumer-group rebalance mid-batch?", a: "The partition moves to another consumer, which starts from the last committed offset. The old owner's in-flight batch may still finish writing, but each market's recompute runs under an advisory lock from stored fills, so both produce the same rows, and the old owner's commit is rejected." },
  { q: "How would you see consumer lag?", a: "kafka-consumer-groups.sh --describe --group core-fills shows current offset, log end and lag per partition. In the app, /health names partition@offset when a batch is stuck, and the charts show the watermark's distance from now." },
];

export const KAFKA_COMMANDS: { label: string; text: string }[] = [
  { label: "List topics and their config", text: "docker compose exec kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:9092 --describe" },
  { label: "Consumer lag per partition", text: "docker compose exec kafka /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 --describe --group core-fills" },
  { label: "Read the last few fills with keys", text: "docker compose exec kafka /opt/kafka/bin/kafka-console-consumer.sh --bootstrap-server localhost:9092 --topic fills --property print.key=true --max-messages 5 --offset -5 --partition 0" },
  { label: "Replay everything into core", text: "docker compose stop core\nfor topic in fills account-states cash-flows; do docker compose exec kafka /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 --group core-$topic --topic $topic --reset-offsets --to-earliest --execute; done\ndocker compose start core" },
  { label: "Skip one poison record (fills partition 3, offset 41)", text: "docker compose stop core\ndocker compose exec kafka /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 --group core-fills --topic fills:3 --reset-offsets --to-offset 42 --execute\ndocker compose start core" },
];
