---
id: trade-lifecycle
category: ledgers
skill: ledgers
title: Trade lifecycle, cashflows and fees
minutes: 17
summary: A trade is executed, cleared and settled. In traditional markets those happen days apart through separate institutions; on a centralised crypto exchange they collapse into one balance update at the moment of the fill. Fees are where the cashflows get complicated: makers may be paid a rebate, takers pay, the rate depends on a volume tier, and the fee may be charged in the asset you receive, the one you pay with, or a third token.
objectives:
  - Describe execution, clearing and settlement, and how a centralised crypto venue collapses them
  - Tell maker from taker fills, and explain maker rebates and volume tiers
  - Post a fill whose fee is in the base asset, the quote asset or a third asset
  - Treat each fill, not each order, as the unit the ledger records
sources:
  - ['SEC: shortening the securities transaction settlement cycle (T+1)', 'https://www.sec.gov/newsroom/press-releases/2023-29']
  - ['Binance: spot trading fee rates and paying fees with BNB', 'https://www.binance.com/en/fee/schedule']
  - ['Coinbase Exchange: fees (maker and taker)', 'https://help.coinbase.com/en/exchange/trading-and-funding/exchange-fees']
---

> [!story] The fee nobody posted
> Kestrel's market-making strategy turned on "pay fees in the venue token" on Venue A to get a 25% discount. The ledger's fill handler only knew two fee assets, base and quote, so when a fill reported its fee in the venue token it posted no fee at all. For three weeks the venue-token balance drifted down by a few units a day while the ledger said it was unchanged, and the strategy's P&L looked about 0.03% better than it was. The reconciliation team found it when the venue-token balance was off by more than its alert threshold.

## Execution, clearing, settlement

In traditional markets a trade passes through three stages, often run by different institutions:

- **Execution**: buyer and seller are matched at a price, on an exchange or elsewhere. Both now have an obligation.
- **Clearing**: the obligations are worked out and usually **netted** (a broker that bought 1,000 shares and sold 800 of the same stock owes only 200). A central counterparty often steps between buyer and seller, so each faces the clearing house rather than each other.
- **Settlement**: the securities and cash actually change hands. US equities settle **T+1** (one business day after the trade) since May 2024; Europe and the UK are moving from T+2 to T+1. Until settlement, each side is exposed to the other failing.

On a **centralised crypto exchange**, the exchange holds both sides' assets in its own books. When orders match, one database transaction moves BTC from seller to buyer and USDT from buyer to seller. Execution, clearing and settlement happen together, in milliseconds, at the fill.

That doesn't remove the risk; it moves it. Your trade settled instantly, but only in the exchange's ledger. You're now exposed to the exchange itself until you withdraw, and settling to a wallet you control happens on-chain, which takes minutes. Perpetual swaps add one more twist: there's no asset to deliver, and the cashflows are P&L and funding payments settled into your margin balance over time (module 2). And off-exchange settlement, where your collateral sits with a custodian rather than the exchange, brings a settlement cycle back on purpose (module 4).

```predict
prompt: Kestrel buys 1 BTC on Venue A and the order fills. When can it sell that BTC on Venue A?
choices:
  - Immediately, because the fill already credited BTC to its available balance
  - After one business day, when the trade settles as it would for equities
  - After the BTC is confirmed on-chain into Venue A's wallet
  - After the end-of-day clearing run nets its trades for the day
answer: 0
reveal: |
  The venue settles the trade in its own books at the fill, so the BTC is available at once. Nothing moves on-chain: the coins stay in the venue's wallets, and only the venue's ledger changes owner. On-chain settlement happens if you withdraw.
```

## Maker and taker

Every fill has a **maker** side and a **taker** side:

- The **maker**'s order was resting on the order book and provided liquidity.
- The **taker**'s order arrived and matched against it, taking liquidity.

Venues charge takers more, because they want resting liquidity. A typical schedule starts around 0.10% for both on spot, and on derivatives around 0.02% maker and 0.05% taker; the rates fall as **VIP tiers** rise. A tier is usually based on your 30-day trading volume, sometimes on your holding of the venue's token, and is recalculated daily.

At high tiers, or on market-maker programmes, the maker fee can be **negative**: a **rebate**. The venue pays you for providing liquidity. A desk quoting both sides of a market may earn more from rebates than from the spread, which is why a silent change in fee tier is a real P&L event, and why the ledger records the rate actually charged on each fill rather than the rate the desk expected.

One order can produce several fills, some maker and some taker. A limit buy priced above the best ask fills immediately as taker against the asks it crosses, and the remainder rests on the book and later fills as maker. **The fill is the unit the ledger records**: each has its own id, quantity, price, liquidity flag, fee and fee asset.

```calc
title: Rebates at scale
prompt: Kestrel's market maker trades $400 million a day on Venue A, 90% of it as maker. Its tier pays a maker rebate of 0.005% and charges takers 0.03%. What is its net fee income per day, in dollars? (Negative means it pays.)
answer: 6000
unit: $
range: [5900, 6100]
steps: |
  Maker volume: 90% of $400M is $360M. The rebate is 0.005% of that: **$18,000 received**.

  Taker volume: $40M at 0.03%: **$12,000 paid**.

  Net: 18,000 − 12,000 = **$6,000 a day received**. A drop of one tier that turned the rebate into a 0.01% maker fee would swing this to −$48,000 a day, so the ledger and the reconciliation check the tier on every fill.
```

