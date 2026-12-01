---
id: margin-modes
category: margin
skill: margin
title: Margin modes and requirements
minutes: 16
summary: Margin is the collateral a venue holds against positions that can lose more than you paid for them. Initial margin is what you need to open a position; maintenance margin is the floor below which the venue liquidates it. How much collateral each position can draw on depends on the margin mode. Isolated gives each position its own fenced pot, cross lets positions share the account's balance, and portfolio or unified margin values the whole account, offsets included, as one.
objectives:
  - Tell initial from maintenance margin and compute both for a position
  - Explain isolated, cross and portfolio margin and what each lets a losing position draw on
  - Show why portfolio margin needs far less collateral for a hedged account
  - Choose a margin mode for a strategy, and say what the ledger needs to track for each
sources:
  - ['Bybit: cross margin versus isolated margin', 'https://www.bybit.com/en/help-center/article/Cross-Margin-vs-Isolated-Margin']
  - ['Deribit: portfolio margin', 'https://www.deribit.com/kb/portfolio-margin']
  - ['Bybit: portfolio margin mode in the unified trading account', 'https://www.bybit.com/en/help-center/article/Unified-Trading-Account-UTA-Portfolio-Margin-Mode']
---

> [!story] The fence that cost 30,000
> Kestrel's new perp strategy ran in isolated margin, with 30,000 USDT set aside for each position, because the risk team wanted losses contained. On a fast rally one short ran through its 30,000 and was liquidated. The account held another 30,000 USDT and 10 BTC of spot that more than covered the loss. None of it could help, because the fence kept it out.

## Initial and maintenance margin

When a position can lose more than you paid to open it, the venue holds collateral against it: **margin**.

- **Initial margin (IM)** is what you need to open the position. At 10x leverage, initial margin is 10% of the position's value: 60,000 USDT to open a $600,000 position.
- **Maintenance margin (MM)** is the minimum the account must keep while the position is open. It's lower, often 0.5% to a few percent of the value, and it rises in tiers for larger positions. If the account's margin falls to maintenance, the venue liquidates.

The gap between them is the room the position has to lose money. A 10 BTC short at 60,000 with 60,000 USDT of margin and 0.5% maintenance is liquidated when:

`60,000 − 10 × (P − 60,000) = 0.005 × 10 × P`, so **P ≈ 65,672**,

a rise of about 9.5%. Leverage alone doesn't set the liquidation price; the margin actually backing the position does, and that depends on the mode.

```calc
title: Initial margin at a given leverage
prompt: Kestrel wants to open a long of 25 BTC at 60,000 with 20x leverage. How much initial margin does it need, in USDT?
answer: 75000
unit: USDT
tolerance: 1
steps: |
  The position is worth 25 × 60,000 = **1,500,000** USDT. At 20x, initial margin is 1/20 = 5% of that: **75,000 USDT**. Maintenance would be a smaller percentage, and the gap between them is how far the price can move before liquidation.
```

## Three modes

| Mode | What backs a position | Effect |
|---|---|---|
| **Isolated** | A fixed amount set aside for that position only | Its loss is capped at that amount; nothing else helps it |
| **Cross** | The whole account's balance in the margin asset | Positions share the balance; a loss in one eats into the others' room |
| **Portfolio / unified** | Every asset in the account, at a haircut, and the risk of the account as a whole | Hedges offset; spot can back a short perp |

**Isolated** is a firewall. A strategy that might blow up can only lose what you gave it, but it can be liquidated with plenty of money elsewhere in the account.

**Cross** pools the margin asset. The 10 BTC short in the example above has all 60,000 USDT behind it instead of 30,000, so it survives a larger move. The cost: a bad position can drain margin the others need, and they can be liquidated together.

**Portfolio** or **unified** margin values the whole account: spot, perps, futures and options, in several assets, each at a haircut (next lesson). It computes margin from the account's risk as a whole, often by testing the portfolio under a set of price moves, the way exchanges' **SPAN**-style systems do. A long spot position and an equal short perp nearly cancel, so the requirement is small.

```predict
prompt: An account holds 10 BTC spot and 60,000 USDT, and is short 10 BTC on the perp at 60,000. BTC rises 15%. Which mode avoids liquidation?
choices:
  - Portfolio, which counts the spot BTC as collateral
  - Cross, because it uses the whole 60,000 USDT
  - Isolated, because the loss is fenced at its own margin
  - All three, because the account is hedged overall
answer: 0
reveal: |
  Under cross, 60,000 USDT backs the short, which is liquidated at about 65,672, a rise of 9.5%. Isolated, with less behind it, goes sooner. Only portfolio margin counts the 10 BTC spot as collateral: as BTC rises, the spot's value rises with the short's loss, and the account's equity barely changes. Its liquidation price is far outside any realistic range.
```

```sim
name: marginmodes
key: b910
title: One hedge under three margin modes
intro: 'An account holds 10 BTC spot and 60,000 USDT and is short 10 BTC on the perp. Move BTC and compare isolated, cross and portfolio margin.'
challenges:
  - {text: 'Find a move that liquidates isolated but not cross', metric: isolatedOnly, op: '==', value: 1}
  - {text: 'Find a move that liquidates cross but leaves portfolio open', metric: portfolioSurvives, op: '==', value: 1}
takeaway: |
  Isolated margin fences a position off with a fixed amount; cross lets it draw on the account's balance in the margin asset; portfolio margin values the whole account, so spot can back a short and hedges need little margin. The same position has three different liquidation prices.
```

