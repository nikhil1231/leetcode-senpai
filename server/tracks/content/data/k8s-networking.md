---
id: k8s-networking
category: k8s
skill: k8s
title: Kubernetes networking for data systems
minutes: 16
summary: Every pod gets its own IP on a flat network provided by a CNI plugin. Services give a stable name and virtual IP in front of changing pods, and kube-proxy or an eBPF dataplane load-balances to the endpoints. Headless Services give each pod of a StatefulSet its own DNS name, which is what Kafka brokers and database replicas need. Ingress and the Gateway API route HTTP from outside; Kafka clients outside the cluster need a route to every broker, configured through advertised listeners. NetworkPolicies restrict who can talk to whom.
objectives:
  - Explain pod networking, CNI, and how a Service routes to pods
  - Choose between ClusterIP, headless, NodePort and LoadBalancer Services, Ingress and the Gateway API
  - Explain why Kafka needs per-broker addresses and how advertised.listeners provides them
  - Restrict traffic with NetworkPolicies and debug DNS and connectivity
sources:
  - ['Kubernetes documentation: Services, load balancing and networking', 'https://kubernetes.io/docs/concepts/services-networking/']
  - ['Kubernetes documentation: DNS for Services and Pods', 'https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/']
  - ['Strimzi documentation: Accessing Kafka from outside the cluster', 'https://strimzi.io/docs/operators/latest/deploying#assembly-accessing-kafka-outside-cluster-str']
  - ['Confluent blog: Kafka listeners explained', 'https://www.confluent.io/blog/kafka-listeners-explained/']
---

> [!story] Connected, then timed out
> Ripple moved its Kafka cluster onto Kubernetes and gave the analytics team, outside the cluster, a single LoadBalancer address. Their client connected, fetched metadata, and then every produce timed out. The metadata said partition leaders lived at `kafka-1.kafka-headless.data.svc.cluster.local:9092`, a name that only resolves inside the cluster. The client could reach the load balancer, but not the broker it needed for each partition.

This builds on the Fundamentals lesson on containers and Kubernetes, which covers pods, Deployments, Services and probes.

## Pod networking

Kubernetes' network model has three rules: every pod gets its own IP; pods can reach each other across nodes without NAT; agents on a node can reach its pods. A **CNI plugin** implements it: Calico, Cilium, or the cloud's own (AWS VPC CNI gives pods real VPC addresses, which makes them reachable from the VPC but uses up subnet IPs fast).

Pod IPs change every time a pod is recreated, so nothing should depend on them directly.

## Services

