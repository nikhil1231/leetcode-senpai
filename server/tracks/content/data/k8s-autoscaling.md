---
id: k8s-autoscaling
category: k8s
skill: k8s
title: Resources, scheduling and autoscaling data workloads
minutes: 18
summary: Data workloads break Kubernetes' defaults. JVMs and RocksDB use memory outside the heap, so containers get OOMKilled with a healthy heap. Placement needs affinity, topology spread and taints so brokers and jobs land on the right nodes. Consumers should scale on lag, not CPU, which KEDA makes easy, and never past the partition count. Cluster Autoscaler or Karpenter adds nodes, spot instances make Spark executors cheap if shuffle data survives losing them, and Flink has its own autoscaler.
objectives:
  - Size requests and limits for JVM, RocksDB and Python workloads and explain OOMKilled
  - Place pods with affinity, anti-affinity, topology spread, taints and priority
  - Autoscale consumers on lag with KEDA, within the partition count
  - Use node autoscaling and spot instances safely for Spark and Flink
sources:
  - ['Kubernetes documentation: Resource management for pods and containers', 'https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/']
  - ['KEDA documentation: Apache Kafka scaler', 'https://keda.sh/docs/latest/scalers/apache-kafka/']
  - ['Apache Flink Kubernetes Operator documentation: Autoscaler', 'https://nightlies.apache.org/flink/flink-kubernetes-operator-docs-stable/docs/custom-resource/autoscaler/']
  - ['Apache Spark documentation: Running on Kubernetes', 'https://spark.apache.org/docs/latest/running-on-kubernetes.html']
---

> [!story] CPU at 30%, lag at five million
> Ripple's ledger consumers ran on Kubernetes with a HorizontalPodAutoscaler targeting 60% CPU. During a payments surge, lag grew to five million records and the HPA didn't add a single pod. The consumers spent their time waiting for Postgres writes, so CPU sat around 30% while the backlog piled up. When someone scaled by hand to 40 pods, 16 of them sat idle: the topic had 24 partitions.

This builds on the Fundamentals lesson on containers and Kubernetes, which covers requests, limits and QoS classes.

## Memory that isn't the heap

A container's memory **limit** is enforced by the kernel: exceed it and the process is **OOMKilled** (exit code 137), with no Java exception and no heap dump. For JVM workloads the heap is only part of the process's memory:

- **Heap** (`-Xmx`, or `-XX:MaxRAMPercentage`).
- **Metaspace, thread stacks, code cache, GC structures.**
- **Direct buffers**: Kafka brokers and Netty use these heavily.
- **Native memory**: RocksDB in Flink and Kafka Streams lives outside the JVM entirely.
- **Page cache**: Kafka relies on it for reads; it's counted in the cgroup but reclaimable.

Rules of thumb: set the heap to around 50–70% of the limit and leave the rest; for Flink, configure `taskmanager.memory.process.size` to the container size and let Flink divide it (its managed memory feeds RocksDB, bounded); for Spark, `spark.executor.memoryOverhead` (and `memoryOverheadFactor`, higher for PySpark) covers off-heap and Python workers. Set memory **requests equal to limits** for these workloads, so they're never the first evicted under node pressure.

CPU limits are different: exceeding one **throttles** the container instead of killing it. Throttled JVMs show long GC pauses and missed heartbeats. Many teams set CPU requests and no CPU limits for data workloads.

## Placing pods

- **Node affinity** and **node selectors**: brokers on storage-optimised nodes, Spark executors on spot nodes.
- **Pod anti-affinity** or **topology spread constraints**: no two brokers on the same node, and spread evenly across zones (`topologyKey: topology.kubernetes.io/zone`).
- **Taints and tolerations**: taint the Kafka node pool so only pods that tolerate it run there; keep noisy batch jobs off.
- **PriorityClasses**: let a streaming job preempt batch executors when capacity is short, not the other way round.

## Scaling consumers on lag

The **HorizontalPodAutoscaler** scales on CPU and memory by default. For a consumer, CPU is the wrong signal: an I/O-bound consumer can be hopelessly behind at 30% CPU, and a CPU-bound one can be busy while lag is zero.

