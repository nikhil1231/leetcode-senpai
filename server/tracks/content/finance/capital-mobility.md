---
id: capital-mobility
category: custody
skill: custody
title: Moving money between venues and chains
minutes: 16
summary: Moving money is slower and riskier than trading it. Withdrawals wait in queues and need signatures from a wallet policy; deposits are credited only after enough confirmations; and on chains without fast finality, a reorganisation can undo a deposit the desk already counted. On-chain venues such as lending protocols add their own rules. The ledger tracks each step and treats a credit as final only when the chain is.
objectives:
  - Describe a withdrawal's path through queues, approvals and MPC signing
  - Explain confirmations, finality and reorgs, and pick a confirmation threshold
  - Post the reversal for a deposit undone by a reorg
  - Compare collateral on a centralised exchange with collateral in an on-chain lending protocol
sources:
  - ['Ethereum.org: proof-of-stake finality', 'https://ethereum.org/en/developers/docs/consensus-mechanisms/pos/#finality']
  - ['Bitcoin developer guide: block chain and confirmations', 'https://developer.bitcoin.org/devguide/block_chain.html']
  - ['Wikipedia: Secure multi-party computation', 'https://en.wikipedia.org/wiki/Secure_multi-party_computation']
  - ['Morpho documentation', 'https://docs.morpho.org/']
---

> [!story] Credited, spent and taken back
> Kestrel accepted deposits of a smaller coin into its own custody wallet after one confirmation, to rebalance faster. A 250,000 USDT-equivalent deposit was credited, and the treasury moved it on to a venue within minutes. Then the chain reorganised three blocks, the deposit's transaction was replaced by one sending the coins elsewhere, and Kestrel had sent on money it never received.

## A withdrawal's path

Sending 1m USDT from Venue A to the custodian isn't one step:

1. **Request.** Kestrel's treasury system asks Venue A for the withdrawal to a whitelisted address. The ledger moves the money from available to a pending-withdrawal state.
2. **Venue checks and queue.** The venue runs its own risk checks and may hold large or unusual withdrawals for review. In a busy market, or a crisis, the queue can be hours long or paused.
3. **Broadcast.** The venue sends the transaction and returns its hash. The ledger moves it into transit (Module 1).
4. **Confirmations.** The custodian credits it once the chain has enough confirmations.

Withdrawals from Kestrel's own wallets go through a **signing policy**. Most institutional wallets use **MPC** (multi-party computation): the private key never exists in one place; it's split into shares held by different parties or devices, and a transaction is signed only when enough of them take part. The policy says who must approve what: for example, any withdrawal over 5m needs two treasury approvers and goes only to whitelisted addresses. That protects against theft and mistakes, and it means every large move needs people, which takes time.

## Confirmations, finality and reorgs

A transaction is in a block; each block added after it is one more **confirmation**. On some chains, two miners or validators can briefly build competing blocks, and the chain later settles on one of them: a **reorganisation** (reorg). Transactions in the dropped blocks disappear unless they're also in the winning ones.

- On **Bitcoin**, finality is probabilistic: each confirmation makes a reorg less likely, and exchanges typically credit after 1 to 6. Blocks are about 10 minutes apart.
- On **Ethereum**, blocks are 12 seconds apart and the chain **finalises** checkpoints: after about two epochs (64 slots, roughly 13 minutes), reverting a block would mean validators destroying a large part of their stake. Venues credit at or near finality.
- Other chains have their own rules; a venue publishes its threshold per chain and per token.

Crediting at a lower threshold is faster and riskier. A deposit credited after 1 confirmation and undone by a reorg of 2 blocks or more is money the desk counted and never had.

```predict
prompt: Kestrel credits Bitcoin deposits after 2 confirmations. A reorg replaces the last 3 blocks, and a deposit that had 2 confirmations was in one of them, and isn't in the new chain. What must the ledger do?
choices:
  - Reverse the credit with a new entry
  - Nothing, since the deposit had reached the threshold
  - Delete the original credit entry from the journal
  - Wait, as the deposit will reappear in a later block
answer: 0
reveal: |
  The credit was correct when it was made and wrong now, so the ledger posts a reversal: a new entry, linked to the original, never an edit (Module 1). If the money was already spent, the reversal leaves a receivable or a loss to chase. The transaction might be included again later, if it's still valid, but the desk can't count on it.
```

```sim
name: finality
key: b910
title: Credited before final
intro: 'Pick a chain and the number of confirmations before a deposit is credited, then reorganise the chain by some number of blocks.'
challenges:
  - {text: 'Credit a deposit too early and see a reorg undo it', metric: undone, op: '==', value: 1}
  - {text: 'Survive a reorg with a higher threshold', metric: safeThrough, op: '==', value: 1}
takeaway: |
  Each confirmation makes a deposit harder to undo. Crediting below the depth of a possible reorg is fast and occasionally expensive. Chains with finality, like Ethereum after about 13 minutes, make deeper reorgs effectively impossible, so venues credit at that point.
```

## Reversals in the ledger

A reorged deposit was credited by an ordinary entry, so it's undone by a reversing one:

| Account | Debit | Credit |
|---|---|---|
| `Deposits reversed (receivable)` | 250,000 | |
| `Custodian:USDT` | | 250,000 |

If the balance is already spent, it goes negative, which the invariants (Module 1) flag at once. The receivable is chased with the sender, and written off to a loss if it can't be recovered. Keep the threshold per chain and token in reference data, so a change is versioned and reviewed like any other.

## On-chain venues

Some collateral never touches an exchange. A **lending protocol** such as Morpho or Aave lets a desk deposit assets into a smart contract and borrow against them. The rules are code:

- Collateral is valued by an **oracle** price, and each market has a **loan-to-value** limit; above it, anyone can liquidate the position for a bonus.
- Interest accrues per block, from the contract's state, with no statement to download.
- The position is the contract's state at a block height, so the ledger's source is a node or an indexer, read at a block that's final.

The ledger treats a protocol like another venue with its own accounts (supplied, borrowed, accrued interest), and reconciles them against the contract's state (next lesson).

```interview
say: |
  "A withdrawal goes request, the venue's checks and queue, broadcast with a hash, then confirmations at the destination. The ledger moves it from available to pending to in transit to the destination, each step an entry keyed on the withdrawal id and then the hash. Our own wallets sign with MPC under a policy: whitelisted addresses, amount thresholds, a number of approvers. On arrival, confirmations decide when to credit. Bitcoin's finality is probabilistic; Ethereum finalises after about two epochs, roughly 13 minutes. Credit below the depth of a plausible reorg and a deposit can be undone after you've spent it, so the ledger posts a reversal to a receivable and the invariants flag the negative balance. Thresholds live per chain and token in reference data. On-chain protocols are venues too: state read from a node at a final block, interest per block, liquidation by anyone above the loan-to-value limit."
followups:
  - q: Why do venues pause withdrawals in a crisis?
    a: To check for theft or a bug, or because they can't pay. Either way the desk can't count on moving money quickly when it matters most, which is why collateral is sized per venue in advance.
  - q: What does an MPC policy protect against?
    a: A single stolen key or one person acting alone. Every transaction needs enough key shares and the approvals the policy requires.
  - q: How do you choose a confirmation threshold?
    a: From the chain's finality and reorg history, the amount, and how fast the money is needed. Large deposits wait for finality; small, frequent ones might accept more risk on chains where deep reorgs are rare.
weak: |
  Treats a deposit as final when it's first seen, and edits the ledger when one is undone.
strong: |
  Walks the withdrawal path with ledger states, explains confirmations, finality and reorgs per chain, posts a reversal for an undone deposit, and treats on-chain protocols as venues read at final blocks.
```

```questions
- kind: check
  prompt: Ethereum blocks are 12 seconds apart and finality takes about 64 slots. Roughly when can a deposit be treated as final?
  choices:
    - text: After about 13 minutes
      correct: true
    - text: After about 12 seconds, in the next block
      why: One confirmation can still be reorganised.
    - text: After about an hour, like six Bitcoin blocks
      why: Ethereum's finality comes from its checkpoints, not from Bitcoin's rule of thumb.
  explanation: 64 × 12 seconds is about 12.8 minutes.
- kind: check
  prompt: A deposit Kestrel credited is undone by a reorg after the money was spent. What does the ledger show?
  choices:
    - text: A reversal, and a negative balance flagged
      correct: true
    - text: The original credit deleted, with balances recomputed
      why: The journal is append-only; reversals are new entries.
    - text: Nothing until the transaction reappears in a later block
      why: It may never reappear, and the balance is wrong now.
  explanation: Corrections are entries, and invariants catch the negative balance.
- kind: check
  prompt: Kestrel's MPC policy requires two approvers for withdrawals over 5m. What's the cost?
  choices:
    - text: Large moves wait for people to approve
      correct: true
    - text: Each transaction pays a higher network fee
      why: The signing method doesn't change the network fee.
    - text: The private key has to be rebuilt on one machine to sign
      why: MPC signs without ever assembling the key.
  explanation: Safety costs time, which matters when collateral is needed fast.
- kind: fire
  prompt: What is a chain reorganisation?
  choices:
    - text: Recent blocks replaced by a competing set
      correct: true
    - text: A planned upgrade of the chain's software
      why: That's a fork or upgrade, not a reorg.
    - text: A venue moving funds between its wallets
      why: That's an internal transfer.
  explanation: Transactions in dropped blocks can disappear.
- kind: fire
  prompt: In MPC custody, where is the private key?
  choices:
    - text: Nowhere in full; shares sign together
      correct: true
    - text: In one hardware device in a vault
      why: That's a single-key setup, not MPC.
    - text: With the venue that receives the funds
      why: The venue never holds the desk's key.
  explanation: The key is never assembled.
- kind: fire
  prompt: Who can liquidate a position in an on-chain lending protocol?
  choices:
    - text: Anyone, past the loan-to-value limit
      correct: true
    - text: Only the protocol's operators
      why: Liquidation is open to anyone, for a bonus.
    - text: Only the borrower, by repaying the loan
      why: Repaying avoids it; others can liquidate.
  explanation: The rules are code, and the bonus attracts liquidators.
```