## Which asset the fee is charged in

This is where fill handlers break. The fee on a spot fill is charged in one of three assets, depending on the venue and your settings:

| Fee asset | Typical case | Example: buy 1 BTC at 60,000 USDT, 0.1% fee |
|---|---|---|
| **The asset you receive** (base, on a buy) | Many spot venues by default | You receive 0.999 BTC; the fee is 0.001 BTC |
| **The asset you pay with** (quote) | Some venues, and derivatives in the margin asset | You pay 60,060 USDT and receive 1 BTC |
| **A third asset** | The venue's own token, at a discount | You receive 1 BTC, pay 60,000 USDT and a fee in the venue token |

Take the third case, which is the one the interview asks about. Venue A charges 0.1%, with a 25% discount for paying in its token, VT, priced at 600 USDT. The fee is 0.1% × 60,000 = 60 USDT, discounted to 45 USDT, which is 45 / 600 = **0.075 VT**. The entry touches three assets and balances in each:

| Account | Asset | Debit | Credit |
|---|---|---|---|
| `Venue A:BTC:available` | BTC | 1 | |
| `Conversion:BTC` | BTC | | 1 |
| `Conversion:USDT` | USDT | 60,000 | |
| `Venue A:USDT:locked` | USDT | | 60,000 |
| `Trading fees:VT` | VT | 0.075 | |
| `Venue A:VT:available` | VT | | 0.075 |

The fee is an expense in VT. For P&L in dollars it's valued at the VT price at the time of the fill (45 USDT), and that valuation is stored with the fill, not recomputed later. If the desk runs out of VT, the venue falls back to charging in the base or quote asset, so the handler has to read the fee asset from every fill rather than assume it.

```sim
name: fees
key: b910
title: Price a fill
intro: 'Choose the side, maker or taker, the VIP tier and the fee asset, and see the fee, what you actually receive, and the journal entry the fill posts.'
challenges:
  - {text: 'Find a tier where a maker fill earns a rebate', metric: rebate, op: '==', value: 1}
  - {text: 'Buy as taker with the fee in the venue token, and read the three-asset entry', metric: thirdAsset, op: '==', value: 1}
  - {text: 'Buy with the fee in the base asset and see how much BTC you really receive', metric: baseFee, op: '==', value: 1}
takeaway: |
  The fee rate depends on whether the fill was maker or taker and on the tier, and at high tiers a maker fee can be a rebate. The fee asset decides which balances move: base and quote fees change what you receive or pay, and a third-asset fee adds a leg in a third asset. Record what each fill actually charged.
```

## What a fill handler must record

From every fill: the venue's fill id (for idempotency), order id, instrument, side, price, quantity, liquidity flag (maker or taker), fee amount, **fee asset**, and the time of the trade. From your own state: the dollar value of the fee at that time, the strategy or account it belongs to, and the lock it consumed.

