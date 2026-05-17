# Payflow Demo

End-to-end proof of concept for **Payflow**, a fintech that needs:

1. **Dedicated deposit wallets** per merchant (created on demand)
2. **Automated USDC sweeps** into a single omnibus treasury wallet
3. **Policy-enforced restrictions** so compromised automation keys cannot drain funds

Built on [`@turnkey/sdk-server`](https://www.npmjs.com/package/@turnkey/sdk-server), following patterns from the [`kitchen-sink`](../kitchen-sink) and [`with-ethers`](../with-ethers) examples.

**Customer readout (CTO):** [docs/cto-readout.md](./docs/cto-readout.md) — problem summary, architecture, and live demo script.

## Prerequisites

- Node.js 18+
- A [Turnkey](https://app.turnkey.com) organization with API keys ([Quickstart](https://docs.turnkey.com/getting-started/quickstart))
- From the SDK monorepo root: `corepack enable && pnpm install && pnpm run build-all`

## Setup

```bash
cd examples/payflow-demo
cp .env.local.example .env.local
# Fill in API_PUBLIC_KEY, API_PRIVATE_KEY, ORGANIZATION_ID
```

Optional:

| Variable | Description |
| --- | --- |
| `PAYFLOW_NETWORK` | `sepolia` (default) or `base` |
| `TREASURY_ADDRESS` | Reuse an existing treasury instead of creating one |
| `SEPOLIA_RPC_URL` / `BASE_RPC_URL` | Custom RPC endpoints |

## Run

From `examples/payflow-demo`:

```bash
pnpm demo
```

From the monorepo root:

```bash
pnpm --filter @turnkey/example-payflow-demo demo
```

## What the demo does

| Step | Action |
| --- | --- |
| 1 | Creates (or loads) the **omnibus treasury** wallet |
| 2 | Creates a **merchant deposit** wallet |
| 3 | Uploads the **USDC ERC-20 ABI** as a smart contract interface for policy parsing |
| 4 | Creates a **non-root sweep-bot user** with a fresh API key (Payflow automation) |
| 5 | Applies a **wallet-scoped ALLOW policy**: only `USDC.transfer(treasury, …)` on that merchant wallet |
| 6 | **POSITIVE**: sweep-bot calls `sign_transaction`, then broadcasts merchant → treasury |
| 7 | **NEGATIVE**: sweep-bot attempts merchant → attacker; Turnkey rejects at sign time |

### Sweep path

Sweeps use **`POST /public/v1/submit/sign_transaction`** (`apiClient.signTransaction()`). The demo builds an unsigned ERC-20 `transfer`, Turnkey signs it (policy runs on the SIGN activity), then **ethers broadcasts** via your RPC.

This does **not** require Turnkey’s `eth_send_transaction` org feature. The merchant wallet must hold a small amount of **native ETH for gas** on the target network.

### Policy shape

The policy uses Turnkey's [smart contract interface](https://docs.turnkey.com/concepts/policies/smart-contract-interfaces) parsing so the recipient inside `transfer(address,uint256)` is enforced:

```text
activity.action == 'SIGN'
&& wallet.id == '<merchantWalletId>'
&& eth.tx.to == '<usdcContract>'
&& eth.tx.function_name == 'transfer'
&& eth.tx.function_signature == '0xa9059cbb'
&& eth.tx.contract_call_args['to'] == '<treasuryAddress>'
```

Consensus is limited to the sweep-bot user, mirroring a least-privilege automation credential.

## Live on-chain sweep

Policy checks run even with a zero USDC balance (sign may succeed; broadcast is skipped until funded).

Each `pnpm demo` run creates a **new** merchant deposit wallet. Re-running the script does **not** sweep a merchant you funded on a previous run.

### Policy-only (default)

Run `pnpm demo` once with no funding. Steps 6–7 still exercise allow/deny at sign time; broadcast is skipped when the merchant has no USDC or ETH.

### Confirmed on-chain transfer

Fund the **merchant address printed in Step 2 of the same run** before Step 6 executes:

1. Start `pnpm demo` and copy the merchant address from Step 2.
2. In another terminal, fund that address with **USDC** (Sepolia: [Circle faucet](https://faucet.circle.com/)) and **native ETH** for gas (Sepolia: e.g. [Alchemy Sepolia faucet](https://www.alchemy.com/faucets/ethereum/sepolia)).
3. Let the script continue to Step 6 — it broadcasts only if both balances are non-zero when Step 6 runs.

Optional: set `TREASURY_ADDRESS` in `.env.local` to reuse the same omnibus treasury across runs (merchant wallets are still created fresh each time).

## Org setup (what you need on your side)

| Requirement | Notes |
| --- | --- |
| **API keys** | Admin key in `.env.local`; demo creates sweep-bot key automatically |
| **Signing** | Standard quickstart orgs support `sign_transaction` — no extra feature flag |
| **Policies** | Created by the demo; no dashboard change required |
| **`eth_send_transaction`** | **Not used** — no need to enable Turnkey gas sponsorship / broadcast feature |
| **RPC** | Public Sepolia RPC by default; override with `SEPOLIA_RPC_URL` if needed |

## References

- [Sign Transaction API](https://docs.turnkey.com/api-reference/activities/sign-transaction)
- [Create Wallet](https://docs.turnkey.com/api#tag/Wallets/operation/CreateWallet)
- [Policy Engine](https://docs.turnkey.com/concepts/policies/overview)
- [Ethereum policy examples](https://docs.turnkey.com/concepts/policies/examples/ethereum)