**KEDA** (Kubernetes Event-driven Autoscaling) feeds external metrics into an HPA. Its Kafka scaler reads the consumer group's lag and sets replicas to about lag ÷ `lagThreshold`, capped by `maxReplicaCount`, and can scale to zero when there's nothing to do. Two rules:

- **Cap at the partition count.** Replicas beyond it get no partitions (the scaler does this by default with `allowIdleConsumers: false`).
- **Expect rebalances.** Each scale event rebalances the group; with cooperative rebalancing and a stabilisation window it's tolerable, but don't let replicas flap.

```sim
name: lagscale
title: Autoscale consumers through a surge
intro: 'Consumers each handle 1,500 records/s. Traffic quadruples for 30 minutes. Choose what the autoscaler watches, whether the consumers are I/O-bound, the partition count and the replica cap, and watch lag and replicas.'
challenges:
  - {text: 'Scale on CPU with I/O-bound consumers and watch lag pass a million while replicas stay flat', metric: maxLag, op: '>', value: 1000000, and: [{metric: lag, op: '==', value: 0}, {metric: io, op: '==', value: 1}]}
  - {text: 'Scale on lag and keep the worst lag under 2 million', metric: maxLag, op: '<', value: 2000000, and: [{metric: lag, op: '==', value: 1}]}
  - {text: 'See replicas pass the partition count and sit idle', metric: idle, op: '>', value: 0}
takeaway: |
  Scale consumers on the backlog, not on CPU, and cap them at the partition count. More partitions are what let you scale further, and they have to be planned in advance.
```

## Adding nodes, and spot

Pod autoscaling needs nodes to put pods on. **Cluster Autoscaler** adds nodes from predefined node groups when pods are Pending; **Karpenter** chooses instance types to fit the pending pods directly, and consolidates by replacing underused nodes. Both remove nodes, which is a voluntary disruption that PDBs constrain.

**Spot instances** cost 60–90% less and can be reclaimed with two minutes' notice. Good for stateless and restartable work, with care:

- **Spark executors** on spot, the **driver** on on-demand (losing the driver loses the job). Losing an executor loses its shuffle files, so later stages recompute them. Spark's **decommissioning** (`spark.decommission.enabled`) migrates shuffle and cached blocks off a node when it gets the notice, and **shuffle tracking** keeps dynamic allocation from removing executors whose shuffle data is still needed.
- **Flink TaskManagers** on spot restart the job from its last checkpoint on each loss; fine for some jobs, painful for big state. JobManager on-demand.
- **Kafka brokers** on on-demand. Losing brokers repeatedly means constant re-replication.

## Flink's own autoscaler

The Flink Kubernetes Operator's **autoscaler** looks at each operator's busy time and the source backlog, computes the parallelism each vertex needs to keep up with the target utilisation, and redeploys the job with per-vertex parallelism (a restart from the latest checkpoint or savepoint). It scales the bottleneck, not the whole job, which an HPA on TaskManager CPU can't do.

```predict
prompt: A Flink job has an HPA on TaskManager CPU. The sink is the bottleneck, waiting on database writes; TaskManager CPU is 25%. What does the HPA do, and what would the Flink autoscaler do?
choices:
  - The HPA does nothing; the Flink autoscaler raises the sink's parallelism
  - Both add TaskManagers, because lag is growing
  - The HPA removes TaskManagers because CPU is low; the Flink autoscaler does the same
  - Neither, because sinks can't be scaled
answer: 0
reveal: |
  CPU says nothing about an I/O-bound bottleneck, and the HPA might even scale down. The Flink autoscaler works from busy time and backlog per operator, so it raises the sink's parallelism, within what the database can take.
```

```calc
title: Replicas KEDA asks for
prompt: KEDA's Kafka scaler has lagThreshold 50,000. The group's total lag is 1.8 million records and the topic has 24 partitions. How many replicas does it request?
answer: 24
unit: replicas
range: [24, 24]
steps: |
  1,800,000 / 50,000 = **36** replicas by lag. With idle consumers not allowed, it's capped at the partition count: **24**. Further scaling needs more partitions, planned ahead because adding them remaps keys.
```

