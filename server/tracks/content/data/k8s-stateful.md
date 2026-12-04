---
id: k8s-stateful
category: k8s
skill: k8s
title: Stateful workloads, storage and operators
minutes: 18
summary: Kafka brokers, ZooKeeper-free controller quorums, databases and Flink's local state need stable identities and disks that outlive pods. StatefulSets give each pod an ordinal name and its own PersistentVolumeClaim. Cloud block volumes are zonal, which ties a pod to a zone and needs WaitForFirstConsumer binding. PodDisruptionBudgets stop maintenance from taking out a quorum. Operators such as Strimzi, the Flink Kubernetes Operator and the Spark Operator encode how to run each system safely.
objectives:
  - Explain what a StatefulSet guarantees compared with a Deployment
  - Describe PersistentVolumes, claims, StorageClasses and zonal binding
  - Protect quorums with PodDisruptionBudgets and plan for node and zone failures
  - Explain what operators do for Kafka, Flink and Spark on Kubernetes
sources:
  - ['Kubernetes documentation: StatefulSets', 'https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/']
  - ['Kubernetes documentation: Storage classes (volume binding mode)', 'https://kubernetes.io/docs/concepts/storage/storage-classes/']
  - ['Kubernetes documentation: Pod disruption budgets', 'https://kubernetes.io/docs/concepts/workloads/pods/disruptions/']
  - ['Strimzi documentation: Deploying and managing', 'https://strimzi.io/docs/operators/latest/deploying']
---

> [!story] Pending in the wrong zone
> Ripple's first Kafka-on-Kubernetes cluster used a StatefulSet with EBS volumes. When zone B had an outage, `kafka-1` was rescheduled, and sat `Pending` for two hours. Its volume lived in zone B, and an EBS volume can only attach to a node in its own zone. The cluster had nodes in A and C with plenty of room; none could mount the disk. With replication factor 3 across zones, Kafka kept working, but it was under-replicated for the whole outage.

## Deployment or StatefulSet

A **Deployment** treats pods as interchangeable: random names, any order, and a replacement is a new pod with a new name. Fine for stateless services.

A **StatefulSet** gives each pod:

- A **stable ordinal name**: `kafka-0`, `kafka-1`, `kafka-2`, and with a headless Service a stable DNS name.
- Its **own PersistentVolumeClaim** from `volumeClaimTemplates`: `data-kafka-0` and so on. A replaced `kafka-1` reattaches `data-kafka-1`.
- **Ordered** creation and termination by default (`podManagementPolicy: OrderedReady`): `kafka-0` before `kafka-1`; scale-down removes the highest ordinal first. `Parallel` is common for Kafka, which doesn't need the ordering.
- Claims are **kept** when pods are deleted or scaled down, unless `persistentVolumeClaimRetentionPolicy` says otherwise, so data isn't lost by scaling.

Rolling updates go from the highest ordinal down, one pod at a time; `partition` in the update strategy lets you canary on the top ordinals.

## Volumes, claims and zones

A **PersistentVolumeClaim (PVC)** asks for storage of a size and class; a **PersistentVolume (PV)** is the actual disk; a **StorageClass** says how to provision it (gp3, io2, pd-ssd, with IOPS and throughput settings) through the cloud's CSI driver.

Cloud block volumes (EBS, Persistent Disk, Azure Disk) live in **one zone**. Two consequences:

- Use **`volumeBindingMode: WaitForFirstConsumer`**, so the volume is created in the zone where the scheduler places the pod, not in a random zone first (which can make the pod unschedulable).
- A pod whose volume is in a failed zone can't move. The system above it has to tolerate the loss: Kafka with replicas across zones, databases with replicas in other zones.

Local NVMe (`local` volumes, or instance stores) is faster and cheaper per IOPS, but its data dies with the node. Systems that replicate themselves, like Kafka, can use it if they can re-replicate a lost broker quickly.

**emptyDir** is scratch space that lives and dies with the pod: right for Spark shuffle files and caches, wrong for anything you need after a restart.

