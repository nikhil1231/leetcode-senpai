---
id: strategies
category: instruments
skill: instruments
title: Strategies and the collateral they need
minutes: 17
summary: Kestrel runs three kinds of strategy, and each one leaves a different pattern in the ledger and makes different demands on collateral. Market making builds inventory and lives on rebates. Cross-venue arbitrage piles money up on one venue and drains it from another. Basis trading holds spot against a short perp, delta-neutral in total, yet each venue sees only its own leg, which is how a desk with no net exposure can still be liquidated.
objectives:
  - Describe market making, cross-venue arbitrage and basis trading, and what each does to balances
  - Explain inventory skew and why a market maker cares about rebates and funding
  - Show how arbitrage moves money between venues and why rebalancing is a ledger problem
  - Explain why a delta-neutral position can be liquidated on one venue while the desk is flat
sources:
  - ['Avellaneda and Stoikov: High-frequency trading in a limit order book (2008)', 'https://people.orie.cornell.edu/sfs33/LimitOrderBook.pdf']
  - ['BIS Bulletin: crypto market structure and leverage (2023)', 'https://www.bis.org/publ/bisbull69.htm']
---

> [!story] Flat, and liquidated
> On a Sunday afternoon BTC rose 10% in an hour. Kestrel's basis trade, 10 BTC long on Venue A's spot market and 10 BTC short on Venue B's perpetual, made nothing and lost nothing in total, exactly as designed. Then Venue B liquidated the short. Kestrel was left holding 10 BTC on Venue A with no hedge, the rally reversed, and the "risk-free" trade lost $70,000 in an evening.

## Market making

A **market maker** keeps buy and sell orders resting on both sides of the book and earns the **spread** between them, plus maker rebates where the venue pays them (Module 1). It doesn't want a view on the price; it wants to buy and sell about equally.

In practice it rarely does. A run of sells into its bids leaves it long; that's **inventory**. A market maker manages inventory by **skewing** its quotes: when long, it lowers both prices a little, so its sells fill more and its buys less, until the inventory is back near zero.

For the ledger and collateral, market making means:

- a very large number of small fills, each with a fee or rebate, so fee accounting and rounding (Module 1) matter most here;
- inventory that's usually small but can grow fast in a one-sided market;
- on perps, funding paid on whatever inventory is held at each funding time.

## Cross-venue arbitrage

**Arbitrage** buys where something is cheap and sells where it's dear at the same moment. If BTC is 60,000 on Venue A and 60,090 on Venue B, Kestrel buys on A and sells on B and keeps the 90, less fees.

Each trade is flat in total, but it moves inventory: Venue A ends up with more BTC and less USDT, Venue B the reverse. Repeat it all day, in the same direction, and A runs out of USDT and B runs out of BTC, and the strategy has to stop until money is moved. **Rebalancing** means withdrawing from one venue and depositing at another, and each move sits in transit for minutes to hours (Module 1) and costs a network fee.

The ledger is what tells the desk when rebalancing is needed and what's already on its way: available balances per venue, in-transit items, and the rate at which each venue is filling up or draining.

```predict
prompt: All day, Venue A's BTC price is slightly below Venue B's, and Kestrel's arbitrage keeps buying on A and selling on B. What happens to its balances if it never moves money?
choices:
  - USDT runs out on A and BTC runs out on B, and the strategy stops
  - Both venues end the day with the balances they started with
  - USDT runs out on B and BTC runs out on A, and the strategy stops
  - The venues lend the missing assets, so the strategy carries on
answer: 0
reveal: |
  Buying on A spends A's USDT and adds BTC there; selling on B spends B's BTC and adds USDT there. The desk is flat in total, but each venue's balance drifts one way until one side runs out. Rebalancing moves USDT back to A and BTC back to B, through in-transit accounts, and the desk has to plan it before a venue runs dry.
```

## Basis trading and delta neutrality

A **basis trade** (or cash and carry) buys spot and sells a perp or future of the same size: long 10 BTC spot, short 10 BTC perp. The price exposure, its **delta**, is zero: if BTC rises 1,000, the spot gains 10,000 and the short loses 10,000. The trade earns the futures basis or, on a perp, positive funding, which shorts receive when longs pay.

