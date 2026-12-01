---
id: instruments
category: instruments
skill: instruments
title: Spot, margin, perpetuals and futures
minutes: 18
summary: A crypto desk trades a handful of instrument types, and each one puts different entries in the ledger. Spot swaps one asset for another. Margin spot does the same with borrowed money. Perpetual swaps and futures are contracts whose profit and loss is settled in cash, either in a stablecoin (linear) or in the coin itself (inverse), and inverse contracts pay a profit that isn't a straight line in the price.
objectives:
  - Say what each instrument type puts in the ledger, and which ones hold the asset itself
  - Work out P&L on a linear and an inverse perpetual, and explain why the inverse one curves
  - Explain why a short inverse position against coin collateral holds its dollar value
  - Describe delivery futures, basis and convergence, and why short options matter to margin
sources:
  - ['Binance Academy: what are perpetual futures contracts?', 'https://academy.binance.com/en/articles/what-are-perpetual-futures-contracts']
  - ['BitMEX: inverse perpetual contract guide', 'https://www.bitmex.com/app/perpetualContractsGuide']
  - ['Deribit: inverse and linear contracts', 'https://www.deribit.com/kb/inverse-and-linear']
---

> [!story] The hedge that doubled the risk
> Kestrel's treasury held 20 BTC and wanted to stop its dollar value swinging. A new hire shorted a BTC perpetual to hedge it, sized at $1.2m, and posted USDT as margin. A month later someone noticed the "hedge" was on an inverse contract whose P&L was paid in BTC, and nobody had told the ledger that. Every daily P&L report had valued the wrong asset, and the reported hedge ratio had been off for weeks.

## Spot and margin spot

**Spot** is the plain exchange of one asset for another: buy 1 BTC, pay 60,000 USDT, and you hold the BTC at the venue. The ledger entry is the trade from Module 1: BTC in, USDT out, through conversion accounts.

**Margin spot** is spot with a loan. The venue lends you USDT to buy more BTC than you can pay for, or lends you BTC to sell short. The trade entry is the same, plus a borrowing entry: a **liability** to the venue, and interest that accrues on it, usually hourly. You hold real BTC, but you also owe something.

## Perpetual swaps

A **perpetual swap** (perp) is a contract that tracks a coin's price and never expires. You don't receive any BTC. You hold a **position**, a number of contracts, long or short, and the venue settles the profit or loss in cash. A small periodic payment called **funding** keeps its price close to spot (the next lesson covers it).

Perps come in two forms, named after how the profit is paid.

**Linear** (USDT- or USDC-margined): the contract is quoted in USDT, its size is in BTC, and P&L is paid in USDT:

`P&L = quantity × (exit price − entry price)`

Long 1 BTC at 60,000, close at 75,000: +15,000 USDT. It's a straight line in the price.

**Inverse** (coin-margined): the contract has a fixed dollar size, say $100, and P&L is paid in BTC:

`P&L in BTC = contracts × $100 × (1 / entry − 1 / exit)`

Long 600 contracts ($60,000) at 60,000, close at 75,000: 600 × 100 × (1/60,000 − 1/75,000) = **+0.2 BTC**, worth $15,000 at 75,000. Close at 45,000 instead: **−0.333 BTC**, worth −$15,000 at 45,000.

The dollar P&L matches the linear contract. The BTC P&L doesn't: you gain 0.2 BTC on a rise of 15,000 and lose 0.333 BTC on a fall of 15,000. That curve is what people mean by an inverse contract's **non-linear** P&L.

```predict
prompt: Kestrel is long $60,000 of an inverse BTCUSD perp (600 contracts of $100) from 60,000. BTC falls to 30,000. What is the P&L?
choices:
  - −1 BTC, which is worth −$30,000 at the new price
  - −0.5 BTC, which is worth −$15,000 at the new price
  - −30,000 USDT, the same as a linear contract of the same size
  - −0.25 BTC, because the loss shrinks as the price falls
answer: 0
reveal: |
  600 × 100 × (1/60,000 − 1/30,000) = 60,000 × (−1/60,000) = **−1 BTC**. In dollars that's −$30,000, the same as a linear position, but measured in BTC the loss grows as the price falls, because each dollar of loss costs more BTC.
```

## Why the curve matters: collateral in the same coin