```sim
name: statefulset
title: Run three Kafka brokers as a Deployment or a StatefulSet
intro: 'Three brokers, one per zone. Choose the workload type and the storage, then delete a pod, lose a zone, or scale down and up, and see what each broker comes back with.'
challenges:
  - {text: 'Delete a broker and see it come back with an empty disk', metric: empty, op: '>', value: 0, and: [{metric: steps, op: '>=', value: 1}]}
  - {text: 'Lose a zone and see a broker stuck Pending because of its zonal disk', metric: pending, op: '>', value: 0, and: [{metric: pvc, op: '==', value: 1}]}
  - {text: 'Replace a broker so it returns with its own name and its own data', metric: empty, op: '==', value: 0, and: [{metric: sts, op: '==', value: 1}, {metric: pvc, op: '==', value: 1}, {metric: pending, op: '==', value: 0}, {metric: steps, op: '>=', value: 1}]}
takeaway: |
  A StatefulSet with volume claim templates gives each broker its name and its disk back. Zonal disks tie a pod to its zone, so a zone outage leaves it Pending, and the system's own replication across zones has to cover that time.
```

## Disruptions and quorums

Kubernetes distinguishes **involuntary** disruptions (a node crashes) from **voluntary** ones (a node is drained for an upgrade, the cluster autoscaler removes a node). A **PodDisruptionBudget (PDB)** limits voluntary ones: `maxUnavailable: 1` on Kafka brokers means a drain waits until the previous broker is back before evicting the next.

For a three-node controller quorum, `maxUnavailable: 1` keeps two of three up, which keeps a majority. Pair it with **topology spread constraints** or anti-affinity so the three pods are in three zones, and make sure readiness means "caught up", not just "process started", or the PDB counts a broker as available while it's still re-replicating. Strimzi waits for partitions to be fully in sync before rolling the next broker for this reason.

```predict
prompt: A node pool upgrade drains nodes one by one. Kafka brokers run with min.insync.replicas=2, replication factor 3, and no PodDisruptionBudget. Two broker pods happen to be on nodes drained within a minute of each other. What happens to producers using acks=all?
choices:
  - Partitions with replicas on both brokers drop below min ISR and reject writes
  - Nothing, because Kubernetes never evicts two pods of a StatefulSet at the same time
  - Writes continue with one replica, and catch up afterwards
  - The upgrade pauses automatically when Kafka is under-replicated
answer: 0
reveal: |
  Without a PDB, nothing stops two evictions close together. Partitions with replicas on both brokers have one in-sync replica, below min.insync.replicas, so acks=all writes fail. A PDB with maxUnavailable: 1, plus readiness that reflects replication, makes drains wait.
```

## Operators

An **operator** is a controller with a custom resource that encodes how to run a particular system: you declare `kind: Kafka` with `replicas: 3`, and it creates the StatefulSets or pods, Services, listeners, certificates, and handles rolling restarts, upgrades and scaling in the order that system needs.

- **Strimzi** for Kafka: `Kafka`, `KafkaNodePool`, `KafkaTopic` and `KafkaUser` resources, Cruise Control integration, rolling broker restarts that wait for partitions to be in sync.
- **Flink Kubernetes Operator**: `FlinkDeployment` and `FlinkSessionJob`. It runs jobs in application mode, upgrades them by taking a savepoint and restarting from it, and includes an autoscaler.
- **Spark on Kubernetes**: `spark-submit --master k8s://` starts a driver pod that creates executor pods; the Kubeflow Spark Operator adds a `SparkApplication` resource for scheduled and declarative jobs.

Operators make the right thing the default, but they run privileged controllers in your cluster; pin versions and read their upgrade notes.

```calc
title: Disk per broker
prompt: A cluster keeps 72 TB of data in total (all replicas included) across 9 brokers. You provision disks to be at most 70% full. How many TB should each broker's PVC be (round up to a whole TB)?
answer: 12
unit: TB
range: [12, 12]
steps: |
  Per broker: 72 / 9 = **8 TB** of data.

  At 70% full: 8 / 0.7 = 11.4, so **12 TB** per broker. Losing a broker moves its share onto the other eight for re-replication, which is another reason to keep headroom.
```

