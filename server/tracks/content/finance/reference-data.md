---
id: reference-data
category: ledgers
skill: ledgers
title: Reference data and precision
minutes: 15
summary: Every venue names instruments its own way and rounds amounts its own way. Reference data maps venue symbols to one internal instrument with its base and quote assets, contract size, tick size and lot size. Amounts are stored as exact decimals or integers in each asset's smallest unit, never binary floats, and the ledger rounds exactly as the venue does, so that millions of tiny fills don't drift into a real difference.
objectives:
  - Map venue symbols to canonical instruments and assets, including aliases and network variants
  - Use base, quote, contract multiplier, tick size, lot size and minimum notional correctly
  - Store amounts exactly, with the right number of decimal places for each asset
  - Explain how rounding dust accumulates and how to keep the ledger matching the venue
sources:
  - ['Binance API: exchange information (filters: PRICE_FILTER, LOT_SIZE, NOTIONAL)', 'https://developers.binance.com/docs/binance-spot-api-docs/filters']
  - ['Tether: supported protocols and token contracts', 'https://tether.to/en/supported-protocols/']
  - ['Python docs: decimal, decimal fixed point and floating point arithmetic', 'https://docs.python.org/3/library/decimal.html']
---

> [!story] Three names for one coin
> Kestrel added a third venue. Its position report immediately showed the desk long 12 BTC on one venue and short 12 XBT on another, with no hedge between them, and the risk system flagged a 24 BTC gross position. XBT is the same coin under another ticker, and the "short" was the hedge. The same week, a USDT deposit sent on one blockchain network was booked against the USDT the desk held on another network, and the balance on the second network went negative. Both bugs were in reference data, not in trading code.

## Instruments and assets

An **asset** is something you hold: BTC, ETH, USDT. An **instrument** is something you trade: the BTC/USDT spot pair on Venue A, the BTC/USDT perpetual on Venue B. A spot instrument has a **base** asset (the thing being bought, BTC) and a **quote** asset (the thing you pay in, USDT); its price is quote per base.

Each venue has its own symbol for the same instrument: `BTCUSDT`, `BTC-USDT`, `BTC/USDT`, `XBTUSD`. Some reuse one symbol for different products, such as a spot pair and a perpetual both called `BTCUSDT` on different API endpoints. So the ledger never works in venue symbols. A **reference data** service maps each `(venue, product type, symbol)` to a canonical internal instrument id, and each venue asset code to a canonical asset.

Assets have their own traps:

- **Aliases**: XBT and BTC are the same coin.
- **Network variants**: USDT exists on several blockchains. The coins are interchangeable at a venue, but a deposit must go to the right network's address, and a wallet holds them separately. A desk usually keeps one asset (USDT) with the network as an attribute of wallets and transfers.
- **Look-alikes**: wrapped, bridged or staked versions (WBTC, a bridged USDC, stETH) are **different assets** with their own price and risk, even when they usually trade near the original.
- **Changes**: venues delist pairs, rename tickers and redenominate tokens. Reference data is versioned with effective dates, so a fill from last March maps the way it did in March.

## Size, price and contract terms

A venue publishes rules for each instrument, and an order that breaks them is rejected:

| Term | Meaning | Example |
|---|---|---|
| **Tick size** | The smallest price step | 0.01 USDT, so 60,000.015 isn't a valid price |
| **Lot size** (step size) | The smallest quantity step | 0.00001 BTC |
| **Minimum notional** | Smallest order value | 5 USDT |
| **Contract multiplier** | What one derivative contract is worth | 0.001 BTC per contract (linear), or 100 USD per contract (inverse) |

Derivatives are traded in **contracts**, so a position of 250 contracts means nothing until it's multiplied out. On a linear contract worth 0.001 BTC each, 250 contracts is 0.25 BTC. On an inverse contract worth 100 USD each, it's 25,000 USD of exposure, and its BTC amount changes with the price. Module 2 goes into why that makes inverse P&L non-linear. A ledger that stores contracts without the multiplier, or applies the wrong one, is off by orders of magnitude, so the multiplier lives in reference data with an effective date.

```predict
prompt: Kestrel's strategy wants to buy 0.123456 BTC on a venue whose lot size is 0.001 BTC. What does it send?
choices:
  - 0.123 BTC, rounding the quantity down to the lot size
  - 0.124 BTC, rounding up so the target is met
  - 0.123456 BTC, and the venue rounds it to the nearest lot
  - 0.12 BTC, rounding to two decimal places for safety
answer: 0
reveal: |
  Quantities are rounded **down** to the lot size before sending, so you never trade more than intended or need more balance than you have. Many venues reject an off-step quantity outright rather than round it. The 0.000456 BTC that wasn't traded stays in the strategy's target for next time.
```