```sort
prompt: Which tool or setting fixes each problem?
buckets: ['Raise memory overhead', 'KEDA lag scaler', 'Topology spread constraints', 'Spark decommissioning']
items:
  - {text: 'A Flink TaskManager is OOMKilled while its heap is only 60% used', bucket: 0, why: 'RocksDB and native memory are outside the heap.'}
  - {text: 'Consumers at 30% CPU fall millions of records behind', bucket: 1, why: 'Scale on the backlog.'}
  - {text: 'All three brokers ended up on nodes in one zone', bucket: 2, why: 'Spread across topology.kubernetes.io/zone.'}
  - {text: 'Losing spot executors makes later stages recompute shuffle data', bucket: 3, why: 'Blocks migrate before the node goes.'}
```

```bug
title: Ledger consumer deployment
prompt: Which lines cause OOMKills, missed scaling or wasted pods?
lang: yaml
code: |
  resources:
    requests: {cpu: "1", memory: 2Gi}
    limits: {cpu: "1", memory: 2Gi}
  env: [{name: JAVA_OPTS, value: "-Xmx2g"}]
  ---
  kind: HorizontalPodAutoscaler
  spec:
    minReplicas: 4
    maxReplicas: 60                     # topic has 24 partitions
    metrics: [{type: Resource, resource: {name: cpu, target: {type: Utilization, averageUtilization: 60}}}]
bug: [4, 9, 10]
explain: |
  **Line 4** gives the heap the whole 2 GiB limit, leaving nothing for metaspace, threads and buffers, so the container is OOMKilled. **Line 9** allows 60 replicas for 24 partitions: 36 would sit idle. **Line 10** scales on CPU, which stays low for an I/O-bound consumer while lag grows. The CPU limit on line 3 is also worth removing, since throttling causes missed heartbeats.
fix: |
  resources:
    requests: {cpu: "1", memory: 2Gi}
    limits: {memory: 2Gi}
  env: [{name: JAVA_OPTS, value: "-XX:MaxRAMPercentage=65"}]
  ---
  kind: ScaledObject                      # KEDA
  spec:
    minReplicaCount: 4
    maxReplicaCount: 24
    triggers: [{type: kafka, metadata: {topic: payments, consumerGroup: ledger, lagThreshold: "50000"}}]
```

```faded
title: Fill in the resource facts
prompt: Fill each gap from memory.
text: |
  Exceeding a memory limit gets the container [[OOMKilled|throttled|evicted gracefully]]; exceeding a CPU limit gets it [[throttled|OOMKilled|restarted]].
  RocksDB state lives in [[native memory|the JVM heap|the page cache only]].
  KEDA's Kafka scaler sets replicas from the consumer group's [[lag|CPU|partition count]], capped by the partition count.
  On spot nodes, keep the Spark [[driver|executors|shuffle service]] on on-demand capacity.
explain: How limits are enforced, where state memory lives, lag-based scaling and spot placement come up in every data-platform interview.
```

```recall
prompt: An interviewer asks, "How would you run and autoscale Kafka consumers and Spark jobs on Kubernetes cost-effectively?"
points:
  - Size memory for heap plus off-heap (JVM overhead, direct buffers, RocksDB, Python workers); requests equal limits for memory; be careful with CPU limits
  - Scale consumers on lag with KEDA, capped at the partition count, with stabilisation to avoid rebalance storms
  - Node autoscaling with Cluster Autoscaler or Karpenter; spread and taints to keep workloads in the right places
  - Spark executors on spot with decommissioning and shuffle tracking, driver and brokers on on-demand; Flink scaled by its own autoscaler
model: |
  For memory, I'd size containers for the whole process: heap at about two thirds of the limit, the rest for metaspace, buffers and native memory, with Flink's process size and Spark's memory overhead set so RocksDB and Python workers fit, and memory requests equal to limits. I'd avoid tight CPU limits because throttling causes GC pauses and missed heartbeats. Consumers scale with KEDA on consumer group lag rather than CPU, capped at the partition count, with a stabilisation window so the group doesn't rebalance constantly. Karpenter adds nodes to fit pending pods. Spark executors run on spot with decommissioning and shuffle tracking so a reclaimed node doesn't throw away shuffle data, while drivers, brokers and Flink JobManagers stay on on-demand. Flink jobs use the operator's autoscaler, which scales the bottleneck operator rather than the whole job.
```