Inverse contracts are usually margined in the coin itself. That changes what the position does to the account:

- **Long inverse with BTC collateral** is long twice: the collateral loses value as BTC falls, and the position loses BTC too.
- **Short inverse with BTC collateral of the same dollar size** is flat in dollars. Hold 1 BTC and short $60,000 of the inverse perp at 60,000. If BTC halves, the short gains 1 BTC, and the account holds 2 BTC worth $60,000. If BTC doubles, the short loses 0.5 BTC, and 0.5 BTC is worth $60,000.

That second case is why miners and funds holding coins use inverse shorts as a dollar hedge, and why the ledger has to record each P&L in the asset it is actually paid in. Kestrel's mistake was booking the hedge's P&L in USDT.

```sim
name: payoff
key: b910
title: Linear and inverse payoffs
intro: 'One $60,000 position on a linear or inverse BTC perpetual. Move the exit price and see the P&L in the asset it is paid in, and the account value when you also hold 1 BTC.'
challenges:
  - {text: 'On the inverse contract, move the price well above and well below 60,000', metric: inverseBothWays, op: '==', value: 1}
  - {text: 'Make a short inverse position with 1 BTC of collateral hold its dollar value through a 10% move', metric: hedgeFlat, op: '==', value: 1}
takeaway: |
  Linear perps pay quantity times price change, in USDT. Inverse perps have a fixed dollar size and pay in the coin, so their coin P&L curves: you gain less coin on a rise than you lose on a fall of the same size. With coin collateral, a short inverse of the same dollar size holds its dollar value, which is why it's a common hedge.
```

## Delivery futures

A **delivery future** is like a perp with an expiry date. On the expiry date the venue settles every open position at a settlement price, usually an average of the index over the last 30 minutes, and the position closes. There's no funding. Instead, the future trades at a **basis** to spot: the difference between the future's price and the spot price, often quoted as an annualised rate.

If spot is 60,000 and the three-month future is 61,200, the basis is 1,200, or 2% for three months, about 8% a year. As expiry approaches, the basis shrinks to zero, because on the expiry date the future settles at the spot index. That **convergence** is what a cash-and-carry trade earns: buy spot, sell the future, and collect the basis at expiry whatever the price does.

In the ledger, a future's P&L is unrealised until expiry or until you close it; at expiry it's realised and the position disappears. The settlement entry is a fill like any other, at the settlement price, with its own fee.

```calc
title: The annualised basis
prompt: BTC spot is 60,000 and the future expiring in 91 days is 61,500. What is the basis as a simple annualised percentage?
answer: 10
unit: '%'
range: [9.5, 10.5]
steps: |
  The basis is 1,500, which is 1,500 / 60,000 = **2.5%** over 91 days. Annualised: 2.5% × 365 / 91 ≈ **10.0%**. A desk that buys spot and sells this future locks in about 10% a year before fees and funding costs, as long as neither leg is closed early.
```

## Options, briefly

An **option** gives its buyer the right to buy (a call) or sell (a put) at a fixed price before or at expiry. For a ledger, the important asymmetry is margin:

- A **bought** option costs a premium up front, and the most you can lose is that premium. The venue needs no further margin.
- A **sold** (short) option pays you a premium now, but the possible loss is large or unlimited, so the venue holds margin against it and raises that margin as the price moves against you.

A desk that sells options can find its margin requirement rising fast after a sharp move, even with no new trades. Module 3 shows how that reaches the margin ratio.

```sort
prompt: What does the ledger hold for each instrument?
buckets: [The asset itself, A position settled in USDT, A position settled in the coin]
items:
  - {text: 'Bought 2 BTC on a spot market', bucket: 0, why: 'Spot delivers the asset to your balance.'}
  - {text: 'Long 2 BTC on a BTCUSDT perpetual', bucket: 1, why: 'A linear perp pays its P&L in USDT; no BTC changes hands.'}
  - {text: 'Short 1,200 contracts of a BTCUSD inverse perpetual', bucket: 2, why: 'Inverse contracts settle in BTC.'}
  - {text: 'Bought 3 ETH on margin with borrowed USDT', bucket: 0, why: 'You hold the ETH, plus a USDT liability.'}
  - {text: 'Long a coin-margined quarterly BTC future', bucket: 2, why: 'Coin-margined futures settle in the coin, like inverse perps.'}
```