## Store amounts exactly

Binary floating point can't represent most decimals exactly. `0.1 + 0.2` is `0.30000000000000004` in a double, and a sum over millions of fills drifts. A ledger stores amounts in one of two exact forms:

- **Integers in the asset's smallest unit**: satoshis for BTC (8 decimal places), wei for ETH (18), and 6 decimal places for USDT and USDC on most chains. 1 BTC is stored as 100,000,000. Wei values overflow 64-bit integers (1 ETH is 10^18 wei), so they need 128-bit or arbitrary-precision integers.
- **Fixed-point decimals**: a `NUMERIC(38, 18)` column, a `Decimal` in Python, `BigDecimal` in Java, with an explicit scale per asset.

Prices and dollar values have their own precision. A price is quote per base, so multiplying 0.00001 BTC by a price of 60,000.01 gives a quote amount with more decimal places than USDT has; you have to decide how to round it, and the venue already has.

## Rounding dust

The venue rounds every fill's quote amount and fee to its own precision, usually by **truncating** (rounding towards zero). If the ledger computes the same numbers at full precision, or rounds half-up, each fill differs from the venue by a fraction of the smallest unit. One fill's difference is invisible. A market maker's million fills a day is not.

```calc
title: Dust per day
prompt: Kestrel makes 1,000,000 BTC fills a day. The venue truncates each fill's BTC fee to 8 decimal places; Kestrel's ledger keeps the full-precision fee. The truncation removes 0.5 satoshi per fill on average. At 60,000 USDT per BTC, how many dollars a day does the ledger overstate fees by, compared with the venue?
answer: 300
unit: $
range: [280, 320]
steps: |
  1,000,000 fills × 0.5 sat = 500,000 sat = **0.005 BTC** a day. At 60,000 USDT per BTC that's **$300 a day**, about $110,000 a year, and it shows up as a reconciliation break that never goes away. The fix isn't a bigger tolerance: it's rounding exactly as the venue does.
```

The fixes, in order of preference:

1. **Take the venue's numbers.** Post the quote amount and fee the venue reported for each fill, rather than recomputing them. The ledger then matches by construction.
2. **Round as the venue rounds**, at the same precision and in the same direction, when you have to compute (for example, to predict a fee before the fill report arrives).
3. **Book the remainder.** Where an amount must be split (allocating one fill across several strategies), round each part and post what's left over to a rounding account, so the entry still balances exactly and the dust is visible and bounded.

```sim
name: dust
key: b910
title: Where the dust comes from
intro: 'A day of small fills. Choose how the ledger computes and stores each fee, and compare it with what the venue charged.'
challenges:
  - {text: 'Make the ledger disagree with the venue by more than $100 in a day', metric: driftUsd, op: '>', value: 100}
  - {text: 'Get the ledger to match the venue to the satoshi', metric: driftSat, op: '==', value: 0, and: [{metric: fills, op: '>=', value: 100000}]}
  - {text: 'Store amounts as binary floats and catch the error it adds', metric: floatErr, op: '==', value: 1}
takeaway: |
  The venue rounds every fill, usually by truncating. A ledger that computes at full precision or rounds differently drifts by a fraction of a unit per fill, which becomes real money at millions of fills. Take the venue's reported amounts, round as the venue does when you must compute, store amounts as exact integers or decimals, and post any remainder to a rounding account.
```

```sort
prompt: Same asset or different asset?
buckets: [Same asset, Different asset]
items:
  - {text: 'XBT on one venue and BTC on another', bucket: 0, why: 'XBT is another ticker for bitcoin.'}
  - {text: 'USDT deposited over two different blockchain networks', bucket: 0, why: 'One asset; the network is an attribute of the wallet and the transfer.'}
  - {text: 'BTC and WBTC', bucket: 1, why: 'WBTC is a token backed by BTC, with its own custody and price risk.'}
  - {text: 'ETH and stETH', bucket: 1, why: 'stETH is a staking token. It usually trades near ETH but can diverge.'}
  - {text: 'A spot pair and a perpetual both listed as BTCUSDT', bucket: 1, why: 'Different instruments sharing one venue symbol. Reference data must keep them apart.'}
```

