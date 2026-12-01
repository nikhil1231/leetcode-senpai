---
id: perp-mechanics
category: instruments
skill: instruments
title: Mark price and funding
minutes: 16
summary: A perpetual has three prices. The last traded price is what the order book just did; the index is an average of spot prices on several venues; the mark price is the index adjusted by a damped basis. Venues use the mark for unrealised P&L and liquidations so one wild trade can't wipe out positions. Funding, paid between longs and shorts every few hours, keeps the perp near spot, and it lands in the ledger whether you trade or not.
objectives:
  - Tell last, index and mark price apart, and say what each is used for
  - Explain why liquidating on the mark price protects traders from a wick
  - Calculate a funding payment and say who pays whom
  - Post funding as a ledger entry with no trade behind it
sources:
  - ['Bybit: funding rate and funding fee', 'https://www.bybit.com/en/help-center/article/Introduction-to-Funding-Rate']
  - ['BitMEX: fair price marking', 'https://www.bitmex.com/app/fairPriceMarking']
---

> [!story] Five thousand dollars a day for nothing
> Kestrel's market-making strategy ended most days roughly flat on BTC perps, and the P&L report agreed. The venue balance didn't: it fell by a few thousand USDT every day. The fill handler was perfect; the missing money had no fills at all. It was **funding**: every 8 hours, while the market was keen to be long, Kestrel's long inventory paid the shorts, and nothing in the ledger listened for it.

## Three prices

A perpetual swap has no expiry, so nothing forces its price to meet spot. Venues publish three prices for it:

| Price | What it is | Used for |
|---|---|---|
| **Last** | The price of the most recent trade on this perp's order book | Your fills, charts |
| **Index** | A weighted average of the spot price on several large venues, with outliers dropped | The anchor for mark and funding |
| **Mark** | The index plus a smoothed, capped estimate of the perp's premium to it | Unrealised P&L, margin and liquidation |

The last price can jump for a moment when one large order clears out the book: a **wick**. The index can't, because it averages many venues. The mark follows the index and only lets the perp's premium in slowly and within limits, so it moves with the market but not with a single trade.

## Why liquidations use the mark

Kestrel is long 10 BTC at 60,000 with 60,000 USDT of isolated margin (10x), and the venue's maintenance margin is 0.5% of the position's value. The position is liquidated when its margin falls to maintenance:

`60,000 + 10 × (P − 60,000) = 0.005 × 10 × P`, which gives **P ≈ 54,271**.

At hour 5 a forced seller dumps into a thin book, and the last price touches 52,800 for one second before bouncing back. The index, across several venues, only dips to about 59,500, and the mark to about 59,440.

If the venue liquidated on the last price, Kestrel's position would be closed at the bottom of a wick that lasted a second, and anyone who wanted to could cause that on purpose with one large order. Liquidating on the mark price means a position is closed only when the market as a whole has moved.

```predict
prompt: Kestrel is long 10 BTC at 60,000 with a liquidation price of 54,271. A wick takes the last price to 52,800 for one second; the index and mark stay near 59,500. What happens on a venue that liquidates on mark price?
choices:
  - Nothing; the mark never reached 54,271, so the position stays open
  - The venue liquidates it at 52,800, the lowest traded price that second
  - The venue liquidates half of it, as last and mark disagree
  - The venue liquidates it at 54,271, the liquidation price
answer: 0
reveal: |
  Liquidation compares the **mark** price with the liquidation price. The mark follows the index, which averages several spot venues, so a one-second wick on this perp's book doesn't move it much. The position survives. Kestrel's unrealised P&L also uses the mark, so the wick doesn't show up as a loss in the ledger either.
```

## Funding

**Funding** is a payment between the holders of long and short positions, made every 8 hours on most venues (some use 1 or 4 hours). The venue only passes it on; it isn't a fee.

- When the perp trades above the index (more people want to be long), the funding rate is **positive** and **longs pay shorts**.
- When it trades below, the rate is **negative** and **shorts pay longs**.

The payment is the position's value at the mark price times the rate:

`funding = position size × mark price × funding rate`

Long 10 BTC with a mark of 60,000 and a rate of +0.01%: 10 × 60,000 × 0.0001 = **60 USDT** paid. That's 180 USDT a day, or about 11% a year of the position's value at that rate, and rates of +0.05% or more are common when the market is crowded.

Funding is the reason a perp stays near spot. If the perp is above the index, longs pay, which makes holding a long less attractive and holding a short more attractive, until the gap closes.

```calc
title: A day of funding
prompt: Kestrel holds a 25 BTC long on a perp with a mark of about 60,000 all day. The funding rate is +0.03% at each of the three 8-hour payments. How much does it pay in a day, in USDT?
answer: 1350
unit: USDT
tolerance: 5
steps: |
  One payment: 25 × 60,000 × 0.0003 = **450 USDT**. Three a day: **1,350 USDT**. Over a month that's about 40,000 USDT, with no trades at all, which is exactly what Kestrel's ledger was missing.
```

## Funding in the ledger

Funding is a cash movement with no fill behind it, so a ledger that only listens for fills misses it. It needs its own handler, fed from the venue's funding history or its account stream, and its own entry. A payment:

| Account | Debit | Credit |
|---|---|---|
| `Funding expense:BTCUSDT-PERP` | 60 | |
| `Venue A:USDT:available` | | 60 |

A receipt is the mirror: debit the venue balance, credit `Funding income`. Key each entry on the venue's funding id or on (instrument, funding time), so a replay doesn't post it twice. Keep funding in its own accounts, separate from trading P&L: it's one of the lines a desk's P&L attribution reports on its own (two lessons on).