```sort
prompt: Which Kubernetes feature handles each need?
buckets: ['StatefulSet', 'WaitForFirstConsumer', 'PodDisruptionBudget', 'emptyDir']
items:
  - {text: 'kafka-2 must come back as kafka-2 with its own disk', bucket: 0, why: 'Stable names and per-pod claims.'}
  - {text: 'A new volume must be created in the zone where its pod is scheduled', bucket: 1, why: 'Binding waits for the scheduler''s choice.'}
  - {text: 'A node drain must not take two controller quorum members down at once', bucket: 2, why: 'It limits voluntary evictions.'}
  - {text: 'Spark executors need scratch space for shuffle files', bucket: 3, why: 'Data that lives and dies with the pod.'}
```

```bug
title: A Kafka StatefulSet and its storage
prompt: Which lines lose data on reschedule, strand pods in the wrong zone, or let maintenance break the quorum?
lang: yaml
code: |
  kind: StorageClass
  provisioner: ebs.csi.aws.com
  volumeBindingMode: Immediate
  ---
  kind: StatefulSet
  spec:
    replicas: 3
    template:
      spec:
        volumes: [{name: data, emptyDir: {}}]
  # no PodDisruptionBudget
bug: [3, 10, 11]
explain: |
  **Line 3**: `Immediate` creates the volume before the pod is scheduled, possibly in a zone the pod can't run in. **Line 10** stores broker data in emptyDir, which is deleted with the pod; every restart re-replicates everything. **Line 11**: with no PDB, a node drain can evict several brokers at once.
fix: |
  kind: StorageClass
  provisioner: ebs.csi.aws.com
  volumeBindingMode: WaitForFirstConsumer
  ---
  kind: StatefulSet
  spec:
    replicas: 3
    volumeClaimTemplates: [{metadata: {name: data}, spec: {storageClassName: gp3-kafka, resources: {requests: {storage: 12Ti}}}}]
  ---
  kind: PodDisruptionBudget
  spec: {maxUnavailable: 1, selector: {matchLabels: {app: kafka}}}
```

```faded
title: Fill in the stateful facts
prompt: Fill each gap from memory.
text: |
  A StatefulSet scaled down removes the [[highest|lowest|oldest]] ordinal first and [[keeps|deletes|snapshots]] its claim.
  Cloud block volumes are [[zonal|regional|global]], so a pod can only run where its disk is.
  [[WaitForFirstConsumer|Immediate|Retain]] binding creates the volume in the pod's zone.
  A PodDisruptionBudget limits [[voluntary|involuntary|all]] disruptions such as drains.
explain: Ordinals and retained claims, zonal disks, binding mode and what PDBs cover are the stateful basics.
```

```recall
prompt: An interviewer asks, "What do you need to run Kafka safely on Kubernetes?"
points:
  - A StatefulSet (usually via Strimzi) for stable broker names and per-broker PVCs, with a headless Service for DNS
  - Zonal block storage with WaitForFirstConsumer, replicas spread across zones, and replication covering a zone that can't reschedule
  - PodDisruptionBudgets with maxUnavailable 1 and readiness that reflects being in sync, so drains and upgrades roll one broker at a time
  - An operator for rolling restarts, upgrades, listeners and certificates; enough disk headroom for re-replication
model: |
  Brokers need stable identities and their own disks, so they run as a StatefulSet, or through Strimzi which manages node pools for you, with a headless Service for per-broker DNS and a volume claim per broker on a StorageClass with WaitForFirstConsumer binding. Block volumes are zonal, so I'd spread brokers across three zones with topology spread constraints and rely on Kafka's replication across zones, because a broker in a failed zone can't move. A PodDisruptionBudget of maxUnavailable 1 stops drains taking two brokers at once, and the operator waits for partitions to be in sync before rolling the next one. Disks are sized with headroom, and listeners, TLS and users come from the operator's resources rather than hand-written config.
```