```interview
say: |
  "Spot and margin spot hold the asset; margin adds a loan and interest as a liability. Perps and futures are positions settled in cash. On a linear perp the P&L is quantity times price change, in USDT. On an inverse perp each contract is a fixed dollar amount and the P&L is contracts times face value times one over entry minus one over exit, paid in BTC, so it isn't linear in BTC terms: a long gains 0.2 BTC from 60k to 75k but loses a third of a BTC from 60k to 45k. That matters when the collateral is the same coin. A long inverse with BTC collateral is doubly long, and a short inverse sized to the collateral is flat in dollars. The ledger records each P&L in the asset it's paid in and values it in the reporting currency separately."
followups:
  - q: Why would anyone use inverse contracts?
    a: They let you hold only the coin. A miner or fund with BTC can hedge its dollar value or trade without ever touching a stablecoin, and the venue never needs dollars.
  - q: How is a delivery future different from a perp?
    a: It expires and settles at an index average, so there's no funding. Its price differs from spot by the basis, which converges to zero at expiry.
  - q: Why do short options need margin?
    a: The seller's loss isn't capped by the premium, so the venue holds margin against the worst plausible move and raises it as the price moves against the position.
weak: |
  Treats every perpetual as if P&L were quantity times price change in dollars, and books inverse P&L in USDT.
strong: |
  States both P&L formulas, shows the inverse curve with numbers, explains the coin-collateral effect, and books each P&L in its settlement asset.
```

```questions
- kind: check
  prompt: A long linear BTCUSDT perp of 2 BTC is opened at 60,000 and closed at 63,000. What is the P&L?
  choices:
    - text: +6,000 USDT
      correct: true
    - text: +0.1 BTC, paid in the coin
      why: Linear contracts pay in the quote asset, USDT.
    - text: +3,000 USDT, as the size is one contract
      why: The P&L scales with the quantity of 2 BTC.
  explanation: Quantity times price change, 2 × 3,000, paid in USDT.
- kind: check
  prompt: Which position holds its dollar value when BTC moves?
  choices:
    - text: 1 BTC of collateral and a $60,000 short inverse perp opened at 60,000
      correct: true
    - text: 1 BTC of collateral and a $60,000 long inverse perp opened at 60,000
      why: That is long twice, through the collateral and the position.
    - text: 60,000 USDT of collateral and a 1 BTC long linear perp at 60,000
      why: That is long 1 BTC with dollar collateral.
  explanation: The short's BTC P&L offsets the collateral's price change exactly.
- kind: check
  prompt: Spot BTC is 60,000 and a future expiring today trades at 60,900. What should happen by settlement?
  choices:
    - text: The gap closes, as the future settles at the spot index
      correct: true
    - text: The gap stays, because futures always trade above spot
      why: At expiry the future settles at the index, so it can't stay apart.
    - text: The gap is paid as funding every 8 hours until it closes
      why: Delivery futures have no funding; that's perps.
  explanation: Convergence at expiry is what makes the basis a locked-in return.
- kind: fire
  prompt: In which asset is the P&L of an inverse BTCUSD perpetual paid?
  choices:
    - text: BTC
      correct: true
    - text: USD
      why: The contract size is in dollars, but the P&L is paid in the coin.
    - text: USDT
      why: That's a linear contract.
  explanation: Inverse means coin-settled.
- kind: fire
  prompt: What does margin spot add to a spot trade in the ledger?
  choices:
    - text: A loan to the venue, with interest accruing
      correct: true
    - text: A position settled in cash instead of the asset
      why: Margin spot still delivers the asset.
    - text: A funding payment every 8 hours
      why: Funding belongs to perpetuals.
  explanation: Margin spot is spot plus a liability.
- kind: fire
  prompt: Why does a venue hold margin against a sold option but not a bought one?
  choices:
    - text: The seller's loss can exceed the premium; the buyer's can't
      correct: true
    - text: The buyer pays no premium and so has nothing at risk
      why: The buyer pays the premium up front; it's their maximum loss.
    - text: Sold options expire sooner than bought ones
      why: Both sides of one option share an expiry.
  explanation: Margin covers losses that aren't already paid for.
```
