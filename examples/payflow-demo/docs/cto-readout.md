# Payflow × Turnkey — CTO Customer Readout

**Audience:** Payflow leadership (CTO)  
**Format:** ~30 min live walkthrough; this document is the written companion  
**PoC location:** `sdk/examples/payflow-demo` in this Turnkey SDK fork

---

## Problem Summary

### Customer context

Payflow is building stablecoin payment rails for small businesses. Merchants receive a high volume of **USDC deposits** from their customers. Payflow needs to scale wallet operations without taking on raw private-key custody themselves.

### Challenges

| Challenge | Why it matters |
| --- | --- |
| **Per-merchant deposit addresses** | Each merchant needs an isolated on-chain address to receive USDC without sharing wallets across merchants. |
| **Treasury consolidation (sweeping)** | Funds should move automatically from deposit wallets into a single **omnibus (treasury)** wallet Payflow controls. |
| **Strict outbound rules** | If an automation API key is compromised, an attacker must not be able to send USDC to arbitrary addresses—only approved sweeps to treasury. |

### Goals (from the take-home)

1. Generate a dedicated **deposit wallet** per merchant on demand.  
2. **Sweep** incoming USDC into one treasury wallet.  
3. Enforce policies: **USDC only**, **treasury recipient only**, **block everything else**.

---

## Solution Overview

### Approach

This PoC uses Turnkey’s **server SDK** and **policy engine** to model Payflow’s backend:

- **Admin credentials** provision wallets and policies (Payflow’s control plane).  
- A **sweep-bot user** with a dedicated API key simulates Payflow’s automation service that signs sweeps.  
- **Wallet-scoped ALLOW policies** restrict what that key can sign on each merchant wallet.  
- **Default deny** applies to all other outbound activity.
- **Sign + broadcast split:** Turnkey signs via `sign_transaction`; Payflow (this script) broadcasts with ethers + a public RPC.

### Architecture flow

```mermaid
flowchart TB
  subgraph payflow [Payflow platform]
    Admin[Admin API key]
    Bot[Sweep-bot API key]
    RPC[Your RPC / ethers]
  end

  subgraph turnkey [Turnkey]
    Treasury[(Omnibus treasury wallet)]
    Merchant[(Merchant deposit wallet)]
    Policy[Policy: USDC transfer → treasury only]
  end

  subgraph chain [Ethereum testnet]
    USDC[USDC contract]
  end

  Customers[Merchant customers] -->|USDC deposits| Merchant
  Admin -->|createWallet| Merchant
  Admin -->|createWallet| Treasury
  Admin -->|createPolicy| Policy
  Policy -.->|evaluates SIGN| Merchant
  Bot -->|sign_transaction| Policy
  Bot -->|signed tx| RPC
  RPC -->|broadcast| USDC
  USDC -->|credits| Treasury
  Merchant --> USDC
  Bot -.->|sign to attacker| X[Blocked by policy]
```

### Turnkey primitives used

| Primitive | Role in PoC |
| --- | --- |
| **Wallets** | Treasury (omnibus) + one merchant deposit wallet per demo run |
| **Users & API keys** | Non-root `payflow-sweep-bot` user—least-privilege automation identity |
| **Smart contract interface** | USDC ERC-20 ABI so policies can parse `transfer(to, amount)` |
| **Policies** | ALLOW only `USDC.transfer(treasury)` on a specific merchant wallet, signed by sweep-bot |
| **sign_transaction** | Sign USDC sweeps; policy evaluated on the SIGN activity |

### Key assumptions & simplifications

- **One merchant per CLI run** — production would loop wallet creation per merchant ID.  
- **Sweep triggered by demo script** — production would use webhooks/cron when balance exceeds a threshold (see [`sweeper`](../sweeper)).  
- **Sepolia by default** — `PAYFLOW_NETWORK=base` supported for mainnet-style config.  
- **Merchant pays gas** — merchant wallet needs native ETH on the network; no Turnkey gas sponsorship in this PoC.  
- **Treasury reuse** — set `TREASURY_ADDRESS` to avoid creating a new treasury each run.

### Code map

| Concern | File |
| --- | --- |
| CLI orchestration, positive/negative demos | `src/demo.ts` |
| Policy JSON builder, USDC interface, sweep-bot user | `src/policy.ts` |
| Admin + sweep-bot SDK clients | `src/turnkey.ts` |
| Networks, USDC addresses, env | `src/config.ts` |
| Setup & commands | `README.md` |

### APIs (SDK → Turnkey)

| PDF / docs reference | This PoC |
| --- | --- |
| `POST /public/v1/submit/create_wallet` | `apiClient.createWallet()` in `createEthereumWallet()` |
| Policy engine | `apiClient.createPolicy()` + conditions in `buildMerchantSweepPolicy()` |
| `POST /public/v1/submit/sign_transaction` | `apiClient.signTransaction()` — build unsigned ERC-20 transfer, sign, broadcast via ethers |

---

## Demo Walkthrough

**Duration:** 2–3 minutes live (+ Q&A)  
**Command:**

