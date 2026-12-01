---
id: double-entry
category: ledgers
skill: ledgers
title: Double-entry accounting for engineers
minutes: 18
summary: A trading ledger records every movement of money as a balanced journal entry, where debits equal credits in each asset. Entries are appended and never edited; balances are derived from them. Mistakes are fixed with new entries that reverse or adjust the old ones, so the history always shows what the books said and when.
objectives:
  - Lay out a chart of accounts for a trading desk and say which side each account type normally sits on
  - Write balanced journal entries for deposits, fees, trades and transfers, balancing each asset separately
  - Explain why the journal is append-only and balances are snapshots derived from it
  - Correct a wrong entry with a reversing or adjusting entry instead of editing history
sources:
  - ['Martin Fowler: Accounting patterns (Account, Accounting Entry, Posting Rule)', 'https://martinfowler.com/eaaDev/AccountingNarrative.html']
  - ['Modern Treasury: Accounting for developers, part I', 'https://www.moderntreasury.com/journal/accounting-for-developers-part-i']
  - ['Square engineering: Books, an immutable double-entry accounting database', 'https://developer.squareup.com/blog/books-an-immutable-double-entry-accounting-database-service/']
---

> [!story] The balance that was right until it wasn't
> Kestrel is a small trading desk that runs market making and arbitrage on three exchanges. Its first ledger was one table: `balances(venue, asset, amount)`, updated in place after every fill and transfer. It worked for months. Then a withdrawal handler retried after a timeout and subtracted 40,000 USDT twice. The table said Venue A held 40,000 USDT less than it did, and there was no record of how the number got there: no list of movements, no way to replay them, nothing to show an auditor. The fix took two engineers a week of reading exchange CSV exports. The rebuild used double-entry.

## Why two sides

A single-entry ledger records "Venue A USDT went down by 40,000". Double-entry records where the money went as well: "Venue A USDT went down by 40,000 **and** the in-transit account went up by 40,000". Every movement has a source and a destination, so each journal entry has at least two **legs** (also called postings or lines), and the legs of an entry sum to zero.

That one rule buys a lot. Money can't appear or vanish, because every leg that adds value somewhere is matched by a leg that removes it somewhere else. If a bug posts only one side, the entry is rejected before it's written. And the sum of every account in the ledger is always zero, which gives you a cheap check that runs in milliseconds.

**Debit** and **credit** are just the names of the two sides. A debit is the left column and a credit is the right. In code, the cleanest representation is a signed amount: debits positive, credits negative, and an entry is valid when its amounts add up to zero.

## The chart of accounts

The **chart of accounts** is the list of every account the ledger may post to, arranged in five types. Each type has a **normal side**, the side that increases it.

| Type | Normal side | A trading desk's examples |
|---|---|---|
| Assets | Debit | `Venue A:USDT`, `Venue B:BTC`, `Custody:ETH`, `In transit:USDT` |
| Liabilities | Credit | `Borrowed:Venue A:USDT` (margin loans), fees owed |
| Equity | Credit | Capital the fund put in, retained P&L |
| Revenue | Credit | Maker rebates, funding received, realised trading gains |
| Expenses | Debit | Taker fees, network fees, funding paid, borrow interest |

The accounting equation, Assets = Liabilities + Equity + (Revenue − Expenses), is just the "everything sums to zero" rule written with the signs flipped for the credit-normal accounts.

Account names in a real system are hierarchical keys, such as `assets:venue-a:spot:usdt`, so you can total by venue, by asset or by wallet type. Two habits help a lot. Put the **asset in the account key**, because a USDT balance and a BTC balance are different accounts. And make accounts as fine-grained as the questions you'll ask: if you'll need to know how much is locked in open orders, that's an account, not a computed column.

