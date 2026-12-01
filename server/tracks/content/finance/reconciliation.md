---
id: reconciliation
category: custody
skill: custody
title: Reconciling against every source
minutes: 16
summary: A ledger is only trusted if it's regularly proved against the outside world. Kestrel's sources are its own ledger, each exchange's API, each custodian's statements and the blockchains themselves, and each one sees events at a different time. Real-time soft checks compare balances continuously and tolerate timing; periodic hard reconciliation matches every item line by line at a fixed cut-off. Together they catch a missing event within minutes and prove the books every day.
objectives:
  - Name the four sources and what each is authoritative for
  - Explain why sources disagree briefly even when nothing is wrong
  - Design a soft check that ignores timing but catches real breaks
  - Describe hard reconciliation at a cut-off, matching item by item
sources:
  - ['Wikipedia: Reconciliation (accounting)', 'https://en.wikipedia.org/wiki/Reconciliation_(accounting)']
  - ['Binance API: account trade list and income history', 'https://developers.binance.com/docs/derivatives/usds-margined-futures/account/rest-api/Get-Income-History']
  - ['Etherscan API documentation', 'https://docs.etherscan.io/']
---

> [!story] The alert everyone ignored
> Kestrel's first balance checker compared the ledger with each venue every minute and alerted on any difference. It alerted forty times a day, almost always for a fill or transfer that had reached one side seconds before the other. Within a week the channel was muted. When a real break started, a funding payment the ledger never received, nobody looked for nine days.

## Four sources

| Source | What it's authoritative for | How it's read |
|---|---|---|
| **Internal ledger** | What Kestrel believes, and why: every entry and its reason | Its own journal and balances |
| **Exchange APIs** | Balances, positions and every fill, fee, funding and interest at that venue | REST for snapshots and history; WebSocket streams for real time |
| **Custodians** | Assets held and pledged, and settlements | Statements, APIs, sometimes daily files |
| **Blockchains** | What actually moved on-chain, and Kestrel's own wallets' balances | Its own nodes or an indexer, at final blocks |

No single source is right about everything. The exchange is the authority on what it holds for Kestrel; the chain is the authority on a transfer; the custodian on what it holds; the ledger is the only place where every source's view comes together with its reasons.

## Why sources disagree when nothing is wrong

Every event reaches each source at a different moment:

- a fill appears in the venue's balance first, and in the ledger a fraction of a second to a few seconds later, after the stream delivers it;
- a withdrawal leaves the venue's balance at request, and the ledger posts it when the venue confirms;
- a deposit shows on the chain, then at the venue after its confirmations, then in the ledger when the chain watcher closes the in-transit item.

So a snapshot taken at any moment can show a difference that clears by itself. These **timing differences** are the noise a reconciliation design has to handle, without hiding the real breaks inside them.

```predict
prompt: Kestrel's checker compares Venue A's USDT balance with the ledger every 5 minutes. Which design catches a missing 480 USDT funding payment without alerting on fills in flight?
choices:
  - Alert when a difference lasts 2 snapshots
  - Alert when the difference is above 1,000 USDT
  - Alert on any difference at all, as soon as it's seen
  - Compare once a day at midnight and alert then
answer: 0
reveal: |
  A fill in flight shows up in one snapshot and is gone by the next, while a missing event never clears. Requiring persistence filters timing and keeps small real breaks. A 1,000 USDT tolerance would hide the 480 forever, alerting on everything is what got Kestrel's channel muted, and a daily check finds it, but a day late.
```

## Soft checks: continuous and tolerant

A **soft check** runs all the time on balances and positions:

- compare the ledger with each venue's reported balance, per asset, every minute or every few minutes;
- **subtract what's known to be in flight**: fills the ledger has received from the stream but not posted, withdrawals requested but not confirmed;
- require a difference to **persist** across several checks before alerting;
- keep **tolerances** at zero or tiny for exact assets, and explain any you set.

Soft checks find problems in minutes. They don't prove the books, because a difference that matches by coincidence (a missing fee and a missing rebate of the same size) passes.

```sim
name: recon
key: b910
title: A soft check over an hour
intro: 'An hour of events on Venue A: two fills, a withdrawal, a deposit and one funding payment the ledger never received. Tune the checker so it alerts on the real break and nothing else.'
challenges:
  - {text: 'Catch the missing funding payment with no false alarms', metric: quiet, op: '==', value: 1}
takeaway: |
  Sources see each event at slightly different times, so a snapshot can show a difference that clears by itself. A missing event never clears. Requiring a difference to persist filters timing; a tolerance only hides small real breaks.
```

## Hard reconciliation: line by line

**Hard reconciliation** proves the books at a **cut-off**, usually daily:

1. Fix a cut-off time, and take every source's view as of that time: the ledger's entries by event time, the venue's history (fills, funding, interest, transfers) up to that time, the custodian's statement, the chain at a final block.
2. **Match items**, not just balances: each venue fill to a ledger entry by fill id, each funding record by funding id, each transfer by hash.
3. List what doesn't match: items in one source and not the other, and items whose amounts differ.
4. **Explain every break**, with a reason and an owner, and fix it with an entry (never an edit).
5. Confirm that balances then agree, per venue and asset.

Matching items is what proves the books: once every item matches, the balances must too, and a coincidental match can't hide anything. It also gives the break's cause directly: "funding 2026-03-02 08:00 on ETHUSDT missing from ledger".

```order
prompt: Put Kestrel's daily hard reconciliation for Venue A in order.
items:
  - Fix the cut-off at 00:00 UTC by event time
  - Pull the venue's fills, funding, interest and transfers up to the cut-off
  - Match each item to a ledger entry by its venue id or hash
  - List unmatched and mismatched items as breaks
  - Explain each break and post correcting entries
  - Confirm the balances agree per asset
explain: |
  The cut-off comes first so both sides describe the same moment. Matching by id finds the exact items that differ, which is what lets each break be explained and fixed. The balance check at the end confirms nothing was missed.
```

```interview
say: |
  "Four sources: the ledger, which knows what we believe and why; exchange APIs, authoritative for what each venue holds, through REST history and WebSocket streams; custodians' statements; and the chains, read at final blocks. Events reach each at slightly different times, so snapshots differ briefly when nothing is wrong. Soft checks run continuously: compare balances per venue and asset, subtract what's known to be in flight, and alert only when a difference persists across several checks, with tolerances near zero. That catches a missing event within minutes without crying wolf. Hard reconciliation proves the books daily: fix a cut-off by event time, pull each source's items, match them one to one by fill id, funding id or hash, list breaks, explain and fix each with an entry, then confirm balances agree."
followups:
  - q: Why match items and not just balances?
    a: Two errors can cancel in a balance. Items can't hide like that, and an unmatched item says exactly what's wrong.
  - q: Which timestamp do you cut off on?
    a: Event time, the moment it happened at the source, not when the ledger received it. Otherwise a late-arriving event lands on the wrong day.
  - q: Where do on-chain balances fit?
    a: For Kestrel's own wallets and transfers, the chain is the authority. Read it from a node at a final block and match each transfer by hash.
weak: |
  Compares balances once a day, alerts on every difference, or uses a large tolerance to keep the channel quiet.
strong: |
  Names the sources and their authority, separates soft checks with persistence from hard item-level reconciliation at a cut-off, and explains timing differences and how each layer handles them.
```

```questions
- kind: check
  prompt: Which source is the authority on whether a withdrawal reached its destination address?
  choices:
    - text: The blockchain, read at a final block
      correct: true
    - text: The venue's withdrawal history
      why: It says the venue sent it, not that it arrived.
    - text: The internal ledger's in-transit account
      why: That's what Kestrel believes, which is what's being checked.
  explanation: The chain is the record of what moved.
- kind: check
  prompt: A soft check shows the ledger 12,000 USDT below Venue A for one snapshot, then level. What's likeliest?
  choices:
    - text: A fill reached the venue before the ledger
      correct: true
    - text: A funding payment the ledger never received
      why: A missing event wouldn't clear by the next snapshot.
    - text: A rounding difference on the venue's side
      why: Rounding differences are tiny, not 12,000.
  explanation: Timing differences clear by themselves.
- kind: check
  prompt: Why does hard reconciliation match items rather than only balances?
  choices:
    - text: Errors can cancel in a balance but not in items
      correct: true
    - text: Venues don't report balances, only items
      why: They report both.
    - text: Matching items is faster than comparing balances
      why: It's slower; it's done because it proves more.
  explanation: Item matching also names each break's cause.
- kind: fire
  prompt: What is a soft check?
  choices:
    - text: A continuous balance comparison that tolerates timing
      correct: true
    - text: A daily item-by-item match at a cut-off
      why: That's hard reconciliation.
    - text: A check that runs only when an alert fires
      why: It runs continuously; it's what fires alerts.
  explanation: It finds problems fast but doesn't prove the books.
- kind: fire
  prompt: Which timestamp should a reconciliation cut-off use?
  choices:
    - text: Event time at the source
      correct: true
    - text: The time the ledger received the event
      why: Late arrivals would land on the wrong side of the cut-off.
    - text: The time the reconciliation job starts
      why: That varies run to run and matches nothing.
  explanation: Both sides then describe the same moment.
- kind: fire
  prompt: Why is a large tolerance on a soft check a problem?
  choices:
    - text: It hides small real breaks for good
      correct: true
    - text: It makes the check run more slowly
      why: Tolerance doesn't affect speed.
    - text: It causes more false alarms from timing
      why: A larger tolerance causes fewer alarms, not more.
  explanation: Persistence filters timing without hiding small breaks.
```
