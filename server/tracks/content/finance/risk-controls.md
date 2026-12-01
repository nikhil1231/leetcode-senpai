---
id: risk-controls
category: margin
skill: margin
title: Exposure and risk controls
minutes: 16
summary: A desk measures what it could lose in several ways at once. Gross exposure is everything it holds, net is longs minus shorts, delta is its sensitivity to each price, and concentration is how much sits on one venue or with one counterparty. Controls come in two kinds. Pre-trade checks reject a bad order before it leaves the desk; post-trade monitoring, kill switches and circuit breakers stop trading when something is already going wrong.
objectives:
  - Measure gross, net and delta exposure, and venue concentration
  - Explain why venue concentration is a risk even for a hedged book
  - List the pre-trade checks every order should pass, and where they run
  - Describe post-trade monitoring, kill switches and circuit breakers
sources:
  - ['SEC Rule 15c3-5: market access rule (pre-trade risk controls)', 'https://www.sec.gov/rules/final/2010/34-63241.pdf']
  - ['ESMA: guidelines on systems and controls in an automated trading environment (2012)', 'https://www.esma.europa.eu/sites/default/files/library/2015/11/esma_2012_122_en.pdf']
  - ['SEC: Knight Capital order (2013)', 'https://www.sec.gov/litigation/admin/2013/34-70694.pdf']
---

> [!story] One missing zero
> A Kestrel trader meant to send a buy of 1 BTC at 60,050 and typed 6,005. The order went nowhere, because the venue's price band rejected it. A week later the same trader sent a sell of 10 BTC instead of 1, at a sensible price, and the venue happily filled all of it. Nothing at Kestrel checked either order; the venue had caught the first by luck.

## Measuring exposure

- **Gross exposure**: the total value of every position, long plus short, ignoring sign. 10 BTC long and 10 BTC short at 60,000 is 1.2m gross. It measures how much the desk has on, and is what leverage limits use.
- **Net exposure**: longs minus shorts in one asset. The same book is 0 net.
- **Delta**: how much the desk's value changes for a small move in each price, summed across instruments. Spot and linear perps have a delta of their size; inverse perps and options have deltas that change as the price moves. A desk usually limits delta per asset and in total.
- **Concentration**: how much is on one venue, with one custodian or in one asset. A hedged book with all its money on one venue has zero delta and one large risk: that venue stops paying out.

The last one is the lesson of 2022. When FTX stopped withdrawals, delta-neutral desks with their collateral there lost it, whatever their positions. A desk limits **venue exposure** (assets held there plus unsettled profit, as a share of capital) per venue, and Module 4 covers how off-exchange settlement reduces it.

```predict
prompt: Kestrel holds long 30 BTC spot on Venue A and short 30 BTC perp on Venue A, with all its 5m USDT of collateral there too. Which limit does this break?
choices:
  - A venue concentration limit of 40% of capital
  - A net delta limit of 5 BTC
  - A gross leverage limit of 3x
  - None, because the position is fully hedged
answer: 0
reveal: |
  Net delta is zero, and gross is 30 × 60,000 × 2 = 3.6m on 5m of capital, under 1x. But every dollar of collateral and the spot BTC sit on Venue A, far over a 40% concentration limit. If A freezes withdrawals, the hedge doesn't help: everything there is stuck.
```

## Pre-trade checks

**Pre-trade checks** run on every order before it leaves the desk, in the order gateway, in microseconds. Typical ones:

| Check | Catches |
|---|---|
| **Maximum order size** (quantity and value) | Ten times the intended size |
| **Price band**: within a percentage of mark or the last price | A missing zero, a stale price |
| **Margin headroom**: the order's initial margin fits in what's free | Orders the venue would reject or that would leave no buffer |
| **Position limit**: the position after the fill stays within bounds | Building a position larger than allowed |
| **Venue exposure**: the venue's share of capital stays under its limit | Concentration growing order by order |
| **Message rate**: orders per second under the venue's and the desk's limit | A loop sending orders as fast as it can |

They have to be fast and in the path of every order, so they read in-memory limits and positions, and the positions come from the same fill stream as the ledger. A check that reads a stale position lets the order through.

Venues have their own checks, but those protect the venue. Kestrel's first fat-finger was caught by a venue's band; its second, a reasonable price at ten times the size, was something only Kestrel could have caught.

```sim
name: pretrade
key: b910
title: An order's pre-trade checks
intro: 'An order ticket with Kestrel''s pre-trade checks. Send a normal order, then the mistakes from the story, and try the kill switch.'
challenges:
  - {text: 'Send the order with the missing zero and see which check stops it', metric: fatFinger, op: '==', value: 1}
  - {text: 'Send an order that fails only the margin headroom check', metric: headroom, op: '==', value: 1}
  - {text: 'Turn on the kill switch and try to send anything', metric: killSwitch, op: '==', value: 1}
takeaway: |
  Pre-trade checks run on every order inside the desk, before anything reaches the venue: size, price band, margin headroom, position and venue limits. They catch mistakes the venue won't. The kill switch stops everything at once.
```

## After the trade

Some failures only show after orders fill: a strategy that's slowly losing, a position building up through many small fills, a venue whose fills stop arriving. **Post-trade monitoring** watches:

- P&L per strategy against a daily loss limit;
- positions and delta against limits, from the ledger;
- fill rates, rejections and message rates against normal levels;
- margin ratios per venue (previous lessons).

When something breaks a limit, the response is automatic:

- A **kill switch** stops a strategy or the whole desk: it cancels every open order and blocks new ones until a person turns it back on. It must be reachable by a person in one action and by the monitoring automatically.
- A **circuit breaker** pauses trading when a measure moves too far too fast, such as a 5% price move in a minute or a strategy losing a set amount in an hour, and resumes after a cooling-off period or a human check.

In 2012 Knight Capital lost $440m in 45 minutes when an old code path started sending orders. It had no automated kill switch for that case, and people spent most of those minutes working out which system to stop.

```order
prompt: Kestrel's market maker starts losing fast after a bad deploy. Put the automated response in order.
items:
  - The strategy's loss for the hour crosses its limit
  - The kill switch blocks new orders from the strategy
  - Every open order from the strategy is cancelled at each venue
  - The position left is reported to the desk with its delta
  - A person decides whether to close the position or hedge it
explain: |
  Stop new orders first, then pull what's resting, so nothing more can fill. Only then is the remaining position stable enough to judge. Closing it automatically can make things worse in a fast market, so that decision is usually a person's, helped by a clear report.
```

```interview
say: |
  "I'd measure gross exposure for leverage, net and delta per asset for price risk, and concentration per venue and custodian, because a hedged book with everything on one venue still loses everything if that venue freezes withdrawals. Pre-trade, every order passes in-memory checks in the gateway: max size and value, a price band around mark, margin headroom, position limit after the fill, venue exposure and message rate. Those catch fat fingers the venue won't, like the right price at ten times the size. Post-trade, monitoring watches P&L against loss limits, positions and delta from the ledger, fill and reject rates, and margin ratios, and it can trigger a kill switch that cancels open orders and blocks new ones, or a circuit breaker that pauses on fast moves. The positions the checks read must come from the same fill stream as the ledger, or a stale number lets a bad order through."
followups:
  - q: Why not rely on the venue's checks?
    a: They protect the venue. A price within the band at ten times the intended size is a valid order to the venue.
  - q: What should a kill switch do with open positions?
    a: Usually nothing automatically. It stops orders and cancels resting ones; closing positions in a fast market can lose more, so a person decides.
  - q: How do you keep pre-trade checks fast?
    a: Keep limits and positions in memory in the order gateway, updated from the fill stream, with no network calls in the path.
weak: |
  Mentions only position limits, relies on the venue's checks, and treats a hedged book as riskless.
strong: |
  Separates gross, net, delta and concentration; lists pre-trade checks with what each catches; and describes post-trade monitoring, kill switches and circuit breakers with who decides what.
```

```questions
- kind: check
  prompt: Kestrel is long 20 BTC spot and short 20 BTC perp at 60,000. What are its gross and net exposure?
  choices:
    - text: Gross 2.4m, net zero
      correct: true
    - text: Gross zero, net 2.4m
      why: Gross ignores the sign; net subtracts shorts from longs.
    - text: Gross 1.2m, net 1.2m
      why: Gross adds both legs; net cancels them.
  explanation: Gross sums the absolute values; net nets them.
- kind: check
  prompt: Which check catches a sell of 10 BTC sent instead of 1 BTC, at a normal price?
  choices:
    - text: The maximum order size
      correct: true
    - text: The price band around mark
      why: The price is normal, so the band passes it.
    - text: The venue's own price protection
      why: The venue sees a valid order at a valid price.
  explanation: Only a size limit inside the desk stops it.
- kind: check
  prompt: Why does a fully hedged book still need a venue concentration limit?
  choices:
    - text: If the venue freezes, everything held there is stuck
      correct: true
    - text: Venues charge more margin on concentrated hedges
      why: The risk is losing access to the money, not margin rates.
    - text: A hedge on one venue has a higher delta than one split across two
      why: The delta is the same; the counterparty risk isn't.
  explanation: Concentration is counterparty risk, not price risk.
- kind: fire
  prompt: What does a kill switch do?
  choices:
    - text: Cancels open orders and blocks new ones
      correct: true
    - text: Closes every open position at market
      why: Closing positions is usually a separate, human decision.
    - text: Pauses trading for a fixed cooling-off period
      why: That's a circuit breaker.
  explanation: It stays on until a person turns it back off.
- kind: fire
  prompt: Where do pre-trade checks run?
  choices:
    - text: In the desk's order gateway, before the venue
      correct: true
    - text: At the venue, after the order is accepted
      why: Those are the venue's checks, not the desk's.
    - text: In the nightly risk report
      why: That's far too late to stop an order.
  explanation: They sit in the path of every order.
- kind: fire
  prompt: What is net exposure?
  choices:
    - text: Longs minus shorts in one asset
      correct: true
    - text: Longs plus shorts, ignoring sign
      why: That's gross exposure.
    - text: Exposure after collateral haircuts
      why: Haircuts are about collateral value, not exposure.
  explanation: Net measures direction; gross measures size.
```
