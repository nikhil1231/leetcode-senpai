---
id: positions-pnl
category: instruments
skill: instruments
title: Positions and P&L
minutes: 17
summary: Profit and loss splits into realised, from positions you've closed, and unrealised, from what you still hold valued at mark. How much of it counts as realised depends on the cost-basis method, weighted average cost or first in, first out. A desk also has to explain its P&L, line by line, as trading, fees, funding, borrow interest and the translation into its reporting currency, or no one can tell a working strategy from a lucky one.
objectives:
  - Separate realised from unrealised P&L and say what moves each
  - Work out cost basis under weighted average cost and FIFO, and why the totals agree
  - Break a day's P&L into trading, fees, funding, interest and currency translation
  - Explain why a USDT balance needs a USD value in the reporting currency
sources:
  - ['Wikipedia: Mark-to-market accounting', 'https://en.wikipedia.org/wiki/Mark-to-market_accounting']
  - ['IFRS 9 and fair value through profit or loss (overview)', 'https://www.ifrs.org/issued-standards/list-of-standards/ifrs-9-financial-instruments/']
  - ['Wikipedia: FIFO and LIFO accounting', 'https://en.wikipedia.org/wiki/FIFO_and_LIFO_accounting']
---

> [!story] The strategy that made money and lost it
> Kestrel's quarterly report showed the arbitrage strategy up $400,000. Its lead was delighted until Ripple's finance team asked where it came from. Trading had made $610,000. Fees had cost $140,000, funding $95,000 and borrow interest $30,000, and $55,000 more had come from USDT trading slightly above a dollar on the reporting date. Without that last line, the strategy had made about half what everyone thought, and a third of it depended on nothing Kestrel controlled.

## Realised and unrealised

**Realised P&L** comes from positions you have closed: you sold BTC for more than it cost. It's final, it's in cash, and it moves into the ledger as revenue or a loss when the closing fill is posted.

**Unrealised P&L** is what the positions you still hold are worth at the current mark price, minus what they cost. It changes every time the mark moves, and it isn't cash yet. The ledger either posts a mark-to-market entry at each valuation time (debit or credit an unrealised P&L account against a revaluation account) or computes it on the fly from positions and marks; either way it's reported apart from realised.

Both depend on one number: the **cost basis** of what you hold.

## Cost basis: average or first in, first out

Kestrel buys 1 BTC at 60,000, then 1 BTC at 64,000, then sells 1 BTC at 66,000. The mark is now 63,000. What did the sold bitcoin cost?

**Weighted average cost (WAC)** pools every purchase. Two BTC cost 124,000, so each cost 62,000. The sale realises 66,000 − 62,000 = **4,000**. The BTC still held cost 62,000, so its unrealised P&L at 63,000 is **+1,000**.

**First in, first out (FIFO)** sells the oldest lot first. The sale realises 66,000 − 60,000 = **6,000**. The BTC still held is the 64,000 lot, so its unrealised P&L is **−1,000**.

| Method | Realised | Unrealised | Total |
|---|---|---|---|
| WAC | +4,000 | +1,000 | +5,000 |
| FIFO | +6,000 | −1,000 | +5,000 |

The total is the same; the method only decides how much of it counts as realised now. For tax and for some accounting standards the choice matters and must be consistent; for a trading desk's risk it doesn't change anything. Most desks use WAC for positions, because it's one number per position and cheap to update on every fill; FIFO needs a queue of lots.

```predict
prompt: Kestrel buys 2 ETH at 3,000 and then 2 ETH at 3,400, and sells 2 ETH at 3,300. What is the realised P&L under FIFO, and under WAC?
choices:
  - FIFO +600, WAC +200
  - FIFO +200, WAC +600
  - FIFO −200, WAC +200
  - Both +600; the method only changes unrealised P&L
answer: 0
reveal: |
  FIFO sells the 3,000 lot: 2 × (3,300 − 3,000) = **+600**. WAC pools 4 ETH at an average of 3,200: 2 × (3,300 − 3,200) = **+200**. The 400 difference is still there under WAC, as unrealised P&L on the 2 ETH it holds at 3,200 instead of 3,400.
```

```sim
name: costbasis
key: b910
title: Average cost against FIFO
intro: 'Start from the lesson''s three trades, then buy and sell more at any price and move the mark. Both methods are shown side by side.'
challenges:
  - {text: 'See the two methods give different realised P&L', metric: differs, op: '==', value: 1}
  - {text: 'Sell everything and see the two methods agree', metric: flat, op: '==', value: 1}
takeaway: |
  Realised P&L comes from closed positions; unrealised from what's held, at mark. Average cost and FIFO split the same total differently between them. Once the position is flat, the methods agree, because every lot has been sold.
```

## Explaining P&L: attribution

A desk's P&L for a day is one number, but nobody can act on one number. **P&L attribution** splits it into the reasons it happened. For a crypto desk the usual lines are:

| Line | Where it comes from |
|---|---|
| **Trading** | Realised and unrealised P&L from price moves on positions |
| **Fees and rebates** | Every fill's fee or rebate, in the asset it was charged in |
| **Funding** | Perp funding paid and received |
| **Borrow interest** | Interest on margin loans and negative balances |
| **Currency translation** | The change in value of non-dollar balances when they're expressed in the reporting currency |

Because each of these already has its own accounts in the ledger (from the earlier lessons), attribution is mostly a report over those accounts for the period. That's a strong reason to keep funding, fees and interest out of trading P&L when you post them.

## The reporting currency

