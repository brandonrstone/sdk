import type { TurnkeyApiClient } from "@turnkey/sdk-server";
import {
  ERC20_TRANSFER_ABI,
  POLICY_NAME_PREFIX,
  SWEEP_BOT_API_KEY_NAME,
  SWEEP_BOT_USER_NAME,
  type NetworkConfig,
} from "./config";

export function buildMerchantSweepPolicy(params: {
  merchantWalletId: string;
  usdcAddress: string;
  treasuryAddress: string;
  sweepBotUserId: string;
}) {
  const usdc = params.usdcAddress.toLowerCase();
  const treasury = params.treasuryAddress.toLowerCase();

  const condition = [
    "activity.action == 'SIGN'",
    `wallet.id == '${params.merchantWalletId}'`,
    `eth.tx.to == '${usdc}'`,
    "eth.tx.function_name == 'transfer'",
    "eth.tx.function_signature == '0xa9059cbb'",
    `eth.tx.contract_call_args['to'] == '${treasury}'`,
  ].join(" && ");

  return {
    policyName: `${POLICY_NAME_PREFIX}-${params.merchantWalletId.slice(0, 8)}`,
    effect: "EFFECT_ALLOW" as const,
    consensus: `approvers.any(user, user.id == '${params.sweepBotUserId}')`,
    condition,
    notes: "Payflow: merchant deposit wallets may only sign USDC transfer() calls to the omnibus treasury.",
  };
}

export async function ensureUsdcSmartContractInterface({
  apiClient,
  organizationId,
  network,
}: {
  apiClient: TurnkeyApiClient;
  organizationId: string;
  network: NetworkConfig;
}) {
  const usdcAddress = network.usdc.address.toLowerCase();
  const existing = await apiClient.getSmartContractInterfaces({ organizationId });
  const found = existing.smartContractInterfaces.find((iface) => iface.smartContractAddress.toLowerCase() === usdcAddress);

  if (found) {
    return found.smartContractInterfaceId;
  }

  const created = await apiClient.createSmartContractInterface({
    organizationId,
    type: "SMART_CONTRACT_INTERFACE_TYPE_ETHEREUM",
    label: `Payflow ${network.usdc.symbol} (${network.label})`,
    notes: "ERC-20 transfer() parsing for Payflow merchant sweep policies.",
    smartContractAddress: network.usdc.address,
    smartContractInterface: JSON.stringify(ERC20_TRANSFER_ABI),
  });

  const interfaceId = created.activity.result.createSmartContractInterfaceResult?.smartContractInterfaceId;

  if (!interfaceId) {
    throw new Error("Failed to register USDC smart contract interface.");
  }

  return interfaceId;
}

export async function findPolicyByName(apiClient: TurnkeyApiClient, organizationId: string, policyName: string) {
  const { policies } = await apiClient.getPolicies({ organizationId });
  return policies.find((policy) => policy.policyName === policyName);
}

export async function findSweepBotUser(apiClient: TurnkeyApiClient, organizationId: string, publicKey: string) {
  const { users } = await apiClient.getUsers({ organizationId });
  return users.find(
    (user) =>
      user.userName === SWEEP_BOT_USER_NAME &&
      user.apiKeys.some((key) => key.credential.publicKey === publicKey),
  );
}

export async function ensureSweepBotUser({
  apiClient,
  organizationId,
  publicKey,
}: {
  apiClient: TurnkeyApiClient;
  organizationId: string;
  publicKey: string;
}) {
  const existing = await findSweepBotUser(apiClient, organizationId, publicKey);
  if (existing) {
    return existing.userId;
  }

  const { userIds } = await apiClient.createUsers({
    organizationId,
    users: [
      {
        userName: SWEEP_BOT_USER_NAME,
        userTags: [],
        apiKeys: [
          {
            apiKeyName: SWEEP_BOT_API_KEY_NAME,
            publicKey,
            curveType: "API_KEY_CURVE_P256",
          },
        ],
        authenticators: [],
        oauthProviders: [],
      },
    ],
  });

  const userId = userIds?.[0];
  if (!userId) {
    throw new Error("Failed to create Payflow sweep bot user.");
  }

  return userId;
}
