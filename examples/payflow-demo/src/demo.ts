import * as crypto from "crypto";
import { generateP256KeyPair } from "@turnkey/crypto";
import type { TurnkeyApiClient } from "@turnkey/sdk-server";
import { ethers } from "ethers";
import {
  ERC20_ABI,
  MALICIOUS_RECIPIENT,
  NETWORKS,
  type NetworkConfig,
  requireEnv,
  resolveNetwork,
} from "./config";
import { banner, fail, info, kv, ok, step } from "./log";
import { buildMerchantSweepPolicy, ensureSweepBotUser, ensureUsdcSmartContractInterface } from "./policy";
import { getAdminClient, getSweepBotClient } from "./turnkey";

function formatUsdc(amount: bigint, decimals: number): string {
  return ethers.formatUnits(amount, decimals);
}

async function createEthereumWallet(apiClient: TurnkeyApiClient, organizationId: string, walletName: string) {
  const { walletId, addresses } = await apiClient.createWallet({
    organizationId,
    walletName,
    accounts: [
      {
        curve: "CURVE_SECP256K1",
        pathFormat: "PATH_FORMAT_BIP32",
        path: "m/44'/60'/0'/0/0",
        addressFormat: "ADDRESS_FORMAT_ETHEREUM",
      },
    ],
  });

  const address = addresses?.[0];
  if (!walletId || !address) {
    throw new Error(`Failed to create wallet "${walletName}".`);
  }

  return { walletId, address };
}

async function getUsdcBalance(provider: ethers.JsonRpcProvider, tokenAddress: string, owner: string): Promise<bigint> {
  const contract = new ethers.Contract(tokenAddress, ERC20_ABI, provider);
  return contract.getFunction("balanceOf").staticCall(owner) as Promise<bigint>;
}

async function getEthBalance(provider: ethers.JsonRpcProvider, address: string): Promise<bigint> {
  return provider.getBalance(address);
}

/** Build, sign via Turnkey (`sign_transaction`), and broadcast an ERC-20 transfer. */
async function signAndBroadcastUsdcTransfer({
  apiClient,
  provider,
  network,
  organizationId,
  from,
  tokenAddress,
  recipient,
  amount,
  broadcast,
}: {
  apiClient: TurnkeyApiClient;
  provider: ethers.JsonRpcProvider;
  network: NetworkConfig;
  organizationId: string;
  from: string;
  tokenAddress: string;
  recipient: string;
  amount: bigint;
  /** When false, only call sign_transaction (policy check) without broadcasting. */
  broadcast: boolean;
}): Promise<{
  activity: Awaited<ReturnType<TurnkeyApiClient["signTransaction"]>>["activity"];
  txHash?: string;
}> {
  const iface = new ethers.Interface(ERC20_ABI);
  const data = iface.encodeFunctionData("transfer", [recipient, amount]);

  const [nonce, feeData] = await Promise.all([
    provider.getTransactionCount(from),
    provider.getFeeData(),
  ]);

  if (!feeData.maxFeePerGas || !feeData.maxPriorityFeePerGas) {
    throw new Error("Could not fetch EIP-1559 fee data from RPC.");
  }

  const unsignedSerialized = ethers.Transaction.from({
    type: 2,
    chainId: network.chainId,
    to: tokenAddress,
    data,
    nonce,
    gasLimit: 120_000n,
    maxFeePerGas: feeData.maxFeePerGas,
    maxPriorityFeePerGas: feeData.maxPriorityFeePerGas,
  }).unsignedSerialized;

  const unsignedTransaction = unsignedSerialized.startsWith("0x")
    ? unsignedSerialized
    : `0x${unsignedSerialized}`;

  const { activity, signedTransaction } = await apiClient.signTransaction({
    organizationId,
    signWith: from,
    type: "TRANSACTION_TYPE_ETHEREUM",
    unsignedTransaction,
  });

  if (activity.status !== "ACTIVITY_STATUS_COMPLETED") {
    return { activity };
  }

  if (!broadcast) {
    return { activity };
  }

  const signed = signedTransaction.startsWith("0x") ? signedTransaction : `0x${signedTransaction}`;
  const tx = await provider.broadcastTransaction(signed);
  const receipt = await tx.wait();
  return { activity, txHash: receipt?.hash ?? tx.hash };
}

