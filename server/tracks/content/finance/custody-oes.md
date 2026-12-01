---
id: custody-oes
category: custody
skill: custody
title: Custody and off-exchange settlement
minutes: 16
summary: Money left on an exchange is a loan to the exchange. After FTX's collapse in 2022, trading firms moved to keep as little as possible there. Off-exchange settlement lets a desk keep its assets in segregated accounts at a custodian while the exchange mirrors them as trading credit, and settles profit and loss between the two on a regular cycle. What's left at risk is mostly the profit made since the last settlement, and the ledger has to track custody balances, mirrored credit and unsettled P&L as separate things.
objectives:
  - Explain why assets on an exchange are counterparty risk, with FTX as the case
  - Describe how off-exchange settlement works between custodian, exchange and desk
  - Calculate what remains at risk under OES and how the settlement cycle changes it
  - Record custody balances, mirrored credit and unsettled P&L in the ledger
sources:
  - ['Copper: ClearLoop', 'https://copper.co/en/products/clearloop']
  - ['Ceffu: institutional custody and MirrorX off-exchange settlement', 'https://www.ceffu.com/']
  - ['Wikipedia: Bankruptcy of FTX', 'https://en.wikipedia.org/wiki/Bankruptcy_of_FTX']
---

> [!story] The Friday it couldn't withdraw
> In November 2022 an exchange where several of Kestrel's peers kept most of their collateral stopped processing withdrawals. Their positions were hedged and their P&L was positive. None of it mattered: the money was the exchange's to give back, and the exchange didn't have it. Ripple's treasury asked Kestrel a simple question the next Monday: how much of our money is sitting on an exchange right now, and what would we lose if one of them did the same?

## Money on an exchange is a loan to it

When Kestrel deposits USDT at a centralised exchange, the exchange holds the asset in its own wallets and owes Kestrel a balance. That's **counterparty risk**: Kestrel can only get its money back if the exchange is willing and able to pay. Most exchanges aren't banks with deposit insurance, and some, it turned out, weren't keeping customer assets separate at all.

A desk's answer has three parts:

1. Keep as little on any exchange as trading needs, and limit it per venue (previous module's concentration limit).
2. Keep the rest with a **qualified custodian**, in accounts segregated from the custodian's own assets.
3. Where possible, trade on the exchange **without** moving assets there at all: off-exchange settlement.

## Off-exchange settlement

**Off-exchange settlement (OES)** keeps the desk's collateral at a custodian and lets the exchange treat it as if it were deposited. Copper's ClearLoop and Binance's Ceffu MirrorX are examples. The usual shape:

1. Kestrel holds assets in a segregated account at the custodian and **pledges** some of them to an exchange.
2. The custodian locks the pledged assets, so Kestrel can't withdraw them while they're pledged, and the exchange **mirrors** them as trading credit in Kestrel's account there.
3. Kestrel trades on the exchange as normal. Profit and loss build up on the exchange.
4. On a **settlement cycle**, daily or more often, the two sides settle the net P&L: if Kestrel made money, the exchange pays it into the custodian account; if Kestrel lost, the custodian pays the exchange from the pledged assets.
5. If the exchange fails, the custodian releases the pledged assets back to Kestrel. If Kestrel defaults, the custodian releases what's owed to the exchange.

What's at risk to the exchange is now only what it owes and hasn't settled: profit made since the last settlement, plus anything Kestrel still deposited directly.

```predict
prompt: Kestrel has 50m of capital, all pledged through OES, settles daily, and makes about 300,000 a day on the exchange. The exchange stops paying just before a settlement. What does Kestrel stand to lose, roughly?
choices:
  - About 300,000, the unsettled profit
  - About 50m, everything that backed the trading
  - Nothing, because the custodian holds all of it
  - About 150,000, half a day's profit on average
answer: 0
reveal: |
  The 50m stays at the custodian and comes back when the pledge is released. What the exchange owes and hasn't paid is the day's profit, about 300,000 in the worst case just before settlement. On an average day it's about half that, but the worst case is what a limit should be set on. A shorter cycle shrinks it.
```

```sim
name: oes
key: b910
title: What an exchange failure would cost
intro: 'Kestrel has 50m of capital and makes about 300,000 a day on one exchange. Choose how much goes through off-exchange settlement and how often it settles, then fail the exchange.'
challenges:
  - {text: 'Fail the exchange with at least 90% through OES and settlement every 8 hours or more often', metric: failedWithOes, op: '==', value: 1}
takeaway: |
  Assets deposited on an exchange are a loan to it. With off-exchange settlement the assets stay at a custodian and are mirrored as trading credit; what's left at risk is direct deposits and the profit made since the last settlement, so the settlement cycle sets the size of the exposure.
```

## In the ledger

OES changes what the books need to say about where money is. Kestrel's ledger keeps:

| Account | What it is |
|---|---|
| `Custodian:USDT` (available) | At the custodian, free to withdraw or pledge |
| `Custodian:USDT:pledged:Venue A` | Locked at the custodian behind Venue A's credit; still Kestrel's asset |
| `Venue A:credit` (memo) | The trading credit Venue A shows; not an extra asset |
| `Unsettled P&L:Venue A` | What Venue A owes Kestrel, or Kestrel owes it, since the last settlement |
| `Venue A:USDT` | Anything deposited directly |

A pledge is a move from available to pledged at the custodian: an entry between two of Kestrel's own accounts, like locking funds behind an order (Module 1). The mirrored credit is a **memo** balance: it must not be added to assets, or the 50m is counted twice. Trading P&L on the venue goes to the unsettled account as a receivable or a payable. Settlement closes it: the custodian balance moves by the settled amount, and the unsettled account returns to zero.

The settlement statement from the custodian and the exchange's P&L report are two more sources to reconcile against (two lessons on).

```sort
prompt: Where does each item belong in Kestrel's books under OES?
buckets: [An asset of Kestrel's, A memo balance, A receivable or payable]
items:
  - {text: '40m USDT pledged to Venue A, held at the custodian', bucket: 0, why: 'It is still Kestrel''s asset, just locked.'}
  - {text: 'Venue A shows 40m of trading credit', bucket: 1, why: 'It mirrors the pledge; counting it as an asset would double it.'}
  - {text: 'Profit of 280,000 on Venue A since this morning''s settlement', bucket: 2, why: 'Venue A owes it until the next settlement.'}
  - {text: '2m USDT deposited directly on Venue A', bucket: 0, why: 'A balance at the venue, and exposed to it.'}
```

```interview
say: |
  "Assets deposited on an exchange are an unsecured loan to it; FTX showed what that means. Off-exchange settlement keeps collateral in a segregated custodian account, pledged to the exchange, which mirrors it as trading credit. P&L builds up on the exchange and is settled with the custodian on a cycle, daily or faster. If the exchange fails, the custodian releases the pledge back. The exposure left is direct deposits plus profit since the last settlement: with 50m pledged and 300,000 a day, about 300,000 worst case, and a shorter cycle cuts it. In the ledger I'd keep custodian available and pledged as assets, the venue's credit as a memo so it's not double-counted, unsettled P&L as a receivable or payable per venue, and settlement entries that move the custodian balance and clear the receivable, reconciled against the custodian's statement."
followups:
  - q: What risk does OES add?
    a: Custodian risk, and operational dependence on the custodian and the link to each exchange. The custodian should be regulated and keep client assets segregated, and the legal terms must say what happens to pledged assets in each failure.
  - q: Why not just withdraw everything from exchanges each night?
    a: Withdrawals take time, cost fees and can be queued or paused exactly when you need them. OES keeps the assets off the exchange without moving them back and forth.
  - q: What if Kestrel loses money on the exchange?
    a: The unsettled account is a payable. At settlement the custodian pays the exchange from the pledged assets, and the pledge shrinks by that amount.
weak: |
  Counts the exchange's mirrored credit as an extra asset, or says OES removes all risk.
strong: |
  Explains the pledge, mirror and settlement cycle, sizes the remaining exposure with numbers, and separates assets, memo balances and unsettled P&L in the ledger.
```

```questions
- kind: check
  prompt: Under OES, where are Kestrel's pledged assets?
  choices:
    - text: In a segregated account at the custodian
      correct: true
    - text: In the exchange's wallets, flagged as pledged
      why: The point of OES is that they never move to the exchange.
    - text: Split between the custodian and the exchange
      why: The exchange holds only a mirrored credit.
  explanation: The exchange mirrors them as trading credit.
- kind: check
  prompt: Kestrel switches its OES settlement from weekly to every 8 hours. What happens to its exposure to the exchange?
  choices:
    - text: Unsettled profit at risk falls 21-fold
      correct: true
    - text: Nothing, since the pledged assets were never at risk
      why: The unsettled profit is at risk, and it scales with the cycle.
    - text: It rises, because more settlements mean more transfers
      why: Settlement moves less money more often; exposure falls.
  explanation: 168 hours down to 8 is a factor of 21.
- kind: check
  prompt: The ledger adds Venue A's mirrored credit of 40m to Kestrel's assets. What's wrong?
  choices:
    - text: The 40m is counted twice
      correct: true
    - text: The credit should be recorded as a liability
      why: It's not owed to anyone; it's a memo of the pledge.
    - text: The credit should be valued at the venue's haircut
      why: Haircuts apply to margin, but the problem is double counting.
  explanation: The asset is the pledged balance at the custodian.
- kind: fire
  prompt: What is the main exposure left under off-exchange settlement?
  choices:
    - text: Profit made since the last settlement
      correct: true
    - text: The whole pledged amount
      why: The custodian releases it if the exchange fails.
    - text: The exchange's insurance fund
      why: That covers liquidations, not exchange failure.
  explanation: Plus anything still deposited directly.
- kind: fire
  prompt: What does pledging assets to an exchange do at the custodian?
  choices:
    - text: Locks them so Kestrel can't withdraw them
      correct: true
    - text: Moves them to the exchange's wallet
      why: They stay at the custodian.
    - text: Converts them into the exchange's token
      why: Nothing is converted.
  explanation: The lock is what lets the exchange trust the mirrored credit.
- kind: fire
  prompt: How should unsettled P&L on a venue be recorded?
  choices:
    - text: As owed to or by that venue
      correct: true
    - text: As cash held at the custodian
      why: It hasn't been settled to the custodian yet.
    - text: Not at all until settlement
      why: Then the books wouldn't show what's at risk.
  explanation: Settlement clears it into the custodian balance.
```
