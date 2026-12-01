---
id: balance-states
category: ledgers
skill: ledgers
title: The balance state machine
minutes: 16
summary: One number per venue and asset isn't enough. A desk needs to know how much is free to trade, how much is reserved behind open orders, how much is between venues, and how much is borrowed. Each state is its own ledger account, moves between them are journal entries, and a transfer between venues sits in an in-transit suspense account until it arrives.
objectives:
  - Split a venue balance into available, locked, in-transit and borrowed, and say what moves money between them
  - Model each state as a sub-account so every move is a balanced entry
  - Write the journal entries for a cross-venue transfer, including its network fee
  - Use invariants between the states to catch bugs and stuck transfers
sources:
  - ['Binance API: account information (free and locked balances)', 'https://developers.binance.com/docs/binance-spot-api-docs/rest-api/account-endpoints']
  - ['Coinbase Exchange API: accounts (balance, available, hold)', 'https://docs.cdp.coinbase.com/exchange/reference/exchangerestapi_getaccounts']
  - ['Modern Treasury: Accounting for developers, part II (pending and posted)', 'https://www.moderntreasury.com/journal/accounting-for-developers-part-ii']
---

> [!story] Money that was in two places at once
> Kestrel moved 100,000 USDT from Venue A to Venue B to fund an arbitrage. Its ledger subtracted the money from Venue A when the withdrawal was sent and added it to Venue B at the same moment, because "it's on its way". For forty minutes the blockchain hadn't confirmed it, Venue B showed nothing, and the risk system happily let traders spend 100,000 USDT on Venue B that wasn't there. Several orders were rejected by the venue; one strategy kept retrying and hit a rate limit. Nothing was lost, but the ledger had claimed the money was somewhere it wasn't.

## Four states of one balance

Every exchange reports at least two numbers per asset: what's **free** and what's **locked** (some call it on hold). A trading desk's ledger tracks more:

| State | Meaning | What moves money in and out |
|---|---|---|
| **Available** | Free to trade or withdraw | Deposits arrive, fills credit it, orders lock it, withdrawals take it |
| **Locked** (reserved) | Held by the venue behind open orders | An order locks it; a fill consumes it; a cancel releases it |
| **In transit** | Left one place, not yet arrived at another | A withdrawal sends it; the deposit's confirmation clears it |
| **Borrowed** | Owed to the venue, shown as a negative balance or a loan | Margin borrowing, auto-borrow on a short; repaid later, with interest |

The venue's total for an asset is available plus locked. The desk's **equity** in that asset is total minus borrowed. In-transit money belongs to the desk but sits at no venue, which is exactly why it needs its own place in the books.

## Each state is an account

Model each state as a sub-account: `Venue A:USDT:available`, `Venue A:USDT:locked`, `Borrowed:Venue A:USDT`, `In transit:USDT`. Then every state change is an ordinary balanced entry, and all the double-entry guarantees apply.

Placing a limit buy for 1 BTC at 60,000 USDT moves 60,000 USDT from available to locked:

| Account | Debit | Credit |
|---|---|---|
| `Venue A:USDT:locked` | 60,000 | |
| `Venue A:USDT:available` | | 60,000 |

Nothing left the venue, so the total is unchanged. When the order fills, the trade entry credits `locked` instead of `available`, so the reservation is consumed. If it's cancelled, the mirror entry moves the money back. A partial fill consumes part of the lock, and the rest stays locked until the order fills or is cancelled.

Some desks don't post lock entries and instead compute locked from open orders. That's fine if the open-order book is exact; but posting them means "available" is a real balance you can check against the venue's `free` field, which catches stale locks from orders the system thinks are cancelled.

```predict
prompt: Kestrel has 100,000 USDT available on Venue A and places a buy for 1 BTC at 60,000. Half the order fills, at 60,000. What are available and locked now, ignoring fees?
choices:
  - Available 40,000 USDT, locked 30,000 USDT, plus 0.5 BTC available
  - Available 70,000 USDT, locked 0 USDT, plus 0.5 BTC available
  - Available 40,000 USDT, locked 60,000 USDT, plus 0.5 BTC locked
  - Available 100,000 USDT, locked 0 USDT, until the order completes
answer: 0
reveal: |
  The order locked 60,000, leaving 40,000 available. The half fill consumed 30,000 of the lock and credited 0.5 BTC to available. The other 30,000 stays locked behind the half that's still open. The lock is released only by the rest of the fill or a cancel.
```

## In transit: the suspense account

A **suspense account** holds money whose final home isn't settled yet. For transfers it's usually called in transit, and it's what Kestrel's first ledger was missing.