```interview
say: |
  "The ledger works in canonical instruments and assets, never venue symbols. Reference data maps each venue, product type and symbol to an internal instrument with its base and quote, contract multiplier, tick size, lot size and minimum notional, all versioned with effective dates. Assets have aliases, like XBT and BTC, network variants for stablecoins, and look-alikes such as wrapped tokens that are separate assets. Amounts are stored exactly, as integers in the smallest unit or fixed-point decimals with a scale per asset: 8 places for BTC, 18 for ETH, 6 for USDT. For each fill I post what the venue reported rather than recomputing, and when I have to compute I round as the venue does. Any split of an amount books its remainder to a rounding account. Otherwise half a satoshi per fill over a million fills is $300 a day of permanent reconciliation noise."
followups:
  - q: A venue changes a contract's multiplier. What happens to your positions?
    a: Reference data gets a new version with an effective time. Positions before it are interpreted with the old multiplier and after it with the new; the venue usually converts open positions at the switch, and that conversion is posted as an entry so the history stays consistent.
  - q: Why not use doubles and round when you display?
    a: Because the errors accumulate inside sums and comparisons before anything is displayed, so totals stop matching exactly, balance checks need tolerances, and real bugs hide inside the tolerance. Exact types make "equal" mean equal.
  - q: How do you allocate one fill across three strategies without losing a satoshi?
    a: Compute each share and round down at the asset's precision, then give the leftover units to one strategy by a fixed rule, or post them to a rounding account. The parts must add up exactly to the fill.
weak: |
  Splits venue symbols with string manipulation, stores amounts as floats, recomputes fees at full precision, and widens the reconciliation tolerance when the numbers don't match.
strong: |
  Versioned reference data with canonical ids and contract terms, exact amounts with a scale per asset, venue-reported amounts posted as they are, venue-matching rounding where computing is unavoidable, and remainders booked so every entry balances to the unit.
```

```questions
- kind: check
  prompt: Kestrel's ledger recomputes each fill's fee at full precision; the venue truncates to 8 decimal places. What happens over a busy day?
  choices:
    - text: The ledger's fees run above the venue's, and the gap grows
      correct: true
    - text: The differences cancel out, because rounding errors average to zero
      why: Truncation always rounds the same way, so the errors add up.
    - text: Nothing measurable, because one satoshi is too small to matter
      why: At a million fills a day, half a satoshi each is hundreds of dollars.
  explanation: Truncation has a direction, so the drift is systematic. Post the venue's amounts.
- kind: check
  prompt: A position is 250 contracts of a linear perpetual worth 0.001 BTC per contract. How much BTC is that?
  choices:
    - text: 0.25 BTC
      correct: true
    - text: 250 BTC
      why: That forgets the contract multiplier.
    - text: 2.5 BTC
      why: Check the multiplication: 250 × 0.001.
  explanation: Contracts mean nothing without the multiplier from reference data.
- kind: check
  prompt: How should the ledger treat USDT deposited over two different blockchain networks?
  choices:
    - text: As one asset, with the network on wallets and transfers
      correct: true
    - text: As two separate assets, one per network, with their own prices
      why: They're the same coin at a venue. The network matters for addresses, not price.
    - text: As one asset, with no record of the network at all
      why: Sending to the wrong network's address can lose the funds, so the network must be tracked.
  explanation: Same asset, but the network belongs on wallets and transfers.
- kind: fire
  prompt: How many decimal places does BTC have?
  choices:
    - text: '8'
      correct: true
    - text: 18
      why: That's ETH (wei).
    - text: 6
      why: That's USDT and USDC on most chains.
  explanation: Store BTC as integer satoshis or a decimal with scale 8.
- kind: fire
  prompt: Which direction should an order quantity be rounded to the lot size?
  choices:
    - text: Down
      correct: true
    - text: Up
      why: You could trade more than intended or exceed your balance.
    - text: To the nearest lot
      why: Nearest can round up, with the same problem.
  explanation: Round quantities down; carry the remainder to the next order.
- kind: fire
  prompt: Why are WBTC and BTC separate assets in the ledger?
  choices:
    - text: WBTC carries its own custody and price risk
      correct: true
    - text: They trade on different venues, so they can't be compared
      why: Venue doesn't decide what an asset is.
    - text: WBTC has more decimal places than BTC
      why: Precision isn't the reason; risk is.
  explanation: Wrapped, bridged and staked tokens are look-alikes, not aliases.
- kind: fire
  prompt: Why is reference data versioned with effective dates?
  choices:
    - text: So an old fill is read with the terms of its own time
      correct: true
    - text: So the latest version can overwrite mistakes in old fills
      why: Old fills keep the terms of their own time.
    - text: Because venues charge for reference data by version
      why: Versioning is about correctness over time.
  explanation: Multipliers, tickers and listings change; history must not.
```