```predict
prompt: Kestrel pays a 1 USDT network fee when it withdraws from Venue A. Which pair of legs records the fee?
choices:
  - Debit Venue A:USDT 1, credit Network fees:USDT 1
  - Debit Network fees:USDT 1, credit Venue A:USDT 1
  - Credit Venue A:USDT 1 on its own, since the fee is simply gone
  - Debit Network fees:USDT 1 and debit Venue A:USDT 1
answer: 1
reveal: |
  The fee is an **expense**, which grows on the debit side, and the USDT leaves an **asset**, which shrinks on the credit side. A credit on its own is the single-entry mistake: it records that money left without saying why, and the books stop summing to zero. Two debits can never balance.
```

## Balance each asset on its own

A desk holds many assets, so one more rule is needed: **an entry must balance in each asset separately**. You can't debit 1 BTC and credit 60,000 USDT and call it balanced, because 1 BTC and 60,000 USDT are only equal at one moment's price.

A trade therefore goes through a **conversion account** (often called a trading account), one per asset, that records the exchange. Buying 1 BTC for 60,000 USDT is:

| Account | Asset | Debit | Credit |
|---|---|---|---|
| `Venue A:BTC` | BTC | 1 | |
| `Conversion:BTC` | BTC | | 1 |
| `Conversion:USDT` | USDT | 60,000 | |
| `Venue A:USDT` | USDT | | 60,000 |

Each asset's legs sum to zero. The conversion accounts now hold −1 BTC and +60,000 USDT. Valued in dollars at the trade price, those cancel; as BTC's price moves, they stop cancelling, and that difference is exactly your unrealised P&L on the position. Some ledgers skip conversion accounts and balance a trade by its dollar value. That works for reporting but loses the per-asset check that reconciliation depends on, so most crypto ledgers keep it.

```calc
title: Is it balanced?
prompt: An entry credits Venue A:USDT 60,060 and debits Conversion:USDT 60,000. The remaining USDT leg is a debit to Trading fees:USDT. How much must it be, in USDT, for the entry to balance?
answer: 60
unit: USDT
tolerance: 1.01
steps: |
  Within one asset, debits must equal credits. Credits are 60,060; the debits so far are 60,000. The fee leg must be a **60 USDT** debit, which is a 0.1% taker fee on a 60,000 USDT trade.
```

## The journal is the truth; balances are derived

Kestrel's rebuilt ledger has two tables:

- **Journal entries and their legs**: append-only. A row is never updated or deleted. Each entry has an id, the time the event happened, the time it was recorded, a type (fill, transfer, funding, fee) and a reference to what caused it (a venue's fill id, a transaction hash).
- **Balances**: a **materialised snapshot** per account, updated in the same database transaction as each new entry, so reads are fast. If the snapshot is ever in doubt, you rebuild it by summing the legs.

This split gives you replay ("what did the books say at 14:00 yesterday?" is a sum over legs recorded before 14:00), an audit trail, and a way to check the snapshots: the sum of legs must equal the balance row, every time.

The **source reference** matters as much as the amounts. A unique constraint on `(venue, fill_id)` is what stops the retried withdrawal handler from posting the same movement twice. Idempotency belongs in the ledger, because the ledger is the last place a duplicate can be stopped.

```sim
name: journal
key: b910
title: Post the entries yourself
intro: 'Build journal entries line by line from a chart of accounts. The ledger refuses anything that does not balance in each asset, and checks your entry against the books.'
challenges:
  - {text: 'Post the first step of the 100,000 USDT transfer, including its network fee', metric: sendOk, op: '==', value: 1}
  - {text: 'Post the buy of 1 BTC with its fee paid in the venue token', metric: buyOk, op: '==', value: 1}
  - {text: 'Fix the mistyped fee without editing the original entry', metric: fixOk, op: '==', value: 1}
takeaway: |
  An entry is a set of legs that sums to zero in every asset. A trade goes through conversion accounts so each asset balances, a fee is an expense debit, and a transfer between venues parks the money in an in-transit account until it arrives. A mistake is never edited: you post a reversing or adjusting entry, and the journal keeps both.
```

## Fixing mistakes without editing history

Suppose a fill was posted with a 10 USDT fee when the venue charged 1 USDT. The tempting fix is `UPDATE legs SET amount = 1`. Don't. Reports already run yesterday used 10, the snapshot was built from 10, and a reconciliation may already have flagged the difference. Editing the row makes all of that unexplainable.

There are two clean fixes, and both are new entries:

- **Reversing entry, then the right one.** Post the exact mirror of the wrong entry (every debit becomes a credit), which cancels it, then post the correct entry. The journal shows the mistake, its cancellation and the fix, each with a timestamp and a reason.
- **Adjusting entry.** Post only the difference: debit `Venue A:USDT` 9, credit `Trading fees:USDT` 9. Smaller, but a reader has to work out what the original should have been.

Reversals are clearer when a whole entry was wrong (wrong account, wrong venue, a duplicate). Adjustments suit a small amount correction. Either way, the entry carries a link to the one it corrects.

Two timestamps keep this honest. The **effective time** is when the event happened; the **recorded time** is when you wrote it down. A late fix for a 09:00 fill can be effective at 09:00 and recorded at 16:00, so "the books as we believed them at noon" and "the books as they really were at noon" are both answerable. Month-end closes depend on this: once a period is closed, corrections land in the next open period with a note.

```order
prompt: A duplicate fill entry was posted an hour ago. Order the steps to put the books right.
items:
  - Find the duplicate by its venue fill id and confirm with the venue's own record
  - Post a reversing entry that mirrors the duplicate leg for leg, linked to it
  - Check the snapshot balances now match the sum of legs and the venue
  - Add the unique constraint or idempotency check that would have rejected it
explain: Confirm before you correct, correct with a new entry, check the result, then close the hole that let it in.
```

```interview
say: |
  "Every movement is a journal entry with at least two legs, debits positive and credits negative, and an entry is rejected unless it sums to zero in every asset on its own. A trade goes through per-asset conversion accounts for that reason. Accounts follow a chart of accounts, assets, liabilities, equity, revenue and expenses, keyed by venue, wallet type and asset. The journal is append-only, with an effective time, a recorded time and the source reference, such as the venue's fill id or the transaction hash, under a unique constraint so a retry can't post twice. Balances are snapshots updated in the same transaction and rebuildable from the legs at any time. Mistakes are fixed with reversing or adjusting entries that link to the original, never with an update."
followups:
  - q: Why not just store balances and update them? It's simpler.
    a: You lose the reason for every number. You can't replay to a point in time, explain a difference to the exchange or an auditor, or detect a double-applied movement. The journal is also what reconciliation matches against, line by line.
  - q: How do you make posting fast if every balance is a sum over millions of legs?
    a: Keep a materialised balance per account, updated in the same transaction as the legs, and periodic checkpoints so a rebuild sums only legs since the last one. The sum-of-legs check runs in the background and alerts on any difference.
  - q: Two services post to the same account at once. What can go wrong?
    a: Lost updates on the snapshot if each reads, adds and writes. Update balances with an atomic increment or a row lock inside the posting transaction, and if a balance must never go negative, check it in that same transaction.
weak: |
  One balances table updated in place, a float column for amounts, corrections made by editing rows, and no reference to the exchange event, so duplicates and mistakes can't be traced.
strong: |
  Balanced legs per asset, a chart of accounts with normal sides, an append-only journal with source references and a uniqueness rule, snapshots derived from it and checked against it, and corrections as linked reversing or adjusting entries with effective and recorded times.
```

```recall
prompt: Explain to a new engineer why the ledger never updates a journal row, and how you correct a mistake instead.
points:
  - The journal is the source of truth that reports, snapshots and reconciliations were built from
  - Editing a row makes past reports and balances unexplainable and hides the mistake
  - Correct with a new entry, either a full reversal plus the right entry, or an adjusting entry for the difference
  - Link the correction to the original and keep effective and recorded times
model: |
  The journal is what every balance, report and reconciliation is built from, so if we change a row we can no longer explain numbers we've already published or matched with the exchange, and the mistake itself disappears. Instead we post a new entry. If the whole entry was wrong, we post its exact mirror to cancel it and then the correct one; if only an amount was off, we can post an adjusting entry for the difference. The correction links to the original, and carries both the time the event happened and the time we recorded the fix, so we can answer what the books said then and what they should have said.
```

```questions
- kind: check
  prompt: Kestrel's ledger accepts an entry that debits Venue A:BTC 1 and credits Venue A:USDT 60,000. What is wrong with it?
  choices:
    - text: It doesn't balance in each asset; it needs conversion accounts
      correct: true
    - text: Nothing, because the two legs are equal in dollar value at the trade price
      why: They're equal only at one price. Per-asset balancing is what lets you check each asset sums to zero.
    - text: The BTC leg should be a credit, because buying BTC spends money
      why: Receiving BTC increases an asset, which is a debit.
  explanation: Every entry must sum to zero in each asset. A trade uses a conversion account per asset.
- kind: check
  prompt: A fill was posted with a 10 USDT fee; the venue charged 1 USDT. Which correction keeps the books auditable?
  choices:
    - text: A linked entry debiting Venue A:USDT 9 and crediting fees 9
      correct: true
    - text: Update the fee leg to 1 USDT and rebuild the balance snapshot from the legs
      why: Editing the journal hides the mistake and breaks every report built from it.
    - text: Delete the entry and post a new one with the right fee and the same id
      why: Deleting is editing history, and reusing the id hides that anything changed.
  explanation: Corrections are new entries, reversing or adjusting, that link to the one they fix.
- kind: check
  prompt: Which account type normally increases on the credit side?
  choices:
    - text: Revenue, such as maker rebates
      correct: true
    - text: Expenses, such as network fees
      why: Expenses grow on the debit side.
    - text: Assets, such as a venue's USDT balance
      why: Assets grow on the debit side.
  explanation: Assets and expenses are debit-normal; liabilities, equity and revenue are credit-normal.
- kind: fire
  prompt: In code, what is the simplest rule that makes an entry valid?
  choices:
    - text: Its signed amounts sum to zero in each asset
      correct: true
    - text: It has exactly one debit leg and one credit leg
      why: Entries often have more legs, such as a trade with a fee.
    - text: Its dollar value is positive
      why: Value has nothing to do with whether an entry balances.
  explanation: Debits positive, credits negative, zero per asset.
- kind: fire
  prompt: What stops a retried handler from posting the same withdrawal twice?
  choices:
    - text: A unique constraint on the venue's withdrawal id
      correct: true
    - text: Checking, inside the posting transaction, that the new balance isn't negative
      why: A double withdrawal can leave a positive balance and still be wrong.
    - text: Running a nightly job that sums the legs and compares them with the balance table
      why: That finds drift after the fact; it doesn't stop the duplicate.
  explanation: Idempotency belongs in the ledger, keyed on what caused the movement.
- kind: fire
  prompt: Why does the ledger keep balance snapshots at all, if the journal is the truth?
  choices:
    - text: Fast reads; they can always be rebuilt from the legs
      correct: true
    - text: Because old journal legs are archived once the month's balances are computed
      why: The journal is never pruned; it's the audit trail.
    - text: Because exchanges report balances rather than movements, so snapshots are what reconciliation compares
      why: They report both, and the ledger records movements either way.
  explanation: Snapshots are a cache over the journal, updated in the same transaction.
- kind: fire
  prompt: A correction for a 09:00 fill is written at 16:00. Which times does the entry carry?
  choices:
    - text: Effective time 09:00 and recorded time 16:00
      correct: true
    - text: Only 16:00, the time it was written
      why: Then "what really happened at noon" can't be answered.
    - text: Only 09:00, overwriting the original entry's time
      why: Then "what did we believe at noon" can't be answered.
  explanation: Two timestamps let you answer both questions about any past moment.
```