The 100,000 USDT transfer from Venue A to Venue B, with a 1 USDT network fee charged by Venue A on top, takes two entries at two different times.

**When the withdrawal is sent** (Venue A confirms it and gives a transaction hash):

| Account | Asset | Debit | Credit |
|---|---|---|---|
| `In transit:USDT` | USDT | 100,000 | |
| `Network fees:USDT` | USDT | 1 | |
| `Venue A:USDT:available` | USDT | | 100,001 |

**When the deposit is credited** (Venue B has seen enough confirmations and shows the funds):

| Account | Asset | Debit | Credit |
|---|---|---|---|
| `Venue B:USDT:available` | USDT | 100,000 | |
| `In transit:USDT` | USDT | | 100,000 |

Between the two, the money is in neither venue's balance and the risk system can't spend it. Both entries carry the transaction hash, and the second one closes the in-transit item the first one opened, so a query for open in-transit items lists every transfer still on its way. If the venue takes the fee out of the amount instead (you send 100,000 and 99,999 arrives), then 99,999 goes into transit and the fee leg is the same.

Many venues allow withdrawal only of available balance, and some put a hold on new deposits before they can be withdrawn again. Those holds are a state too; give them an account if you need to know about them.

```calc
title: How long is it in transit?
prompt: A chain produces a block about every 12 seconds, and Venue B credits a deposit after 64 confirmations. Venue A takes about 5 minutes to process the withdrawal before broadcasting it. Roughly how many minutes does the 100,000 USDT spend in transit?
answer: 18
unit: min
range: [16, 20]
steps: |
  64 confirmations × 12 seconds is 768 seconds, about **12.8 minutes**, plus 5 minutes of processing at Venue A: about **18 minutes**. During that time the money is in neither venue's available balance. Busy venues can take much longer to process withdrawals, which is why the in-transit account needs an age alert.
```

## Borrowed balances

On a margin account, a venue may lend you an asset: you sell BTC you don't own (a short), or buy with more USDT than you hold. The venue shows the borrowed asset as a negative balance or as a separate loan. In the ledger it's a **liability**:

| Account | Debit | Credit |
|---|---|---|
| `Venue A:USDT:available` | 20,000 | |
| `Borrowed:Venue A:USDT` | | 20,000 |

The available balance went up, but equity didn't: you owe it back. Interest accrues on the liability, often hourly, and each accrual is its own entry (debit `Borrow interest`, credit `Borrowed`). Module 3 goes into how venues decide how much you may borrow.

```sim
name: balances
key: b910
title: Move money between states
intro: 'One venue account with USDT and BTC. Place and cancel orders, fill them, send a transfer to another venue and borrow. Every action shows the entry it posts.'
challenges:
  - {text: 'Lock funds behind an order, then cancel it and get them back', metric: cancelled, op: '>=', value: 1}
  - {text: 'Send a withdrawal and see where the money is while it travels', metric: inTransitSeen, op: '==', value: 1}
  - {text: 'Turn on the stale-lock bug and catch it with the invariant check', metric: caughtStale, op: '==', value: 1}
takeaway: |
  Available, locked, in transit and borrowed are separate accounts, and every move between them is a balanced entry. Locks change what you can spend, not what you own. A transfer sits in transit between its two entries, so money is never shown at both venues or at neither without a record. Invariants, such as available plus locked matching the venue's total, catch bugs the moment they happen.
```

## Invariants worth checking

Because every state is an account, you can check rules continuously:

- `available + locked` for each venue and asset equals the venue's reported total (allowing for in-flight fills).
- `locked` equals the sum of what open orders reserve. A difference is a stale lock (a cancel the ledger missed) or an order the ledger doesn't know about.
- `available` is never negative on a spot account. On margin, negative is borrowing, and it should match the liability account.
- Every in-transit item is younger than its expected arrival time plus a margin. An old one is a stuck withdrawal, a wrong address or a deposit the venue hasn't credited.

```sort
prompt: Which state does the money move into?
buckets: [Locked, In transit, Available, Borrowed]
items:
  - {text: 'A limit sell for 2 BTC is placed and rests on the book', bucket: 0, why: 'The venue reserves the BTC behind the open order.'}
  - {text: 'A withdrawal of 50,000 USDT to Venue C is confirmed sent', bucket: 1, why: 'It has left Venue A and hasn''t arrived at Venue C.'}
  - {text: 'An open order is cancelled', bucket: 2, why: 'The reservation is released back to available.'}
  - {text: 'The venue lends 10,000 USDT on a margin account', bucket: 3, why: 'The available balance rises, matched by a liability you owe back.'}
  - {text: 'A deposit from Venue A reaches 64 confirmations and is credited at Venue B', bucket: 2, why: 'The in-transit item closes into Venue B''s available balance.'}
```