```bash
cd sdk/examples/payflow-demo
cp .env.local.example .env.local   # first time only
pnpm demo
```

From monorepo root: `pnpm --filter @turnkey/example-payflow-demo demo`

### Before the call

1. Fill `API_PUBLIC_KEY`, `API_PRIVATE_KEY`, `ORGANIZATION_ID` in `.env.local`.  
2. Optional: for a confirmed on-chain sweep, fund the **merchant address from Step 2 of the same run** (USDC via [Circle faucet](https://faucet.circle.com/), ETH for gas) **before Step 6** — each run creates a new merchant; re-running does not sweep a wallet funded on an earlier run.  
3. Optional: set `TREASURY_ADDRESS` to reuse a fixed treasury across runs.

### Script — what to say at each step

| Step | Terminal title | Talking point |
| --- | --- | --- |
| **1** | Create omnibus treasury wallet | “This is Payflow’s pooled treasury—one place consolidated USDC lands.” Note **Wallet ID** + **Address** (or `TREASURY_ADDRESS` if reused). |
| **2** | Create merchant deposit wallet | “Each merchant gets a dedicated deposit address; customers send USDC here.” |
| **3** | Register USDC contract interface | “Turnkey parses ERC-20 `transfer` calldata so we can enforce the recipient in policy.” |
| **4** | Provision sweep-bot API user | “Automation runs under a non-root key—not our admin key.” |
| **5** | Apply merchant policy | Walk through printed **Policy JSON**: USDC only, treasury `to` only, this wallet only, this user only. |
| **6** | **POSITIVE** | “Valid sweep: sweep-bot calls `sign_transaction`; we broadcast merchant → treasury. Policy allows the sign.” Show Activity ID; if funded, show tx hash + explorer. |
| **7** | **NEGATIVE** | “Same stolen key tries to sign USDC to an attacker address—Turnkey rejects at sign time.” |

### Terminology cheat sheet

| Term | In this demo |
| --- | --- |
| **Deposit wallet** | Merchant wallet (`Payflow Merchant …`) |
| **Omnibus / treasury** | Treasury wallet (`Payflow Treasury …` or `TREASURY_ADDRESS`) |
| **Sweep** | `USDC.transfer(treasury, amount)` from merchant to treasury |

### Verify treasury on the call

1. CLI prints treasury **address** in Step 1.  
2. Policy JSON shows the same address in `eth.tx.contract_call_args['to']`.  
3. Turnkey dashboard → Wallets → match wallet ID and address.

---

## Anticipated CTO questions

| Question | Suggested answer |
| --- | --- |
| **What if the sweep-bot key is stolen?** | It can only sign USDC transfers to your treasury on wallets covered by policy shown in the NEGATIVE demo. It cannot send ETH, other tokens, or USDC elsewhere. |
| **Can we have many merchants?** | Yes—one wallet + one wallet-scoped policy per merchant; admin API creates them on demand. |
| **How do we detect deposits in production?** | On-chain indexing, Turnkey webhooks, or periodic balance checks—then build unsigned transfer, `sign_transaction`, broadcast. |
| **Why `sign_transaction` instead of `eth_send_transaction`?** | Aligns with standard company-wallet flows; no Turnkey “eth send transaction” org feature required. Payflow controls broadcast and RPC. Production can adopt Turnkey broadcast/gas sponsorship later if enabled on the org. |
| **Mainnet readiness?** | Same pattern on Base (`PAYFLOW_NETWORK=base`); policies and addresses are network-specific. Merchant needs ETH for gas on that chain. |
| **Who holds root access?** | Admin key provisions wallets/policies; day-to-day sweeps use the limited sweep-bot user. |

---

## Org setup checklist (Payflow / operator)

| Item | Required? |
| --- | --- |
| Turnkey org + admin API key in `.env.local` | Yes |
| `sign_transaction` (default on quickstart orgs) | Yes — **no extra dashboard toggle** |
| `eth_send_transaction` / gas sponsorship | **No** — not used in this PoC |
| Merchant funded with **USDC** (testnet) | For on-chain transfer confirmation |
| Merchant funded with **ETH** (testnet) | For gas when broadcasting |
| Custom RPC | Optional (`SEPOLIA_RPC_URL`) |

---

## References

- [Sign Transaction API](https://docs.turnkey.com/api-reference/activities/sign-transaction)  
- [Turnkey Policy Engine](https://docs.turnkey.com/concepts/policies/overview)  
- [Ethereum policy examples](https://docs.turnkey.com/concepts/policies/examples/ethereum)  
- [Create Wallet API](https://docs.turnkey.com/api#tag/Wallets/operation/CreateWallet)  
- SDK examples: [`kitchen-sink`](../kitchen-sink), [`with-ethers`](../with-ethers)

---

## Optional: Loom recording checklist

1. Problem (30 sec)  
2. Architecture diagram (30 sec)  
3. Run `pnpm demo` — Steps 1–5 (60 sec)  
4. POSITIVE + NEGATIVE banners (60 sec)  
5. Close: “Fund merchant with USDC + ETH for live tx” + link to this doc
