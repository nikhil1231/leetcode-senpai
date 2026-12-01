---
id: breaks
category: custody
skill: custody
title: Triage of a reconciliation break
minutes: 17
summary: When the ledger and a venue disagree, the cause is almost always one of four kinds. A timing difference clears by itself. A missing non-trade event, such as funding, interest, a rebate, an airdrop or a liquidation fee, needs posting. A precision difference comes from rounding. An external change, a fee tier, a delisting or a stuck withdrawal, needs a fix in the desk's assumptions. Triage goes from the cheapest explanation to the hardest, and every break ends with an entry and a reason.
objectives:
  - Classify a break as timing, missing event, precision or external change
  - Triage a large break in a sensible order, from the data that's quickest to check
  - Fix each kind with the right entry and the right change to the system
  - Explain a 50,000 USDT difference between the ledger and a venue to an interviewer
sources:
  - ['Binance API: income history (funding, commission, interest)', 'https://developers.binance.com/docs/derivatives/usds-margined-futures/account/rest-api/Get-Income-History']
  - ['Bybit API: transaction log', 'https://bybit-exchange.github.io/docs/v5/account/transaction-log']
  - ['OKX API: bills details', 'https://www.okx.com/docs-v5/en/#trading-account-rest-api-get-bills-details-last-7-days']
---

> [!story] Fifty thousand at midnight
> Kestrel's daily reconciliation at midnight showed its ledger 50,000 USDT higher than Venue A. The head of treasury asked whether money had been stolen. It hadn't. By the end of the morning the break had been explained to the dollar: one thing that would have cleared by itself, two kinds of event the ledger never heard about, one silent change by the venue, and forty dollars of rounding.

## Four kinds of break

| Kind | What it looks like | Fix |
|---|---|---|
| **Timing** | An item on one side only, close to the cut-off or still in flight; clears by itself | Cut off both sides by event time; no entry needed |
| **Missing non-trade event** | Venue cash moves with no matching ledger entry: funding, borrow interest, VIP rebates, airdrops, liquidation or ADL fees | Post the missed entries from the venue's history, and add the handler that should have caught them |
| **Precision** | Many tiny differences in the same direction, from rounding or binary floats | Post the venue's reported amounts; move remainders to a rounding account (Module 1) |
| **External change** | The venue changed something without the desk's systems knowing: a fee tier, a symbol, a delisting, a stuck or returned withdrawal | Post what actually happened, and alert on the assumption that broke |

The sign of a break tells you which way to look. If the ledger is **higher** than the venue, the venue has taken money the ledger doesn't know about: a fee, funding, interest, a withdrawal. If the ledger is **lower**, the venue has credited something: a rebate, an airdrop, a deposit, funding received.

## Triage order

Start with what's cheapest to check and most often the answer:

1. **Timing.** Are there items near the cut-off or in transit? Re-run with both sides cut at the same event time. A large round number that matches a known withdrawal or deposit usually ends here.
2. **Non-trade events.** Pull the venue's full income or transaction history for the period, not just fills, and match it by type. Funding, interest and rebates each have their own record.
3. **External changes.** For each remaining difference in fees, compare each fill's implied rate with the expected tier. Check symbol and listing changes, and the status of every withdrawal.
4. **Precision.** What's left after that, if small and spread across many fills, is rounding.

At every step the explained amount comes off the break, and the step's fix is an entry, never an edit.

```predict
prompt: The ledger shows 50,000 USDT more than Venue A at midnight. A 30,000 withdrawal was requested at 23:59:58 and confirmed by the venue at 00:00:03. What should Kestrel do about that 30,000?
choices:
  - Nothing; align the cut-off by event time
  - Post a 30,000 withdrawal entry dated the previous day
  - Raise it with the venue as a missing withdrawal
  - Book it to the rounding account until the next day
answer: 0
reveal: |
  The venue deducted it at the request, before midnight; the ledger posted it at confirmation, after midnight. Both are right; they describe different moments. Cut-off by event time aligns them, and the 30,000 is explained. The ledger's handler could also post a pending-withdrawal entry at request time, so it matches the venue's moment.
```

## Working the 50,000

After timing, Kestrel's investigation found:

- **12,600: funding on the ETH perp** since Tuesday, when the venue renamed the symbol. The funding handler looked up the old symbol, found nothing and dropped 21 records. Missing events: post them with their original times, and fix the symbol in reference data.
- **4,320: hourly interest** on a negative USDT balance for three days, from a feed the ledger wasn't subscribed to. Missing events: post the 72 accruals and subscribe.
- **3,040: taker fees at 0.05%** since the 1st, when a monthly tier review dropped Kestrel a tier; the ledger was computing 0.04%. External change: post the fees the venue reported, and alert on any fill whose implied rate differs from the expected one.
- **40: rounding** on 80,000 fills, from fees computed at full precision. Precision: post reported fees, and move the remainder to the rounding account.

30,000 + 12,600 + 4,320 + 3,040 + 40 = **50,000**, explained to the dollar.

```sim
name: breaks
key: b910
title: Explain a 50,000 USDT break
intro: 'The ledger is 50,000 USDT above Venue A at midnight. Classify each finding; a correct one shows its fix and comes off what''s left to explain.'
challenges:
  - {text: 'Explain the whole 50,000', metric: residual, op: '==', value: 0}
takeaway: |
  Most breaks are timing, a missing non-trade event, precision or an external change. Work from timing to non-trade events to external changes to precision, take each explained amount off the break, and fix each with an entry and a change that stops it happening again.
```

## Closing the loop

A break that's explained but not prevented will be back. Each kind has a lasting fix:

- **Timing:** reconcile by event time; post pending states at the venue's moment.
- **Missing events:** a handler for every record type the venue publishes, and a check that alerts on any type the ledger doesn't recognise.
- **Precision:** post reported amounts, never recompute.
- **External changes:** alert on implied fee rates, subscribe to venue announcements for listings and symbol changes, and age alerts on withdrawals and in-transit items.

And keep a **break log**: each break, its kind, its amount, how long it took to find and who fixed it. A rising count of one kind says where the system is weak.

```bug
title: An income handler
prompt: Which lines would have caused parts of Kestrel's 50,000 break?
lang: python
code: |
  def on_income(rec):
      inst = instruments.by_venue_symbol(rec.venue, rec.symbol)
      if inst is None:
          return
      if rec.type == 'FUNDING_FEE':
          post_funding(inst, rec)
      elif rec.type == 'COMMISSION':
          post_fee(inst, rec, rate=inst.expected_taker_rate)
      post_log(rec)
bug: [3, 4, 8]
explain: |
  **Lines 3 and 4** drop any record whose symbol isn't known, silently, which is how the renamed ETH perp lost 21 funding payments. An unknown symbol should alert and park the record, not return. **Line 8** recomputes the fee from the expected rate instead of posting what the venue charged, so a tier change goes unnoticed. The handler also has no branch for interest, rebates or any other type, which fall through to the log and are never posted.
fix: |
  def on_income(rec):
      inst = instruments.by_venue_symbol(rec.venue, rec.symbol)
      if inst is None:
          return park_and_alert('unknown symbol', rec)
      handler = INCOME_HANDLERS.get(rec.type)        # funding, commission, interest, rebate, airdrop, liquidation fee...
      if handler is None:
          return park_and_alert('unknown income type', rec)
      handler(inst, rec)                             # posts the amount the venue reported
      if rec.type == 'COMMISSION':
          check_implied_rate(inst, rec)              # alert on a silent tier change
```

```interview
say: |
  "First I'd check the sign: the ledger is 50,000 higher, so the venue has taken money we don't know about. Then I triage cheapest first. Timing: cut both sides by event time and look at in-flight items; a 30,000 withdrawal requested at 23:59:58 and confirmed after midnight explains 30,000 and clears. Then non-trade events: pull the venue's full income history, not just fills, and match by type. Here, funding on a renamed symbol, 12,600, and hourly interest from an unsubscribed feed, 4,320. Then external changes: compare each fill's implied fee rate with the expected tier, which found a silent drop to a lower tier, 3,040. What's left, 40 across 80,000 fills, is rounding. Each fix is an entry, never an edit, and each gets a lasting change: handlers for every record type, alerts on unknown symbols and implied rates, and posting reported amounts."
followups:
  - q: What if, after all that, 5,000 is still unexplained?
    a: Keep it as an open break with an owner, raise it with the venue with the item-level comparison, and don't write it off until it's explained or formally accepted as a loss.
  - q: Could the break have been a theft?
    a: The item matching would show it: a withdrawal on the venue with no request from Kestrel's treasury. That's why withdrawals are matched by id and hash, and why unknown withdrawals alert at once.
  - q: How do you stop the funding break recurring?
    a: Unknown symbols park and alert instead of being dropped, symbol changes come from reference data with effective dates, and the soft check would have caught the first missing payment within minutes.
weak: |
  Looks at the total, guesses at theft or a venue error, and plugs the difference with an adjusting entry.
strong: |
  Uses the sign, triages timing, non-trade events, external changes and precision in that order, explains each amount with evidence, and pairs every fix with a change that stops it recurring.
```

```questions
- kind: check
  prompt: The ledger shows 3,000 USDT less than the venue. Which is the likeliest kind of cause?
  choices:
    - text: A credit the ledger missed
      correct: true
    - text: A fee the ledger never posted
      why: A missed fee would leave the ledger higher, not lower.
    - text: A withdrawal still in transit at the cut-off
      why: The venue would have deducted it, leaving the ledger higher.
  explanation: Ledger lower means the venue credited something.
- kind: check
  prompt: Fees on thousands of fills differ by tiny amounts, all in the same direction. What kind of break is it?
  choices:
    - text: Precision
      correct: true
    - text: Timing
      why: Timing differences clear by themselves and aren't spread over every fill.
    - text: An external change to the fee tier
      why: A tier change moves the rate, so each fill differs by a proportion, not by dust.
  explanation: Rounding drifts by fractions of a unit, one way.
- kind: check
  prompt: Funding records for one symbol stopped posting when the venue renamed it. What lasting fix stops this happening again?
  choices:
    - text: Park and alert on records with unknown symbols
      correct: true
    - text: A larger tolerance on the funding soft check
      why: That would hide the break, not prevent it.
    - text: Recompute funding from positions and marks
      why: Post what the venue reported; recomputing drifts.
  explanation: Silent drops are the bug.
- kind: fire
  prompt: Which kind of break needs no correcting entry?
  choices:
    - text: Timing
      correct: true
    - text: A missing funding payment
      why: The payment happened; it must be posted.
    - text: A silent fee tier change
      why: The real fees must be posted.
  explanation: Timing clears with an aligned cut-off.
- kind: fire
  prompt: What should triage check first?
  choices:
    - text: Timing and items in flight
      correct: true
    - text: Rounding on every fill
      why: Precision is small; check it last.
    - text: Whether the venue has been hacked
      why: Rare; the item match would show it anyway.
  explanation: Cheapest and most common first.
- kind: fire
  prompt: Which of these is a missing non-trade event?
  choices:
    - text: Hourly interest on a negative balance
      correct: true
    - text: A fill the ledger posted twice
      why: That's a duplicate trade, caught by unique fill ids.
    - text: A fee computed at full precision
      why: That's precision.
  explanation: Funding, interest, rebates, airdrops and liquidation fees are all non-trade.
```