```interview
say: |
  "The HPA never fired because the consumers wait on Postgres, so CPU stays low while lag grows. I'd replace it with a KEDA ScaledObject on the ledger group's lag, with a threshold sized so each pod can clear its share within a few minutes, and maxReplicaCount set to the 24 partitions. If we need more headroom than that, the topic needs more partitions, which we'd plan as a migration. I'd also fix the memory: the heap was set to the full limit, which is why pods were OOMKilled, so it goes to 65% with no CPU limit. And the consumers use cooperative rebalancing so each scale event only moves a few partitions."
followups:
  - q: Why not scale to 60 replicas anyway, in case partitions are added later?
    a: The extra pods sit idle, cost money, and still join the group, adding rebalance churn. Raise the cap when partitions are added.
  - q: What happens when a spot node with Spark executors is reclaimed?
    a: Without decommissioning, its shuffle files are lost and the stages that produced them rerun. With decommissioning, Spark migrates shuffle and cache blocks to other executors during the two-minute notice.
  - q: Why can an HPA on CPU be harmful for Flink?
    a: Adding TaskManagers doesn't change job parallelism by itself, and CPU doesn't show I/O bottlenecks. The Flink autoscaler changes per-operator parallelism based on busy time and backlog.
weak: |
  "Use an HPA on CPU." Doesn't know about off-heap memory, lag-based scaling or the partition cap.
strong: |
  Off-heap memory and OOMKilled, CPU throttling, placement controls, KEDA on lag within partitions, node autoscaling and spot with decommissioning, and Flink's per-operator autoscaler.
```

```questions
- kind: check
  prompt: A Flink TaskManager is OOMKilled although the JVM heap is only 60% used. What's the likely cause?
  choices:
    - text: Native memory, like RocksDB and direct buffers, passed the limit
      correct: true
    - text: A memory leak in the heap that the garbage collector missed
      why: The heap wasn't full.
    - text: The CPU limit was too low, so the kernel killed the throttled process
      why: CPU limits throttle; they don't kill.
  explanation: The cgroup limit counts the whole process.
- kind: check
  prompt: Why is CPU a poor autoscaling signal for Kafka consumers that write to a database?
  choices:
    - text: They mostly wait on I/O, so CPU stays low as lag grows
      correct: true
    - text: Kafka consumers don't use CPU, as the broker does the work
      why: They do; it just doesn't track the backlog.
    - text: The HPA can't read CPU from consumer pods without a metrics adapter
      why: CPU is the HPA's default metric.
  explanation: Scale on what you care about: the backlog.
- kind: check
  prompt: KEDA's lag-based calculation asks for 40 replicas, and the topic has 24 partitions. What should happen?
  choices:
    - text: Replicas are capped at 24, since extras would sit idle
      correct: true
    - text: 40 replicas run, and the extra 16 share partitions with the others
      why: Each partition has one owner per group.
    - text: KEDA adds 16 partitions to the topic so every replica has work
      why: KEDA scales workloads, not topics.
  explanation: Partitions cap consumer parallelism.
- kind: fire
  prompt: What happens when a container exceeds its CPU limit?
  choices:
    - text: It's throttled
      correct: true
    - text: It's OOMKilled
      why: That's memory.
    - text: It's evicted from the node
      why: Eviction is about node pressure on memory or disk.
  explanation: Throttling shows up as latency and long pauses.
- kind: fire
  prompt: Which Spark component should not run on spot instances?
  choices:
    - text: The driver
      correct: true
    - text: Executors
      why: They're the usual spot candidates, with decommissioning.
    - text: Neither; both are safe on spot
      why: Losing the driver loses the whole application.
  explanation: Executors are replaceable; the driver isn't.
- kind: fire
  prompt: What does the Flink Kubernetes Operator's autoscaler change?
  choices:
    - text: Each operator's parallelism, from busy time and backlog
      correct: true
    - text: The number of Kafka partitions the job's source reads
      why: It scales the job, not the topic.
    - text: TaskManager CPU limits, raised when the job is busy
      why: It changes parallelism; resources follow.
  explanation: It scales the bottleneck operator.
```
