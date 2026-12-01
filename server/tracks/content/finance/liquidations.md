---
id: liquidations
category: margin
skill: margin
title: Margin ratio and liquidation
minutes: 18
summary: A venue watches each account's margin ratio, maintenance margin divided by margin equity, and acts when it reaches 100%. It liquidates part of the position if that's enough, all of it if not, and if the account ends below zero its insurance fund pays the deficit. When the fund can't, the venue auto-deleverages profitable traders on the other side. Collateral falling in value moves the ratio exactly as a losing position does, which is how a fall in ETH can endanger a BTC position.
objectives:
  - Calculate margin equity and the margin ratio for a multi-asset account
  - Trace how a fall in collateral moves the liquidation price of an unrelated position
  - Explain partial and full liquidation, the insurance fund and auto-deleveraging
  - Post a liquidation and its fees in the ledger
sources:
  - ['BitMEX: auto-deleveraging', 'https://www.bitmex.com/app/autoDeleveraging']
  - ['Bybit: insurance fund and ADL', 'https://www.bybit.com/en/help-center/article/Auto-Deleveraging-ADL']
---

> [!story] The ETH drop that hit the BTC book
> Kestrel's BTC perp book was long 20 BTC on Venue C, backed by 100 ETH of collateral. The BTC traders watched BTC; nobody on the desk watched ETH. One morning ETH fell 15% and BTC 15% with it. The BTC position's loss was within plan. The collateral's loss wasn't in anyone's plan, and the account went from a margin ratio of 11% to over 50% before lunch.

## Margin equity and the margin ratio

**Margin equity** is what the account is worth to the venue: collateral at its haircut value (previous lesson), plus unrealised P&L at mark, minus anything borrowed.

The **margin ratio** compares it with the maintenance requirement:

`margin ratio = maintenance margin / margin equity`