A **Service** gives a set of pods (picked by label selector) a stable name and virtual IP. The control plane tracks the ready pods behind it in **EndpointSlices**, and the node dataplane (kube-proxy with iptables or IPVS rules, or Cilium's eBPF) sends each new connection to one of them.

- **ClusterIP** (default): a virtual IP inside the cluster. `payments-api.prod.svc.cluster.local` resolves to it through cluster DNS (CoreDNS).
- **Headless** (`clusterIP: None`): no virtual IP. DNS returns the pods' own IPs, and with a StatefulSet each pod gets its own stable name: `kafka-0.kafka-headless.data.svc.cluster.local`. Used when clients must reach a specific instance.
- **NodePort**: opens a port on every node that forwards to the Service.
- **LoadBalancer**: asks the cloud for an external load balancer in front of the Service.

Load balancing is **per connection**, not per request. Long-lived connections, such as gRPC or Kafka clients, stick to one pod; spreading requests needs client-side balancing or a proxy that understands the protocol.

For HTTP from outside, **Ingress** routes by host and path to Services through an ingress controller (NGINX, the cloud's). The **Gateway API** is its successor, with separate resources for the infrastructure (Gateway) and routes (HTTPRoute, GRPCRoute, TCPRoute), and is where new work is going.

## Kafka's addressing problem

A Kafka client connects to any broker in its bootstrap list and asks for **metadata**: which broker leads each partition, and how to reach it. It then connects **directly to each leader**. So a client needs a working address for every broker, not just one.

Each broker publishes the addresses in **`advertised.listeners`**. Inside the cluster, that's the headless Service name per pod. For clients outside, you need a second listener, with its own port and its own advertised address per broker:

- **One LoadBalancer per broker** plus one for bootstrap. Simple, more cloud load balancers.
- **NodePorts** with each broker advertising its node's address and port.
- **Ingress with TLS passthrough and SNI**, routing by hostname to each broker.

Operators like Strimzi generate these listeners and Services for you (`type: loadbalancer`, `nodeport`, `ingress`, `route`).

```predict
prompt: A client outside Kubernetes bootstraps to a single LoadBalancer in front of all three brokers. Brokers advertise only their internal headless names. What happens?
choices:
  - "Bootstrap works, then requests fail: the client can't resolve the internal leader names"
  - Everything works, because the load balancer forwards each request to the partition's leader broker
  - The connection is refused at bootstrap
  - It works, but every request goes through one broker
answer: 0
reveal: |
  The load balancer gets the client its first connection and the metadata response. That metadata names leaders by internal DNS names, which don't resolve outside, so the client can't open connections to them. Each broker needs an external listener advertising an address the client can reach.
```

## NetworkPolicies

By default every pod can talk to every pod. A **NetworkPolicy** selects pods and lists the ingress (and egress) traffic allowed to them; once any policy selects a pod, everything not allowed is denied. They need a CNI that enforces them (Calico and Cilium do).

A sensible baseline for a data namespace: deny all ingress, then allow brokers to talk to each other, allow clients with a label like `kafka-client: "true"` to reach port 9092, and allow the monitoring namespace to scrape metrics. Egress policies stop a compromised job reaching the internet.

```sort
prompt: Which Service or route fits each need?
buckets: ['ClusterIP', 'Headless', 'LoadBalancer', 'Gateway or Ingress']
items:
  - {text: 'Internal clients calling a stateless schema registry with three replicas', bucket: 0, why: 'Any replica will do; one stable virtual IP.'}
  - {text: 'Kafka brokers reaching each other by stable per-pod names', bucket: 1, why: 'Each StatefulSet pod gets its own DNS record.'}
  - {text: 'An external client reaching one specific broker over TCP', bucket: 2, why: 'A per-broker external address.'}
  - {text: 'Routing HTTPS by hostname to the Airflow and Flink web UIs', bucket: 3, why: 'Host-based HTTP routing.'}
```

```calc
title: How many load balancers?
prompt: A Kafka cluster with 6 brokers is exposed outside the cluster with one LoadBalancer per broker plus a bootstrap LoadBalancer. Each cloud load balancer costs about $18 a month plus data. How many load balancers is that, and what's the fixed monthly cost?
answer: 126
unit: $ per month
range: [126, 126]
steps: |
  6 per-broker + 1 bootstrap = **7 load balancers**. 7 × $18 = **$126 a month** before data charges. An Ingress with TLS passthrough and SNI routing can serve all brokers through one load balancer instead.
```

```bug
title: Kafka listener configuration on Kubernetes
prompt: Which lines stop clients outside the cluster from producing, or leave the brokers open to every pod?
lang: properties
code: |
  listeners=INTERNAL://0.0.0.0:9092,EXTERNAL://0.0.0.0:9094
  advertised.listeners=INTERNAL://kafka-0.kafka-headless.data.svc:9092,EXTERNAL://kafka-0.kafka-headless.data.svc:9094
  listener.security.protocol.map=INTERNAL:SSL,EXTERNAL:PLAINTEXT
  inter.broker.listener.name=INTERNAL
  # no NetworkPolicy in namespace data
bug: [2, 3, 5]
explain: |
  **Line 2** advertises the internal headless name on the external listener, so outside clients are told to connect to a name they can't resolve. **Line 3** leaves the external listener unencrypted and unauthenticated, the one that crosses networks. **Line 5**: with no NetworkPolicy, any pod in the cluster can reach the brokers.
fix: |
  listeners=INTERNAL://0.0.0.0:9092,EXTERNAL://0.0.0.0:9094
  advertised.listeners=INTERNAL://kafka-0.kafka-headless.data.svc:9092,EXTERNAL://kafka-0.data.ripple.internal:9094
  listener.security.protocol.map=INTERNAL:SSL,EXTERNAL:SASL_SSL
  inter.broker.listener.name=INTERNAL
  # NetworkPolicy: allow 9092 from pods labelled kafka-client, 9094 via the per-broker LoadBalancers
```

```faded
title: Fill in the networking facts
prompt: Fill each gap from memory.
text: |
  A [[headless|NodePort|LoadBalancer]] Service gives each StatefulSet pod its own DNS name.
  Services balance per [[connection|request|byte]], so long-lived clients stick to one pod.
  Kafka clients connect to the bootstrap broker and then directly to each partition's [[leader|follower|controller]].
  Brokers tell clients where to connect through [[advertised.listeners|listeners|bootstrap.servers]].
explain: Headless Services, per-connection balancing and Kafka's metadata-then-leader pattern explain most data-on-Kubernetes networking problems.
```

```recall
prompt: An interviewer asks, "How would you expose a Kafka cluster running on Kubernetes to clients inside and outside the cluster?"
points:
  - Clients fetch metadata, then connect directly to each partition leader, so they need an address for every broker
  - Inside: a headless Service gives each StatefulSet pod a stable DNS name, advertised on the internal listener
  - Outside: a separate listener with per-broker external addresses (LoadBalancer per broker, NodePorts, or SNI-routed Ingress), advertised per broker
  - TLS and authentication on the external listener, and NetworkPolicies limiting who can reach the brokers
model: |
  Kafka clients bootstrap from any broker, get metadata naming each partition's leader, and then connect to those leaders directly, so every client needs a reachable address for every broker. Inside the cluster, brokers run as a StatefulSet behind a headless Service, so kafka-0, kafka-1 and so on have stable DNS names, which the internal listener advertises. For clients outside, I'd add a second listener on another port whose advertised address is per broker: one LoadBalancer per broker plus a bootstrap one, or a single Ingress or Gateway with TLS passthrough routing by SNI hostname to each broker. The external listener uses TLS with SASL or mTLS. NetworkPolicies allow port 9092 only from labelled client pods and the brokers themselves. An operator like Strimzi generates all of it from the Kafka resource.
```

```interview
say: |
  "The analytics team could bootstrap but not produce because the brokers only advertised internal names. Kafka clients go to each partition's leader directly, so I'd add an external listener where each broker advertises its own reachable address. With Strimzi that's a listener of type loadbalancer, one per broker plus bootstrap, or an ingress listener using SNI to keep it to one load balancer. That listener would use TLS and SCRAM credentials. Internally, brokers keep advertising their headless Service names. And I'd put a default-deny NetworkPolicy on the namespace, allowing only labelled clients on 9092."
followups:
  - q: Why doesn't a single load balancer work for Kafka?
    a: It forwards each connection to some broker, but the client needs to reach the specific broker that leads each partition. Without per-broker addresses, it reaches the wrong one or can't resolve the right one.
  - q: Why do gRPC services often load-balance badly behind a Service?
    a: Balancing is per connection, and gRPC multiplexes requests over one long-lived connection. Client-side balancing over a headless Service, or a mesh, spreads requests.
  - q: What's the difference between Ingress and the Gateway API?
    a: The Gateway API splits infrastructure (Gateway) from routes, supports TCP, TLS and gRPC routes natively, and is more expressive; Ingress is HTTP-focused and frozen.
weak: |
  "Put Kafka behind a LoadBalancer Service." Doesn't know clients connect to every broker.
strong: |
  Pod IPs and Services, headless DNS for StatefulSets, per-connection balancing, Kafka metadata and advertised.listeners with per-broker external addresses, TLS on external traffic and NetworkPolicies.
```

```questions
- kind: check
  prompt: Why do Kafka clients outside the cluster need an address for every broker?
  choices:
    - text: After bootstrapping they connect straight to each partition's leader
      correct: true
    - text: They write every record to every broker so any one can serve it
      why: Brokers replicate; clients write to leaders.
    - text: The bootstrap broker forwards nothing, so clients must try each one in turn
      why: The bootstrap broker returns metadata telling clients exactly where to go.
  explanation: Metadata names leaders; clients connect to them.
- kind: check
  prompt: What does a headless Service do differently from a ClusterIP Service?
  choices:
    - text: DNS returns the pods' own IPs, so each pod gets its own name
      correct: true
    - text: It exposes the Service outside the cluster on every node's port
      why: That's NodePort or LoadBalancer.
    - text: It balances per request instead of per connection, which suits gRPC
      why: It doesn't balance at all; clients pick.
  explanation: It's how per-pod DNS names work.
- kind: check
  prompt: A pod has no NetworkPolicy selecting it. What traffic can reach it?
  choices:
    - text: Any traffic from any pod
      correct: true
    - text: Only traffic from pods in its own namespace
      why: Namespaces don't isolate network traffic by default.
    - text: None, until some policy explicitly allows it
      why: Default-deny only applies once a policy selects the pod.
  explanation: Kubernetes networking is open by default.
- kind: fire
  prompt: What does a CNI plugin provide?
  choices:
    - text: Pod IPs and the network between pods on different nodes
      correct: true
    - text: DNS names for Services and for each pod behind them
      why: That's CoreDNS.
    - text: Load balancing for Services across the pods that are ready
      why: That's kube-proxy or an eBPF dataplane.
  explanation: Calico, Cilium and cloud CNIs implement the pod network.
- kind: fire
  prompt: Which Kafka setting tells clients the address to use for each broker?
  choices:
    - text: advertised.listeners
      correct: true
    - text: listeners (the bind addresses)
      why: That's what the broker binds to locally.
    - text: bootstrap.servers
      why: That's the client's first contact list.
  explanation: It must be reachable from the client's network.
- kind: fire
  prompt: Load balancing through a Kubernetes Service happens at which level?
  choices:
    - text: Per connection
      correct: true
    - text: Per HTTP request
      why: Services work at layer 4.
    - text: Per byte
      why: A connection's bytes all go to one pod.
  explanation: Long-lived connections stick to one pod.
```