Delta-neutral describes the whole desk. Venues don't see the whole desk. Each one sees only its own account.

Suppose the spot is on Venue A and the short perp is on Venue B, with 60,000 USDT as margin on B (10x on a $600,000 position) and a maintenance margin of 0.5%. On B, the short is liquidated when:

`60,000 − 10 × (P − 60,000) = 0.005 × 10 × P`, so **P ≈ 65,672**.

That's a rise of under 10%. At 66,000, Kestrel's spot on A is up 60,000 and its short on B is down 60,000; in total it's flat. But B's account has lost its entire margin in real cash, B has no idea about the BTC on A, and B liquidates the short. Kestrel is left long 10 BTC on A with no hedge.

Venue A's gain is real, but it's on A. To use it on B, Kestrel would have to sell spot on A and move USDT to B, which takes time. That's the whole failure: profit on one venue can't cover a loss on another until money moves.

```sim
name: basis
key: b910
title: A delta-neutral trade on two venues
intro: 'Long 10 BTC spot on Venue A, short 10 BTC perp on Venue B with 60,000 USDT of margin. BTC rallies, 10 minutes at a time. A transfer from A to B takes 20 minutes to arrive.'
challenges:
  - {text: 'Let the rally run and see Venue B liquidate the short while the desk is flat', metric: liquidatedFlat, op: '==', value: 1}
  - {text: 'Get to the end of the rally with the hedge intact', metric: survived, op: '==', value: 1}
takeaway: |
  A delta-neutral desk can still be liquidated, because each venue only sees its own account. The leg that loses has to post real cash on its own venue, and the leg that gains can't help until money moves, which takes time. Size margin per venue for the move you need to survive, and rebalance before it's urgent.
```

## What keeps the hedge alive

- **Margin per venue, not per desk.** Size each venue's collateral for the move it must survive on its own, including the time to move money in.
- **Rebalance early.** Move collateral to the losing venue as the margin ratio rises, not when it's near 100%, because the transfer sits in transit.
- **Reduce both legs together.** Closing part of the short on B and selling the same amount of spot on A keeps the desk neutral and cuts B's margin requirement at once.
- **Use one venue or a cross-venue arrangement** where possible: a unified account on one venue that counts the spot as collateral (Module 3), or off-exchange settlement (Module 4).

```incident
title: Sunday afternoon, BTC up 6% in 40 minutes
start: s0
nodes:
  s0:
    text: 'Kestrel''s basis trade is long 10 BTC spot on Venue A and short 10 BTC perp on Venue B with 60,000 USDT margin. BTC is at 63,600 and climbing. Venue B''s margin ratio alert has just fired at 70%. What do you do first?'
    options:
      - {label: 'Close part of both legs now: buy back perp on B and sell the same spot on A', next: good, quality: good, note: 'Immediate, keeps the desk neutral, and cuts B''s requirement at once.'}
      - {label: 'Withdraw USDT from A to B', next: s1, quality: ok, note: 'Right direction, but it takes time to arrive.'}
      - {label: 'Nothing: the desk is delta-neutral, so there is no risk', next: bad, quality: bad, note: 'Venue B doesn''t know that.'}
  s1:
    text: 'The transfer is in transit and will arrive in about 20 minutes. BTC is now 64,800.'
    options:
      - {label: 'Also close part of both legs while the transfer travels', next: good, quality: good, note: 'Buys the time the transfer needs.'}
      - {label: 'Wait for the transfer', next: late, quality: bad, note: 'It may arrive after the liquidation.'}
  late:
    text: 'BTC reaches 66,000 ten minutes before the USDT lands. Venue B liquidates the short and keeps the margin; the USDT arrives to an empty account.'
    verdict: bad
  bad:
    text: 'Venue B liquidates the short at about 65,700. Kestrel is now long 10 BTC on A with no hedge, and the rally reverses that evening.'
    verdict: bad
  good:
    text: 'Venue B''s requirement halves, its liquidation price moves to about 68,000, and the desk is still neutral. The transfer, if sent, rebuilds the margin for the rest of the position.'
    verdict: good
debrief: Delta-neutral is a property of the desk; liquidation is a property of each venue account. Act on the venue's margin ratio, reduce both legs together when time is short, and send collateral before it's urgent, because it spends time in transit.
```