```sim
name: funding
key: b910
title: Mark price and funding through a day
intro: 'A 10 BTC position at 10x on a BTCUSDT perp. Drag through 24 hours: the last price wicks at hour 5, and funding is paid every 8 hours. Switch what the venue liquidates on and the funding rate.'
challenges:
  - {text: 'Get the long liquidated by the wick by liquidating on last price', metric: wickLiquidated, op: '==', value: 1}
  - {text: 'Get through the wick on mark price', metric: survivedOnMark, op: '==', value: 1}
  - {text: 'Find a setting where Kestrel receives funding instead of paying it', metric: received, op: '==', value: 1}
takeaway: |
  The last price can spike on one trade; the index averages several spot venues; the mark follows the index with a damped premium. Venues use the mark for unrealised P&L and liquidations so a wick can't close positions. Funding is paid between longs and shorts every few hours on the position's value at mark, and it's a ledger entry with no fill behind it.
```

```timeline
title: Kestrel's long through one funding period
lanes: [Kestrel, Venue A, Ledger]
state: {position: 'long 10 BTC', paid: '0'}
steps:
  - {lane: Kestrel, to: Venue A, text: 'Holds long 10 BTC; makes no trades this period'}
  - {lane: Venue A, to: Venue A, text: '08:00: funding rate fixed at +0.01%, mark 60,000'}
  - {lane: Venue A, to: Kestrel, text: 'Deducts 60 USDT from the wallet and pays it to shorts', set: {paid: '60'}}
  - {lane: Venue A, to: Ledger, text: 'Publishes a funding record on the account stream'}
  - {lane: Ledger, to: Ledger, text: 'Fill handler ignores it: it is not a fill'}
find:
  prompt: Which step is where Kestrel's ledger lost the money?
  answer: 4
  explain: |
    The venue did its part: it charged the funding and reported it. The ledger only had a fill handler, so a cash movement with no fill was dropped, and the venue balance drifted below the ledger by 60 USDT each period. A funding handler, keyed on the funding id, posts it as an expense.
```

```interview
say: |
  "A perp has three prices. Last is the latest trade on its own book and can wick on one big order. Index is a weighted average of spot on several venues with outliers removed. Mark is the index plus a damped, capped premium, and the venue uses it for unrealised P&L and liquidations, so a one-second wick or a deliberate push on one book can't liquidate everyone. Funding is a payment between longs and shorts every 8 hours on most venues: position times mark times rate. Positive means longs pay. In the ledger it's its own entry with no fill behind it, debit funding expense, credit the venue balance, keyed on the funding id, and kept apart from trading P&L so attribution can report it."
followups:
  - q: How is the funding rate set?
    a: From the perp's premium to the index over the period, plus a small interest-rate term, clamped to a cap. The details vary by venue; the ledger takes the rate and amount the venue reports.
  - q: Can a desk lose money on funding while its trading P&L is zero?
    a: Yes. A market maker that tends to hold inventory on the crowded side pays funding every period without a single trade, which is why it's reported separately.
  - q: What does the ledger use to value an open perp position?
    a: The mark price, the same as the venue, so unrealised P&L and margin agree with what the venue will act on.
weak: |
  Thinks the last price drives liquidation, can't say who pays funding, and expects every cash movement to come from a fill.
strong: |
  Separates last, index and mark with their uses, computes funding with the sign right, and posts it through its own handler and accounts.
```

```questions
- kind: check
  prompt: Why do venues liquidate on the mark price rather than the last price?
  choices:
    - text: A wick on one book can't close positions if mark follows the index
      correct: true
    - text: The mark updates more often than the last price
      why: The last price changes with every trade; the mark is smoothed.
    - text: The mark already includes the funding still to be paid
      why: Funding is a separate payment, not part of the mark.
  explanation: Mark protects against wicks and manipulation of a single order book.
- kind: check
  prompt: The funding rate is −0.02% and Kestrel is short 5 BTC at a mark of 60,000. What happens at the funding time?
  choices:
    - text: Kestrel pays 60 USDT to the longs
      correct: true
    - text: Kestrel receives 60 USDT from the longs
      why: A negative rate means shorts pay longs.
    - text: Nothing, as funding only applies to long positions
      why: Both sides take part; one pays, the other receives.
  explanation: 5 × 60,000 × 0.0002 = 60, paid by the short when the rate is negative.
- kind: check
  prompt: Kestrel's venue balance falls slowly each day with no fills to explain it. What should the ledger be listening for?
  choices:
    - text: Funding records on the account stream or funding history
      correct: true
    - text: Mark price updates, posted as balance changes
      why: Mark changes unrealised P&L but moves no cash.
    - text: Changes to the index, posted as a basis adjustment
      why: The index is a reference price; it doesn't move money.
  explanation: Funding moves cash without a trade.
- kind: fire
  prompt: What is the index price of a perpetual?
  choices:
    - text: A weighted average of spot prices on several venues
      correct: true
    - text: The price of the last trade on the perp's own order book
      why: That's the last price.
    - text: The perp's price plus the next funding payment
      why: Funding isn't part of any published price.
  explanation: The index anchors both mark and funding.
- kind: fire
  prompt: The perp trades well above the index. What is the funding rate likely to be?
  choices:
    - text: Positive, so longs pay shorts
      correct: true
    - text: Negative, so shorts pay longs
      why: Negative funding comes with the perp below the index.
    - text: Zero until the perp returns to the index
      why: Funding is what pushes it back.
  explanation: Paying to be long makes longs less attractive and closes the gap.
- kind: fire
  prompt: What price does a venue use for an open perp's unrealised P&L?
  choices:
    - text: Mark price
      correct: true
    - text: Last price
      why: Last can wick; mark is used for valuation and margin.
    - text: Entry price
      why: At entry price the unrealised P&L would always be zero.
  explanation: The ledger should use the same price as the venue.
```