## Choosing a mode

- **Isolated** suits a new or experimental strategy, or a position whose loss must be capped, at the cost of liquidations that more capital would have prevented.
- **Cross** suits a set of positions that should share a buffer, such as a market maker's perps.
- **Portfolio** suits hedged books, such as basis trades and options, where offsets are most of the risk. It needs the venue's approval, minimum account sizes, and careful monitoring, because one margin number now depends on every asset.

## What the ledger tracks

For each mode the ledger needs margin as its own state (Module 1):

- **Isolated:** an account per position, `Venue B:USDT:isolated:BTCUSDT`, with transfers in and out as entries. Its balance is what that position can lose.
- **Cross:** the account's margin balance, with each position's unrealised P&L at mark against it.
- **Portfolio:** every asset's balance, its haircut value and the venue's margin requirement, read from the venue's API, because the venue's own calculation is the one it will act on.

In each case the desk should compute the margin ratio itself as well as reading it from the venue, and alert well before 100%.

```sort
prompt: Which mode fits each setup best?
buckets: [Isolated, Cross, Portfolio]
items:
  - {text: 'A new strategy whose loss must not exceed 50,000 USDT', bucket: 0, why: 'Isolated caps the loss at what you give it.'}
  - {text: 'A market maker quoting ten perps that should share one buffer', bucket: 1, why: 'Cross pools the margin across positions.'}
  - {text: 'Long spot ETH and short the ETH perp in one account', bucket: 2, why: 'Only portfolio margin counts the spot against the short.'}
  - {text: 'A book of sold options hedged with perps', bucket: 2, why: 'Portfolio margin tests the whole book, so the hedges reduce the requirement.'}
```

```interview
say: |
  "Initial margin is what you need to open a position, set by leverage; maintenance margin is the floor at which the venue liquidates. The mode decides what backs a position. Isolated gives it a fixed amount, so its loss is capped but it can be liquidated with money elsewhere. Cross lets positions share the account's balance in the margin asset. Portfolio or unified margin values every asset at a haircut and margins the account's overall risk, so hedges offset. For 10 BTC spot plus a 10 BTC short perp and 60,000 USDT, cross liquidates the short around a 9.5% rally, isolated sooner, and portfolio not in any realistic move. The ledger keeps margin as its own state per mode, and the desk computes the margin ratio itself and alerts long before the venue acts."
followups:
  - q: Why do maintenance rates rise for large positions?
    a: A large position takes longer to close without moving the price, so the venue needs a bigger buffer. Venues publish tiers by position size.
  - q: What's the risk of portfolio margin?
    a: Everything in the account is linked. A fall in one collateral asset, or a change in the venue's haircuts or scenarios, can raise the requirement for the whole account at once.
  - q: Where does the ledger get the margin requirement?
    a: From the venue's API, because the venue's calculation is what it acts on. The desk also computes its own to alert earlier and to check the venue's number.
weak: |
  Thinks leverage alone sets the liquidation price, and can't say what each mode lets a losing position draw on.
strong: |
  Defines IM and MM, computes a liquidation price, compares the three modes on one hedge, and says what the ledger and alerts need for each.
```

```questions
- kind: check
  prompt: Kestrel opens a 2,000,000 USDT position at 10x. What is its initial margin?
  choices:
    - text: 200,000 USDT
      correct: true
    - text: 20,000 USDT, the venue's maintenance requirement
      why: Maintenance is lower and sets the liquidation floor, not the opening margin.
    - text: 2,000,000 USDT, as margin covers the full position
      why: That would be 1x, no leverage.
  explanation: At 10x, initial margin is 10% of the position's value.
- kind: check
  prompt: Under isolated margin, a short runs out of margin while the account holds plenty of USDT elsewhere. What happens?
  choices:
    - text: It's liquidated, because nothing else can back it
      correct: true
    - text: The venue moves USDT from the account to save it
      why: That's cross margin; isolated fences the position off.
    - text: The venue issues a margin call and waits for a top-up
      why: Some venues warn, but at maintenance the position is liquidated.
  explanation: Isolated caps the loss and the support at the same amount.
- kind: check
  prompt: Why does portfolio margin need little collateral for long spot and an equal short perp?
  choices:
    - text: It margins the account's net risk, where the two offset
      correct: true
    - text: It ignores perp positions when spot is held
      why: It includes everything; it just sees that they offset.
    - text: It applies a lower leverage limit to hedged accounts
      why: The saving comes from offsets, not leverage limits.
  explanation: Portfolio margin tests the account as a whole.
- kind: fire
  prompt: What is maintenance margin?
  choices:
    - text: The level at which the venue liquidates
      correct: true
    - text: The margin needed to open a position
      why: That's initial margin.
    - text: A daily fee for keeping a position open
      why: Holding costs are funding and interest, not margin.
  explanation: Falling to maintenance triggers liquidation.
- kind: fire
  prompt: Which mode caps a position's loss at a fixed amount?
  choices:
    - text: Isolated
      correct: true
    - text: Cross
      why: Cross lets a position draw on the whole balance.
    - text: Portfolio
      why: Portfolio links every position and asset.
  explanation: Isolated is a firewall.
- kind: fire
  prompt: Under cross margin, what can a losing position draw on?
  choices:
    - text: The account's balance in the margin asset
      correct: true
    - text: Only the margin set aside when it opened
      why: That's isolated.
    - text: Every asset in the account, at a haircut
      why: That's portfolio margin.
  explanation: Cross pools the margin asset across positions.
```