```interview
say: |
  "I'd write the 100,000 USDT transfer from Venue A to Venue B as two entries. When Venue A confirms the withdrawal with a transaction hash: debit In transit USDT 100,000, debit Network fees USDT 1, credit Venue A USDT available 100,001. If the venue deducts the fee from the amount, 99,999 goes in transit instead. When Venue B credits the deposit after its confirmations: debit Venue B USDT available 100,000, credit In transit 100,000. Both carry the transaction hash, so the in-transit account lists every transfer still travelling, and an alert fires on any item older than its expected arrival. In between, the money is in neither venue's available balance, so risk can't spend it twice."
followups:
  - q: The deposit never arrives. What do you do?
    a: The in-transit item ages past its alert. Check the transaction on-chain. If it's confirmed to the right address, chase Venue B with the hash. If it went to a wrong address or chain, it may be lost or need a recovery request. Until it's resolved the item stays in transit. If it's written off, the write-off is its own entry to an expense or loss account, so the history shows what happened.
  - q: Why not just book it to Venue B straight away?
    a: Because Venue B doesn't have it yet. Risk and trading would treat it as spendable there, and if the transfer fails the ledger has to unwind a balance that never existed.
  - q: How does locked balance relate to the venue's numbers?
    a: Venues report free and locked per asset. Our available and locked sub-accounts should match them, apart from fills in flight. A mismatch in locked usually means a missed cancel or an unknown order.
weak: |
  Subtracts from Venue A and adds to Venue B in one step, forgets the network fee, and has no way to list transfers still on their way.
strong: |
  Two entries through an in-transit suspense account, the fee as an expense, the transaction hash on both, an age alert on open items, and the reason for it: money is never spendable in two places.
```

```questions
- kind: check
  prompt: Kestrel sends 100,000 USDT from Venue A with a 1 USDT fee charged on top. What does the first entry credit?
  choices:
    - text: Venue A:USDT:available 100,001
      correct: true
    - text: Venue A:USDT:available 100,000, with the fee posted separately the next day
      why: The fee leaves Venue A with the withdrawal, so it belongs in the same entry.
    - text: In transit:USDT 100,000
      why: In transit is debited when the money leaves. It's credited when the money arrives.
  explanation: The send debits in transit and the fee, and credits Venue A for both.
- kind: check
  prompt: Kestrel's locked USDT on Venue A is 15,000 more than its open orders reserve. What is the likeliest cause?
  choices:
    - text: A cancel or fill the ledger never processed
      correct: true
    - text: A deposit that has arrived but isn't confirmed yet
      why: Deposits land in available (or a deposit hold), not in order locks.
    - text: Interest accruing on a borrowed USDT balance
      why: Interest is posted against the borrowed liability, not locked balance.
  explanation: Locked should equal the sum of open-order reservations; a gap means a missed event.
- kind: check
  prompt: A desk borrows 20,000 USDT on margin. What happens to its equity in USDT at that venue?
  choices:
    - text: Unchanged, because the loan is a matching liability
      correct: true
    - text: It rises by 20,000, because available USDT rose by 20,000
      why: Available rose, but so did what you owe.
    - text: It falls by 20,000 until the loan is repaid
      why: Borrowing alone doesn't lose anything; interest does, slowly.
  explanation: Equity is total minus borrowed, so a loan leaves it flat.
- kind: fire
  prompt: What does placing a limit order do to the venue total for that asset?
  choices:
    - text: Nothing; money moves from available to locked
      correct: true
    - text: It falls by the order's value, as the venue sets the money aside
      why: Nothing leaves the venue until a fill.
    - text: It rises by the order's value until the order fills or is cancelled
      why: An order doesn't add money.
  explanation: Locks change what you can spend, not what you hold.
- kind: fire
  prompt: What is a suspense account used for?
  choices:
    - text: Money whose final home isn't settled yet
      correct: true
    - text: Fees that are held back until the end of the month
      why: Fees go to expense accounts when charged.
    - text: Entries that failed validation and wait to be fixed
      why: Invalid entries are rejected, not parked.
  explanation: In transit is the most common suspense account on a trading desk.
- kind: fire
  prompt: Which check catches a stuck withdrawal?
  choices:
    - text: An age alert on open in-transit items
      correct: true
    - text: Available plus locked equals the venue's total
      why: That compares one venue with itself; the stuck money is at no venue.
    - text: Every entry sums to zero per asset
      why: The entries balanced fine. The problem is that the second one never came.
  explanation: Each in-transit item should close within its expected time.
```