Then the checks: the quantity × price matches the quote amount moved (within the venue's rounding), the fee rate implied by the fee matches the tier you expect, and the fee asset is one the handler knows. An unknown fee asset should be an alert, not a silently skipped leg.

```bug
title: A fill handler
prompt: Which lines would have hidden Kestrel's venue-token fees, or break in other ways?
lang: python
code: |
  def on_fill(f):
      base, quote = f.symbol.split('USDT')[0], 'USDT'
      legs = [(f'{f.venue}:{base}', base, +f.qty),
              (f'Conversion:{base}', base, -f.qty),
              ('Conversion:USDT', 'USDT', +f.qty * f.price),
              (f'{f.venue}:USDT:locked', 'USDT', -f.qty * f.price)]
      if f.fee_asset in (base, quote):
          legs += [('Trading fees', f.fee_asset, +f.fee), (f'{f.venue}:{f.fee_asset}', f.fee_asset, -f.fee)]
      post(legs)
bug: [2, 7, 9]
explain: |
  **Line 2** guesses base and quote by splitting the venue symbol, which fails for other quote assets and for symbols such as `BTC-USDT` or `XBTUSD`; use reference data (next lesson). **Line 7** drops any fee in a third asset without a word, which is exactly Kestrel's bug. **Line 9** posts with no fill id, so a replayed fill would be posted twice. The legs for buys also assume the fee isn't taken from the BTC received, which needs a check against the fill's fee asset.
fix: |
  def on_fill(f):
      inst = instruments.lookup(f.venue, f.symbol)        # canonical base, quote, precision
      legs = trade_legs(f, inst)                          # handles buy/sell and base/quote fees
      legs += fee_legs(f, inst)                           # any fee asset, valued at fill time
      if f.fee_asset not in inst.known_fee_assets:
          alert('unknown fee asset', f)
      post(legs, source=('fill', f.venue, f.fill_id))     # unique: a replay is a no-op
```

```interview
say: |
  "Say the desk buys 1 BTC at 60,000 USDT as taker on a venue that charges 0.1%, and it pays fees in the venue's token at a 25% discount, with the token at 600 USDT. The fee is 60 USDT, 45 after the discount, which is 0.075 tokens. The entry has three assets and balances in each: debit Venue BTC 1, credit Conversion BTC 1; debit Conversion USDT 60,000, credit Venue USDT locked 60,000, because the order had locked it; and debit Trading fees in the token 0.075, credit Venue token 0.075. I'd store the fee's dollar value at fill time, 45, for P&L, and key the entry on the venue's fill id. If the fee were in base, I'd receive 0.999 BTC; in quote, I'd pay 60,060 USDT."
followups:
  - q: Why record fees per fill instead of per order?
    a: An order can fill in many pieces, some maker and some taker, at different prices and even in different fee assets if the token balance runs out. The venue reports fees per fill, and reconciliation matches per fill.
  - q: How would you notice the venue silently changed your fee tier?
    a: Compute the implied rate from each fill's fee and notional and compare it with the expected rate for that tier and liquidity flag. Alert on a sustained difference, and reconcile against the venue's fee or commission history.
  - q: How does a fill on a crypto venue differ from one at a stock exchange in settlement terms?
    a: The venue holds both sides, so the fill is settled in its books immediately. The desk carries counterparty risk on the venue instead of on the other trader, until it withdraws, and on-chain settlement only happens then.
weak: |
  Debits BTC and credits USDT at the dollar value, ignores the fee or posts it in USDT regardless of what the venue charged, and treats the order as the unit.
strong: |
  Per-fill entries balanced in each asset through conversion accounts, the fee in the asset actually charged with its value at fill time, the lock consumed, the fill id as the idempotency key, and an alert for unknown fee assets or unexpected rates.
```

```questions
- kind: check
  prompt: Kestrel buys 1 BTC at 60,000 USDT, fee 0.1% paid in the venue token VT at a 25% discount, VT at 600 USDT. How much VT is the fee?
  choices:
    - text: 0.075 VT
      correct: true
    - text: 0.1 VT
      why: That's the fee before the 25% discount.
    - text: 0.075 BTC
      why: The fee is in VT, and 0.075 BTC would be worth 4,500 USDT.
    - text: 45 VT
      why: 45 is the fee in USDT. Divide by VT's price.
  explanation: 0.1% of 60,000 is 60 USDT, 45 after the discount, and 45 / 600 is 0.075 VT.
- kind: check
  prompt: A limit buy priced above the best ask fills part immediately and the rest later. How should the fee rates look?
  choices:
    - text: Taker for the immediate part, maker for the rest
      correct: true
    - text: All of it at the taker rate, since the order started as a taker
      why: Liquidity is decided per fill. The resting remainder fills as maker.
    - text: All of it at the maker rate, since it was a limit order
      why: A limit order that crosses the spread takes liquidity.
  explanation: Maker or taker is a property of each fill, not of the order.
- kind: check
  prompt: What happens to execution, clearing and settlement on a centralised crypto exchange?
  choices:
    - text: They happen together at the fill, in the exchange's own books
      correct: true
    - text: Settlement takes one business day, as it does for US equities
      why: The exchange holds both sides' assets, so there's nothing to wait for.
    - text: Settlement waits for the trade to be confirmed on-chain
      why: Trades between accounts on one exchange don't touch the chain.
  explanation: The exchange holds both sides, so the fill settles at once; the desk is exposed to the exchange instead.
- kind: fire
  prompt: What is a maker rebate?
  choices:
    - text: A negative fee paid to the maker
      correct: true
    - text: A refund of taker fees at the end of the month
      why: Rebates are paid per fill to makers.
    - text: A discount for paying fees in the venue's own token
      why: That's a separate discount.
  explanation: Venues pay for liquidity at high tiers or on maker programmes.
- kind: fire
  prompt: You buy 1 BTC and the fee is charged in the base asset. What arrives in your balance?
  choices:
    - text: Slightly less than 1 BTC
      correct: true
    - text: Exactly 1 BTC, and slightly more USDT is taken
      why: That's a fee in the quote asset.
    - text: Exactly 1 BTC, and the fee is billed monthly
      why: Spot fees are charged per fill.
  explanation: A base-asset fee comes out of what you receive.
- kind: fire
  prompt: What usually decides a venue's VIP fee tier?
  choices:
    - text: Your 30-day trading volume
      correct: true
    - text: The size of each individual order you place
      why: Tiers are account-level, recalculated daily.
    - text: How long the account has been open and verified
      why: Age doesn't set the tier.
  explanation: Tiers move with volume, so the rate charged can change from one day to the next.
- kind: fire
  prompt: A fill reports a fee in an asset the handler doesn't recognise. What should happen?
  choices:
    - text: Hold the fill and raise an alert
      correct: true
    - text: Post the fee in USDT instead, at the rate expected for the tier
      why: That invents a movement that didn't happen in USDT.
    - text: Post the trade legs and skip the fee leg, since fees are small
      why: That's how Kestrel's token balance drifted for three weeks.
  explanation: Never guess or skip; an unknown fee asset is an alert.
```