```interview
say: |
  "I'd run Kafka with Strimzi rather than a hand-written StatefulSet: it gives each broker a stable name and its own gp3 volume, rolls restarts one broker at a time waiting for in-sync replicas, and manages listeners and certificates. Brokers are spread across three zones with topology spread constraints, and topics use replication factor 3 with min ISR 2, so losing a zone leaves two copies and writes continue. The StorageClass uses WaitForFirstConsumer so volumes land in the right zone. A broker whose zone fails will sit Pending until the zone returns, and that's acceptable because replication covers it. A PDB with maxUnavailable 1 protects against node pool upgrades."
followups:
  - q: Would you use local NVMe instead of EBS?
    a: For high-throughput clusters, possibly: it's faster and cheaper per IOPS, and Kafka re-replicates a lost broker. But node loss means copying its whole share over the network, so it needs headroom and fast networking.
  - q: What happens to the PVC when you scale the StatefulSet down?
    a: It's kept by default. Scaling back up reattaches it, and the broker comes back with its data. Delete it deliberately once you've reassigned the partitions.
  - q: What does the Flink operator do on an upgrade?
    a: Takes a savepoint, stops the job, deploys the new version and restores from the savepoint.
weak: |
  "Use a Deployment with a volume." No zone awareness, no PDB, no operator.
strong: |
  StatefulSets and claims, zonal volumes and binding, spreading and replication across zones, PDBs with meaningful readiness, and operators for the day-two work.
```

```questions
- kind: check
  prompt: What does a StatefulSet give each pod that a Deployment doesn't?
  choices:
    - text: A stable name and its own PersistentVolumeClaim, kept on replacement
      correct: true
    - text: A guaranteed node that it always runs on, chosen when it's created
      why: Pods can move between nodes (within their volume's zone).
    - text: Automatic replication of its data to the other pods in the set
      why: Kubernetes doesn't replicate application data.
  explanation: Identity and storage follow the ordinal.
- kind: check
  prompt: Why might a StatefulSet pod stay Pending after its zone fails?
  choices:
    - text: Its volume is a zonal disk that can only attach in the failed zone
      correct: true
    - text: StatefulSets can't reschedule pods to a new node without an operator
      why: They can, within the volume's constraints.
    - text: The PodDisruptionBudget blocks it from starting until the zone recovers
      why: PDBs only limit voluntary evictions.
  explanation: Zonal disks pin pods to zones.
- kind: check
  prompt: Why use WaitForFirstConsumer volume binding?
  choices:
    - text: So the volume is created in the pod's zone
      correct: true
    - text: So the volume is deleted when the pod is, freeing the space
      why: That's the reclaim and retention policy.
    - text: So the pod waits to start until its volume has been formatted
      why: Unrelated.
  explanation: Immediate binding can pick a zone the pod can't use.
- kind: fire
  prompt: What does a PodDisruptionBudget with maxUnavailable 1 protect against?
  choices:
    - text: A drain evicting more than one pod of the set at once
      correct: true
    - text: Node crashes taking out more than one pod of the set at a time
      why: Involuntary disruptions aren't covered.
    - text: Pods of the set using more than one CPU each
      why: That's resource limits.
  explanation: It applies to voluntary evictions.
- kind: fire
  prompt: Where should Spark executors keep shuffle scratch files?
  choices:
    - text: emptyDir or local disk, which dies with the pod
      correct: true
    - text: A PersistentVolumeClaim per executor, kept for the next job
      why: Overkill for scratch data that's discarded.
    - text: The driver's disk, shared with executors over NFS
      why: Executors write their own shuffle files.
  explanation: Scratch space doesn't need to survive the pod.
- kind: fire
  prompt: Which operator runs Kafka on Kubernetes with resources like Kafka and KafkaTopic?
  choices:
    - text: Strimzi
      correct: true
    - text: The Flink Kubernetes Operator
      why: That runs FlinkDeployments.
    - text: KEDA
      why: KEDA scales workloads on event metrics.
  explanation: Strimzi is the CNCF Kafka operator.
```