```interview
say: |
  "Delta-neutral means the desk's total price exposure is zero, long 10 BTC spot on Venue A and short 10 BTC perp on Venue B. But each venue margins only its own account. When BTC rallies, the short on B loses real cash on B while the spot gain sits on A. With 60,000 USDT margin on a 10 BTC short at 60k and 0.5% maintenance, B liquidates at about 65,700, a rally under 10%, while the desk's total P&L is zero. After that the desk is long 10 BTC unhedged. To prevent it: size margin per venue for the move it must survive alone, alert on each venue's margin ratio, move collateral early because transfers sit in transit, reduce both legs together when time is short, and where possible hold both legs in one account that recognises the hedge."
followups:
  - q: Why not just keep much more margin on Venue B?
    a: It works, but idle margin earns nothing and sits on an exchange, which is counterparty risk. The desk trades off capital efficiency against the size of move it can survive.
  - q: How does a unified account help?
    a: With spot and perp on one venue under portfolio margin, the venue counts the spot as collateral for the short, so the hedge offsets inside one account and a rally doesn't drain the margin.
  - q: What does market making do to collateral?
    a: It builds inventory in one-sided markets, which needs margin on perps and pays funding on what's held; skewing quotes is how a market maker keeps inventory small.
weak: |
  Says delta-neutral can't be liquidated, or treats the desk's margin as one pool across venues.
strong: |
  Computes the liquidation price on B, explains that venues margin accounts separately and transfers take time, and lists the controls: per-venue sizing, early rebalancing, reducing both legs, and unified margin.
```

```questions
- kind: check
  prompt: Kestrel is long 10 BTC spot on Venue A and short 10 BTC perp on Venue B. BTC rises 12%. Why can B liquidate it?
  choices:
    - text: B sees the short's loss but not A's gain
      correct: true
    - text: B charges extra margin on positions hedged elsewhere
      why: B doesn't know about positions on A at all.
    - text: The spot on A is also liquidated when BTC rises
      why: Spot holdings with no loan aren't liquidated.
  explanation: Each venue margins only its own account.
- kind: check
  prompt: Kestrel's arbitrage keeps buying on A and selling on B. What does the ledger need to show the desk in time?
  choices:
    - text: Each venue's balance and what's in transit
      correct: true
    - text: The desk's total delta, which should stay at zero
      why: Delta is fine; the problem is where the money sits.
    - text: Funding paid on the perp leg of the arbitrage
      why: This arbitrage is spot on both sides; there's no funding.
  explanation: Arbitrage drains one venue and fills another, and rebalancing takes time.
- kind: check
  prompt: A market maker has been filled on its bids all morning and is long. What does skewing its quotes mean?
  choices:
    - text: Lowering both prices so sells fill more
      correct: true
    - text: Widening both sides so fewer orders fill at all
      why: Widening reduces fills on both sides; it doesn't steer inventory.
    - text: Raising both prices to sell at a better price
      why: Higher prices make its sells fill less, not more.
  explanation: Skew steers fills towards reducing inventory.
- kind: fire
  prompt: What does a basis trade hold?
  choices:
    - text: Long spot, short a perp of the same size
      correct: true
    - text: Long a perp on one venue and short it on another
      why: That's arbitrage between perp prices, not a basis trade.
    - text: Long spot on two venues to earn both venues' rebates
      why: That's two long positions, with full price risk.
  explanation: It earns the basis or funding with no price exposure.
- kind: fire
  prompt: What is a market maker's inventory?
  choices:
    - text: The net position its fills have left
      correct: true
    - text: The resting orders it has on the book
      why: Orders aren't inventory until they fill.
    - text: The collateral it keeps on each venue
      why: Collateral backs inventory; it isn't the inventory.
  explanation: Inventory is the exposure market making tries to keep small.
- kind: fire
  prompt: The short leg's venue is near liquidation and a transfer takes 20 minutes. What works immediately?
  choices:
    - text: Reducing both legs by the same amount
      correct: true
    - text: Sending USDT from the other venue
      why: It helps, but only once it arrives.
    - text: Raising leverage on the short leg's venue
      why: Higher leverage lowers the margin held, not the risk.
  explanation: Cutting both legs keeps the desk neutral and lowers the requirement now.
```
