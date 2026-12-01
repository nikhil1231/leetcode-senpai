---
id: collateral
category: margin
skill: margin
title: Collateral, haircuts and borrowing
minutes: 15
summary: Venues accept many assets as collateral, but they count each one at less than its market value. The haircut reflects how much the asset could fall, and how hard it would be to sell, before the venue could close the account. Large holdings get bigger haircuts in tiers. When an account spends more of an asset than it holds, unified accounts borrow automatically, and the loan accrues interest every hour, which the ledger has to post.
objectives:
  - Calculate an account's collateral value from market values and haircuts
  - Explain tiered haircuts and why size lowers the ratio
  - Explain auto-borrowing and post its hourly interest in the ledger
  - Compare collateral assets, including staked and tokenised ones
sources:
  - ['OKX API v5 documentation: account modes and discount rates', 'https://www.okx.com/docs-v5/en/']
  - ['Bybit: unified trading account collateral', 'https://www.bybit.com/en/help-center/article/Collateral-Info-UTA']
---

> [!story] Two million that counted as one and a half
> Kestrel moved $2m of staked ETH to Venue C to back its options book, expecting $2m of margin. The venue counted $1.55m. The risk system, which used one ratio for the whole holding, said the account had room to sell more options; the venue said it didn't, and rejected orders at the worst moment of a volatile morning.

## Haircuts

A venue that accepts BTC as collateral for a USDT position takes a risk: if the account goes bad, it has to sell the BTC, and BTC might have fallen in the meantime. So it counts collateral at less than market value.

- The **haircut** is the discount: a 5% haircut on ETH means $100,000 of ETH counts as **$95,000**.
- Venues often quote the other side, the **collateral ratio** (or discount rate): 95%.

`collateral value = market value × collateral ratio`

Haircuts depend on how much the asset can move and how easy it is to sell. Stablecoins count at or near 100%; BTC and ETH at 90 to 95%; smaller coins, staked tokens and tokenised funds less. A staked token like stETH tracks ETH but can trade at a discount and can be slow to redeem, so it gets a bigger haircut than ETH itself.

## Tiered haircuts

Selling $100,000 of ETH in a hurry moves the price very little. Selling $50m does. So venues apply haircuts in **tiers** by size, like income tax bands: each slice counts at its own ratio.

With ETH at 95% for the first $1m, 90% from $1m to $5m and 80% above:

- $2m of ETH: 1m × 0.95 + 1m × 0.90 = **$1.85m**
- $8m of ETH: 1m × 0.95 + 4m × 0.90 + 3m × 0.80 = **$6.95m**

That's why moving more of one asset to a venue adds less margin than it seems, and why spreading collateral across assets can be worth doing.

```predict
prompt: Venue C counts stETH at 85% for the first $500,000, 75% from $500,000 to $2m, and 50% above. Kestrel deposits $2m of stETH. What is it worth as collateral?
choices:
  - $1,550,000
  - $1,700,000
  - $1,500,000
  - $2,000,000
answer: 0
reveal: |
  500,000 × 0.85 = 425,000, plus 1,500,000 × 0.75 = 1,125,000, makes **$1,550,000**. Using the first tier's ratio for everything gives 1.7m, which is the mistake Kestrel's risk system made. Its numbers should use the venue's tiers, read from the venue's API, not one ratio per asset.
```

## Auto-borrowing and interest

In a unified account, spending more USDT than you hold doesn't fail: the venue lends you the difference, and the balance goes negative. That's **auto-borrowing**. It happens when a perp loss or a fee is settled in USDT and the USDT balance is too small, or when you buy spot with USDT you don't have, backed by other collateral.

A negative balance is a loan, a liability (Module 1), and it accrues **interest**, usually hourly. At 10% a year, 200,000 USDT borrowed costs 200,000 × 0.10 / 8,760 ≈ **2.28 USDT an hour**, about 55 a day.

Each accrual is a ledger entry:

| Account | Debit | Credit |
|---|---|---|
| `Borrow interest:USDT` | 2.28 | |
| `Borrowed:Venue C:USDT` | | 2.28 |

Small, but there are 8,760 of them a year per asset per venue, the rate changes with the venue's utilisation, and a ledger that misses them is off by a growing amount (Module 4 has the break that results). Post each one from the venue's interest history, keyed on the asset and the hour.

```calc
title: A week of borrowing
prompt: Kestrel's unified account has −1,500,000 USDT for 7 days at 12% a year, charged hourly. Roughly how much interest does it pay, ignoring compounding?
answer: 3452
unit: USDT
range: [3400, 3500]
steps: |
  Hourly: 1,500,000 × 0.12 / 8,760 ≈ **20.55 USDT**. For 168 hours: about **3,452 USDT**. Compounding hourly adds only a few USDT at this size, but the ledger should post what the venue actually charged each hour.
```