At 100%, equity has fallen to maintenance and the venue liquidates. (Some venues define it the other way up, equity over maintenance, and liquidate at 1. Read each venue's definition and store it with the number.)

Kestrel's account on Venue C:

- Collateral: 100 ETH at 3,000, counted at 90%: **270,000**.
- Position: long 20 BTC perp at 60,000, $1.2m. Maintenance at 2.5%: **30,000**.
- Margin ratio: 30,000 / 270,000 = **11.1%**.

The BTC liquidation price, where equity equals maintenance:

`270,000 + 20 × (P − 60,000) = 0.025 × 20 × P`, so **P ≈ 47,692**.

## When the collateral falls

Now ETH falls 15% to 2,550. Nothing happens to the position, but the collateral is worth 100 × 2,550 × 0.9 = **229,500**.

- Margin ratio with BTC unchanged: 30,000 / 229,500 = **13.1%**.
- New BTC liquidation price: `229,500 + 20 × (P − 60,000) = 0.5 × P`, so **P ≈ 49,769**.

A fall in ETH moved the BTC liquidation price up by about 2,000, with no change in BTC. And ETH and BTC usually fall together. If BTC also falls 15%, to 51,000:

- Unrealised P&L: 20 × (51,000 − 60,000) = **−180,000**.
- Margin equity: 229,500 − 180,000 = **49,500**.
- Maintenance: 0.025 × 20 × 51,000 = **25,500**.
- Margin ratio: 25,500 / 49,500 = **51.5%**.

The account is 2.4% above its liquidation price of 49,769. Another 3% fall in both, and the venue acts.

```predict
prompt: Kestrel's account has 270,000 of ETH collateral (after haircut) and a long 20 BTC perp at 60,000 with 2.5% maintenance. ETH falls 15% and BTC doesn't move. What happens to the BTC liquidation price?
choices:
  - It rises from about 47,700 to about 49,800
  - It stays at 47,700, as only the BTC price sets it
  - It falls, since the ratio has more room
  - It rises to 51,000, 15% below the entry price
answer: 0
reveal: |
  The collateral is now 229,500, so the position has 40,500 less to lose before equity reaches maintenance. Solving 229,500 + 20 × (P − 60,000) = 0.5 × P gives about **49,769**. The liquidation price depends on everything in the account, which is why the desk must watch its collateral's price as closely as its positions.
```

## What the venue does at 100%

1. **Margin call.** Many venues warn at a lower level, such as 70% or 80%. It's the desk's last chance to add collateral or cut the position.
2. **Partial liquidation.** The venue cancels open orders and closes part of the position, enough to bring the ratio back under 100%, charging a **liquidation fee** on what it closes. Closing part of the position doesn't change equity much (the loss is already counted at mark), but it reduces maintenance in proportion.
3. **Full liquidation.** If closing part isn't enough, the venue takes over the whole position and closes it.
4. **Insurance fund.** If prices moved so fast that the account's equity is below zero when the position is closed, the account is **bankrupt**. The traders on the other side are still owed their profit, so the venue's **insurance fund**, built from past liquidation fees, pays the deficit.
5. **Auto-deleveraging (ADL).** If the insurance fund can't cover it, the venue closes positions of traders on the other side, starting with the most profitable and most leveraged, at the bankrupt account's price. They keep their profit to that point but lose their position, without asking.

ADL can hit Kestrel too, from the other side: a profitable, leveraged short on a crash day can be closed by the venue, which breaks any hedge it was part of.

```sim
name: liquidation
key: b910
title: Margin ratio as ETH collateral falls
intro: 'Kestrel''s account: 100 ETH of collateral at 90% and a long 20 BTC perp at 60,000. Lower ETH and BTC, together or apart, and follow the margin ratio through warnings, partial liquidation, the insurance fund and ADL.'
challenges:
  - {text: 'Trace the interview case: ETH falls 15%', metric: benchmark, op: '==', value: 1}
  - {text: 'Find a fall that triggers a partial liquidation', metric: partial, op: '==', value: 1}
  - {text: 'Push it far enough that the venue auto-deleverages', metric: adl, op: '==', value: 1}
takeaway: |
  The margin ratio is maintenance over margin equity, and equity includes collateral at its haircut value. A fall in the collateral raises the ratio and moves every position's liquidation price, even with no change in that position's own market. Venues warn, then liquidate in part, then in full; a bankrupt account's deficit goes to the insurance fund, and past that to ADL.
```

## In the ledger

A liquidation is a set of fills, made by the venue, with fees. The handler must recognise them, because they look like trades the desk didn't send:

- each liquidation fill closes part of the position, at the venue's price, with its realised P&L;
- the **liquidation fee** goes to its own expense account, not to trading fees, so it shows in attribution;
- a bankruptcy leaves the account at zero, and any deficit is the venue's, not a receivable;
- an ADL fill on the other side closes Kestrel's position at the bankruptcy price and needs an alert, because it breaks a hedge without any action from Kestrel.

```calc
title: How far is the account from liquidation?
prompt: An account holds 30,000 USDT of collateral (no haircut) and is long 30 ETH perp at 3,000 with 5% maintenance. At what ETH price is it liquidated? Round to the nearest whole USDT.
answer: 2105
unit: USDT
range: [2095, 2115]
steps: |
  Liquidation is where equity equals maintenance: 30,000 + 30 × (P − 3,000) = 0.05 × 30 × P. That's 30,000 − 90,000 + 30P = 1.5P, so 28.5P = 60,000 and **P ≈ 2,105**, a fall of about 30%. The position is 90,000 of ETH on 30,000 of collateral, 3x, so it can take a large fall. At 10x, with 9,000 of collateral, it would be liquidated at about 2,842, a fall of about 5%.
```

```interview
say: |
  "Margin equity is collateral at its haircut value plus unrealised P&L at mark, minus borrowing; the margin ratio is maintenance over equity, and the venue liquidates at 100%. With 100 ETH at 3,000 counted at 90% that's 270,000, against a long 20 BTC at 60k with 2.5% maintenance, 30,000, so 11%. If ETH drops 15%, collateral is 229,500, the ratio is 13% with BTC flat, and BTC's liquidation price rises from about 47,700 to 49,800. If BTC drops 15% as well, equity is 49,500 against 25,500 maintenance, about 52%, 2.4% from liquidation. At 100% the venue liquidates in part, then fully; a bankrupt account's deficit is paid by the insurance fund, and if that's short, profitable opposing traders are auto-deleveraged. I'd alert on the ratio well below 100%, stress collateral and positions together, and post liquidation fills and fees to their own accounts."
followups:
  - q: Why stress ETH and BTC together?
    a: They're highly correlated in a sell-off. Stressing one at a time understates how fast the ratio rises.
  - q: What should the desk do at a 70% margin call?
    a: Add collateral that's already on the venue or quick to move, or reduce the position. A transfer from elsewhere takes time to arrive.
  - q: How does ADL affect a hedged desk?
    a: It can close a profitable leg without warning, leaving the other leg unhedged. The handler must spot ADL fills and alert at once.
weak: |
  Looks only at the position's own price, ignores the collateral, and can't say what happens after a liquidation leaves a deficit.
strong: |
  Computes equity, ratio and liquidation price before and after the ETH fall, stresses both assets together, and walks through partial, full, insurance fund and ADL with the ledger entries for each.
```

```questions
- kind: check
  prompt: An account's maintenance margin is 40,000 and its margin equity 160,000. What is the margin ratio?
  choices:
    - text: 25%
      correct: true
    - text: 400%, equity over maintenance
      why: That's the inverted definition some venues use; this lesson's is maintenance over equity.
    - text: 75%, the room left before liquidation
      why: Room left isn't the ratio itself.
  explanation: 40,000 / 160,000 = 25%.
- kind: check
  prompt: Kestrel's ETH collateral falls 15% while its BTC perp position doesn't move. What happens to the BTC liquidation price?
  choices:
    - text: It moves closer to the current price
      correct: true
    - text: It's unchanged, as only BTC can move it
      why: Equity includes the collateral, so its fall leaves less room.
    - text: It moves further away, since maintenance falls
      why: Maintenance depends on the BTC position, which hasn't changed.
  explanation: Less collateral means a smaller loss reaches maintenance.
- kind: check
  prompt: A liquidated account's equity is −80,000 after its position is closed, and the insurance fund holds 50,000. What follows?
  choices:
    - text: The venue auto-deleverages opposing profitable positions
      correct: true
    - text: The venue claims 80,000 from the account holder
      why: Venues don't usually pursue the account; that's what the fund and ADL are for.
    - text: The venue absorbs the shortfall from its own balance sheet
      why: Some may, but the standard mechanism after the fund is ADL.
  explanation: When the fund can't cover a bankruptcy, ADL does.
- kind: fire
  prompt: What does margin equity include?
  choices:
    - text: Collateral at haircut value plus unrealised P&L
      correct: true
    - text: Collateral at market value, minus open order value
      why: Haircuts apply, and open orders aren't subtracted.
    - text: Only the margin asset, such as USDT
      why: In a unified account every collateral asset counts.
  explanation: Borrowing is subtracted too.
- kind: fire
  prompt: What pays a bankrupt account's deficit first?
  choices:
    - text: The venue's insurance fund
      correct: true
    - text: Auto-deleveraging
      why: ADL comes only when the fund can't cover it.
    - text: Other accounts' maintenance margin
      why: Other accounts' margin isn't used.
  explanation: The fund is built from past liquidation fees.
- kind: fire
  prompt: Where should a liquidation fee be posted?
  choices:
    - text: Its own expense account
      correct: true
    - text: Trading fees, with the other fills
      why: It would hide in attribution among ordinary fees.
    - text: Nowhere, as it's netted into the fill price
      why: Venues report it separately, and it should be recorded.
  explanation: Liquidation costs should be visible on their own.
```