Kestrel reports in US dollars, but it holds USDT, USDC, BTC and ETH. Each balance is valued in dollars at a price for that moment. USDT is usually close to a dollar, not exactly: at 1.0008, a 50m USDT balance is worth 40,000 dollars more than at 1.0000, without a single trade. That's **currency translation**, and a report that values USDT at exactly 1 hides it inside trading P&L.

The same applies to fees paid in a venue token or BTC: they're recorded in the asset charged, and valued in dollars at the time they were charged.

```calc
title: Translation on a stablecoin balance
prompt: Kestrel holds 30,000,000 USDT. Yesterday's valuation used 0.9996 dollars per USDT and today's uses 1.0003. How many dollars of P&L is currency translation, with no trades?
answer: 21000
unit: $
tolerance: 50
steps: |
  The price moved by 1.0003 − 0.9996 = 0.0007 dollars per USDT. 30,000,000 × 0.0007 = **$21,000**. That's real P&L in the reporting currency, and it belongs on its own line, not inside trading.
```

```order
prompt: Put the steps of producing Kestrel's daily P&L in order.
items:
  - Fix a cut-off time and the marks and prices to value at
  - Take positions and balances as of the cut-off from the ledger
  - Value open positions at mark for unrealised P&L
  - Sum realised P&L, fees, funding and interest from their accounts
  - Value every balance in dollars and compute currency translation
  - Check the lines add up to the change in total equity
explain: |
  Everything is valued as of one cut-off, so the lines are consistent. The last step is the check that nothing is missing: the attribution lines must add up to the change in the desk's total equity in dollars, or something was posted to the wrong place or not at all.
```

```interview
say: |
  "Realised P&L comes from closed positions and is final; unrealised is open positions at mark minus their cost basis. The basis method decides the split: weighted average cost pools purchases, FIFO sells the oldest lot first. Buy 1 at 60k, 1 at 64k, sell 1 at 66k, mark 63k: WAC realises 4,000 with 1,000 unrealised, FIFO realises 6,000 with minus 1,000 unrealised, same 5,000 total. For attribution, I'd keep trading, fees and rebates, funding, borrow interest and currency translation in separate accounts, so each line is a report over its accounts for the period. Translation matters because USDT isn't exactly a dollar. And the lines must add up to the change in total equity in dollars, which is the check that nothing was missed."
followups:
  - q: Which cost-basis method would you use for a market-making book?
    a: Average cost. It's one number per position, cheap to update on every fill, and the desk's decisions don't depend on the split. Tax or regulatory reporting might need FIFO separately, computed from the same fills.
  - q: Is funding part of trading P&L?
    a: It's a cost of holding the position, but report it on its own line. A strategy can look profitable on price and lose on funding.
  - q: How do you value a fee paid in BTC?
    a: Record it in BTC, as charged, and value it in dollars at the price at the time of the fill.
weak: |
  Reports one P&L number, values USDT at exactly a dollar, and can't say how the cost basis affects realised P&L.
strong: |
  Defines realised and unrealised, works both cost-basis methods with numbers, lists the attribution lines and checks they sum to the change in equity.
```

```questions
- kind: check
  prompt: Kestrel buys 1 BTC at 50,000 and 1 BTC at 70,000, then sells 1 BTC at 65,000. What is the realised P&L under weighted average cost?
  choices:
    - text: +5,000
      correct: true
    - text: +15,000, from the first lot at 50,000
      why: That's FIFO, which sells the oldest lot first.
    - text: −5,000, from the last lot at 70,000
      why: That would be last in, first out.
  explanation: The average cost is 60,000, so selling at 65,000 realises 5,000.
- kind: check
  prompt: Under WAC and FIFO, the same trades give different realised P&L. What about the total?
  choices:
    - text: The total is the same; only the split differs
      correct: true
    - text: FIFO's total is higher when prices are rising
      why: FIFO realises more when prices rise, but leaves less unrealised.
    - text: WAC's total is lower because it averages away gains
      why: Averaging moves P&L between realised and unrealised, not out of the total.
  explanation: Realised plus unrealised equals current value minus total cost either way.
- kind: check
  prompt: USDT moves from 0.9998 to 1.0004 dollars overnight and Kestrel holds 10m USDT. Where does the change in its dollar value belong?
  choices:
    - text: Currency translation
      correct: true
    - text: Trading P&L, since USDT is an asset Kestrel holds
      why: Kestrel didn't trade it; the reporting value moved.
    - text: Nowhere, because USDT is treated as exactly a dollar
      why: It isn't exactly a dollar, and 6,000 dollars is real.
  explanation: Translation is the change in value of non-reporting-currency balances.
- kind: fire
  prompt: What is unrealised P&L?
  choices:
    - text: Open positions at mark minus their cost basis
      correct: true
    - text: Profit on closed positions not yet withdrawn
      why: Closed positions are realised, whatever the balance's location.
    - text: Fees and funding not yet posted to the ledger
      why: Those are missing entries, not unrealised P&L.
  explanation: It changes with every mark until the position is closed.
- kind: fire
  prompt: Which check tells you the attribution lines are complete?
  choices:
    - text: They add up to the change in total equity
      correct: true
    - text: Each line is positive for a profitable strategy
      why: A profitable strategy can still pay fees and funding.
    - text: The trading line matches the venue's P&L screen
      why: That checks one line, not whether any are missing.
  explanation: Anything missing shows up as a difference.
- kind: fire
  prompt: Why do many desks use weighted average cost for positions?
  choices:
    - text: One number per position, cheap to update on each fill
      correct: true
    - text: It always gives a higher realised P&L than FIFO
      why: Which is higher depends on the order of prices.
    - text: Accounting rules forbid FIFO for crypto assets
      why: FIFO is allowed and common for tax.
  explanation: FIFO needs a queue of lots per position.
```