async function main() {
  const organizationId = requireEnv("ORGANIZATION_ID");
  const networkKey = resolveNetwork();
  const network = NETWORKS[networkKey];
  const admin = getAdminClient();
  const adminClient = admin.apiClient();
  const provider = new ethers.JsonRpcProvider(network.rpcUrl);

  banner("Payflow × Turnkey — Merchant deposit & treasury sweep demo");
  kv("Organization", organizationId);
  kv("Network", `${network.label} (${network.caip2})`);
  kv("USDC contract", network.usdc.address);
  kv("Sweep path", "sign_transaction → local broadcast (ethers)");

  // ── Step 1: Treasury (omnibus) wallet ─────────────────────────────────────
  step(1, "Create omnibus treasury wallet");
  let treasuryAddress = process.env.TREASURY_ADDRESS?.trim();
  if (treasuryAddress) {
    info("Using TREASURY_ADDRESS from environment.");
    kv("Treasury address", treasuryAddress);
  } else {
    const treasury = await createEthereumWallet(
      adminClient,
      organizationId,
      `Payflow Treasury ${crypto.randomBytes(2).toString("hex")}`,
    );
    treasuryAddress = treasury.address;
    ok(`Treasury wallet created`);
    kv("Wallet ID", treasury.walletId);
    kv("Address", treasuryAddress);
  }

  // ── Step 2: Merchant deposit wallet ───────────────────────────────────────
  step(2, "Create merchant deposit wallet");
  const merchant = await createEthereumWallet(
    adminClient,
    organizationId,
    `Payflow Merchant ${crypto.randomBytes(2).toString("hex")}`,
  );
  ok("Merchant deposit wallet created");
  kv("Wallet ID", merchant.walletId);
  kv("Address", merchant.address);

  // ── Step 3: Register USDC ABI for policy parsing ──────────────────────────
  step(3, "Register USDC contract interface (policy engine)");
  const interfaceId = await ensureUsdcSmartContractInterface({
    apiClient: adminClient,
    organizationId,
    network,
  });
  ok(`Smart contract interface ready (${interfaceId})`);

  // ── Step 4: Sweep automation identity (simulates Payflow backend) ─────────
  step(4, "Provision sweep-bot API user (non-root automation key)");
  const sweepBotKeys = generateP256KeyPair();
  const sweepBotUserId = await ensureSweepBotUser({
    apiClient: adminClient,
    organizationId,
    publicKey: sweepBotKeys.publicKey,
  });
  ok("Sweep bot user ready (this key simulates Payflow's automation API)");
  kv("User ID", sweepBotUserId);
  kv("API public key", `${sweepBotKeys.publicKey.slice(0, 16)}…`);

  // ── Step 5: Restrictive policy ────────────────────────────────────────────
  step(5, "Apply merchant policy — USDC-only sweeps to treasury");
  const policyPayload = buildMerchantSweepPolicy({
    merchantWalletId: merchant.walletId,
    usdcAddress: network.usdc.address,
    treasuryAddress,
    sweepBotUserId,
  });

  const { policyId } = await adminClient.createPolicy({ organizationId, ...policyPayload });
  ok("Policy applied");
  kv("Policy ID", policyId ?? "(pending)");

  info("Policy condition (plain English):");
  info("  • Only SIGN activities on this merchant wallet");
  info("  • Calldata must be USDC.transfer(treasury, amount)");
  info("  • All other outbound transactions are denied (default-deny)");

  console.log("");
  console.log("  Policy JSON:");
  console.log(
    JSON.stringify(
      {
        policyName: policyPayload.policyName,
        effect: policyPayload.effect,
        consensus: policyPayload.consensus,
        condition: policyPayload.condition,
      },
      null,
      2,
    )
      .split("\n")
      .map((line) => `  ${line}`)
      .join("\n"),
  );

  const sweepBot = getSweepBotClient({
    publicKey: sweepBotKeys.publicKey,
    privateKey: sweepBotKeys.privateKey,
    organizationId,
  });
  const sweepBotClient = sweepBot.apiClient();

  const [usdcBalance, ethBalance] = await Promise.all([
    getUsdcBalance(provider, network.usdc.address, merchant.address),
    getEthBalance(provider, merchant.address),
  ]);
  const sweepAmount = usdcBalance > 0n ? usdcBalance : 500_000n; // 0.5 USDC if unfunded (policy-only)

  const usdcFaucetHint =
    networkKey === "sepolia"
      ? "https://faucet.circle.com/ (USDC → Ethereum Sepolia)"
      : "your Base mainnet USDC source";

  if (usdcBalance === 0n) {
    info(
      `Merchant has 0 USDC — policy signing still runs; fund ${merchant.address} with ${network.usdc.symbol} (${usdcFaucetHint}) for a live transfer.`,
    );
  } else {
    info(`Detected ${formatUsdc(usdcBalance, network.usdc.decimals)} ${network.usdc.symbol} on merchant wallet.`);
  }

  const gasFaucetHint =
    networkKey === "sepolia"
      ? "https://www.alchemy.com/faucets/ethereum/sepolia"
      : "your Base ETH source";

  if (ethBalance === 0n) {
    info(
      `Merchant has 0 native ETH for gas — fund ${merchant.address} on ${network.label} (${gasFaucetHint}) before broadcasting.`,
    );
  } else {
    info(`Merchant ETH balance: ${ethers.formatEther(ethBalance)} ETH (gas).`);
  }

  const canBroadcast = usdcBalance > 0n && ethBalance > 0n;

  // ── Step 6: POSITIVE — sweep to treasury ──────────────────────────────────
  banner("POSITIVE — Valid sweep to omnibus treasury");
  kv("From (merchant)", merchant.address);
  kv("To (treasury)", treasuryAddress);
  kv("Amount", `${formatUsdc(sweepAmount, network.usdc.decimals)} ${network.usdc.symbol}`);
  kv("API", "POST /public/v1/submit/sign_transaction");

  try {
    const { activity, txHash } = await signAndBroadcastUsdcTransfer({
      apiClient: sweepBotClient,
      provider,
      network,
      organizationId,
      from: merchant.address,
      tokenAddress: network.usdc.address,
      recipient: treasuryAddress,
      amount: sweepAmount,
      broadcast: canBroadcast,
    });

    if (activity.status === "ACTIVITY_STATUS_COMPLETED") {
      ok("Policy allowed sign_transaction");
      kv("Activity ID", activity.id ?? "n/a");

      if (txHash) {
        ok(
          `Sweep success: ${formatUsdc(sweepAmount, network.usdc.decimals)} ${network.usdc.symbol} transferred`,
        );
        kv("Tx hash", txHash);
        kv("Explorer", `${network.explorerBaseUrl}/tx/${txHash}`);
      } else if (!canBroadcast) {
        ok("Policy evaluation passed — fund merchant with USDC + ETH to broadcast on-chain");
      } else {
        info("Signed but no tx hash returned (broadcast may have failed).");
      }
    } else {
      info(`Activity status: ${activity.status}`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fail(`Valid sweep was rejected: ${message}`);
  }

  // ── Step 7: NEGATIVE — attacker drain attempt ─────────────────────────────
  banner("NEGATIVE — Compromised API key sends USDC to attacker");
  info("Simulating a stolen sweep-bot key attempting to drain the merchant wallet.");
  kv("Malicious recipient", MALICIOUS_RECIPIENT);

  try {
    const attack = await signAndBroadcastUsdcTransfer({
      apiClient: sweepBotClient,
      provider,
      network,
      organizationId,
      from: merchant.address,
      tokenAddress: network.usdc.address,
      recipient: MALICIOUS_RECIPIENT,
      amount: sweepAmount,
      broadcast: false,
    });

    if (attack.activity.status === "ACTIVITY_STATUS_COMPLETED") {
      fail("Attack sign_transaction was NOT blocked — review policies on your org.");
    } else {
      ok("Transaction rejected by Turnkey policy engine");
      info(`Activity status: ${attack.activity.status}`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ok("Transaction rejected by Turnkey policy engine");
    info(`Reason: ${message}`);
  }

  banner("Demo complete");
  console.log("");
  console.log("Summary:");
  console.log("  • Merchant wallets are created on demand and isolated by wallet-scoped policy.");
  console.log("  • Automation keys can only sign USDC.transfer() to your treasury — nothing else.");
  console.log("  • Sweeps use sign_transaction; Payflow (or this script) broadcasts via your RPC.");
  console.log(`  • Fund merchant with ${network.usdc.symbol} + native ETH for gas on ${network.label} to confirm on-chain.`);
  console.log("");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