```sim
name: haircuts
key: b910
title: Collateral value and borrowing
intro: 'Choose how much of each asset an account holds and see what it counts for as collateral. Add a USDT loan and let the hours pass to see interest accrue.'
challenges:
  - {text: 'Hold $100,000 of ETH and see what it counts for', metric: ethExample, op: '==', value: 1}
  - {text: 'Hold enough of one asset to reach its second tier', metric: tiered, op: '==', value: 1}
  - {text: 'Let at least a day of interest accrue on the loan', metric: hours, op: '>=', value: 24}
takeaway: |
  Collateral counts at market value times the venue's ratio, slice by slice for large holdings, so more of one asset adds less each time. A negative balance is a loan that accrues interest every hour, and every accrual is an entry in the ledger.
```

## Choosing collateral

- **Stablecoins** count fully but earn little and carry their issuer's risk.
- **BTC and ETH** count at 90 to 95% and keep the desk's exposure if it wants to hold them anyway.
- **Yield-bearing assets** (staked ETH, tokenised Treasury bill funds) earn while posted, but have bigger haircuts, may trade below their value in a crisis, and can be slow to redeem.

Whatever the mix, the desk's risk system must value collateral exactly as the venue does: its tiers, its prices and its current ratios, which venues change with notice, sometimes short.

```interview
say: |
  "Venues count collateral at market value times a collateral ratio, the haircut being one minus that. 100,000 dollars of ETH at 95% is 95,000 of margin. Large holdings are tiered like tax bands, so 2 million of ETH at 95% for the first million and 90% after is 1.85 million. Staked and tokenised assets get bigger haircuts because they can trade at a discount and redeem slowly. In a unified account, spending USDT you don't have auto-borrows it: the negative balance is a liability, and interest accrues hourly, about 2.28 USDT an hour on 200,000 at 10%. Each accrual is an entry, debit borrow interest, credit borrowed, from the venue's interest history. Risk must use the venue's own tiers and ratios, read from its API, not a flat percentage."
followups:
  - q: Why do venues tier haircuts by size?
    a: A large holding takes longer to sell and moves the price more, so the venue might get less for it in a liquidation.
  - q: Why does staked ETH get a bigger haircut than ETH?
    a: It can trade below ETH in a crisis and may take days to redeem, so it's harder to turn into the full amount quickly.
  - q: What happens to margin if a venue cuts a haircut ratio?
    a: Collateral value falls at once with no price move, the margin ratio rises, and the account can be close to liquidation without trading. Venues announce changes, and the desk should watch for them.
weak: |
  Values collateral at market price, ignores tiers, and treats a negative balance as a display quirk instead of a loan with interest.
strong: |
  Computes tiered collateral value, explains each asset's haircut, posts hourly interest as entries, and keeps the risk system on the venue's own parameters.
```

```questions
- kind: check
  prompt: Venue A counts BTC at 95% for the first $1m and 90% above. What is $3m of BTC worth as collateral?
  choices:
    - text: $2.75m
      correct: true
    - text: $2.85m, at 95% throughout
      why: Only the first $1m counts at 95%.
    - text: $2.70m, at 90% throughout
      why: The first $1m counts at the higher ratio.
  explanation: 1m × 0.95 + 2m × 0.90 = 2.75m.
- kind: check
  prompt: A unified account pays a 3,000 USDT perp loss with only 1,000 USDT on hand. What does the ledger need?
  choices:
    - text: A 2,000 USDT loan, with hourly interest entries
      correct: true
    - text: A failed settlement, retried when USDT arrives
      why: Unified accounts borrow automatically; nothing fails.
    - text: A sale of other collateral to cover the 2,000
      why: The venue lends first; it sells collateral only in a liquidation.
  explanation: The negative balance is a liability that accrues interest.
- kind: check
  prompt: Why does stETH usually get a bigger haircut than ETH?
  choices:
    - text: It can trade below ETH and is slow to redeem
      correct: true
    - text: Its price is more volatile than ETH's
      why: It follows ETH closely; the risk is the discount and redemption.
    - text: Venues can't value it without an oracle
      why: Venues price it from its own markets.
  explanation: Haircuts reflect how much a forced sale could realise.
- kind: fire
  prompt: What is a collateral ratio of 90%?
  choices:
    - text: Each dollar counts as 90 cents of margin
      correct: true
    - text: Margin must be 90% of the position's value
      why: That's a margin requirement, not a collateral ratio.
    - text: The venue holds 90% of the asset in cold storage
      why: That's about custody, not margin.
  explanation: Ratio and haircut add up to 100%.
- kind: fire
  prompt: How often do venues usually charge interest on auto-borrowed balances?
  choices:
    - text: Hourly
      correct: true
    - text: Every 8 hours, with funding
      why: Funding is a separate payment on perps.
    - text: Once a month
      why: Venues accrue far more often than that.
  explanation: Each accrual is its own ledger entry.
- kind: fire
  prompt: Why should the desk's risk system read haircuts from the venue?
  choices:
    - text: The venue's numbers decide when it liquidates
      correct: true
    - text: Haircuts are the same everywhere, so any source will do
      why: They vary by venue, asset, tier and time.
    - text: The desk's own haircuts must be lower than the venue's
      why: Using different numbers is the problem, in either direction.
  explanation: Kestrel's flat ratio overstated its margin by $150,000.
```
