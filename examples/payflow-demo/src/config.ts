import * as path from "path";
import * as dotenv from "dotenv";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });

export type SupportedNetwork = "sepolia" | "base";

export type EvmCaip2 = "eip155:11155111" | "eip155:8453";

export type NetworkConfig = {
  label: string;
  caip2: EvmCaip2;
  chainId: number;
  rpcUrl: string;
  explorerBaseUrl: string;
  usdc: {
    address: string;
    decimals: number;
    symbol: string;
  };
};

export const NETWORKS: Record<SupportedNetwork, NetworkConfig> = {
  sepolia: {
    label: "Ethereum Sepolia",
    caip2: "eip155:11155111",
    chainId: 11_155_111,
    rpcUrl: process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com",
    explorerBaseUrl: "https://sepolia.etherscan.io",
    usdc: {
      address: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
      decimals: 6,
      symbol: "USDC",
    },
  },
  base: {
    label: "Base Mainnet",
    caip2: "eip155:8453",
    chainId: 8453,
    rpcUrl: process.env.BASE_RPC_URL ?? "https://mainnet.base.org",
    explorerBaseUrl: "https://basescan.org",
    usdc: {
      address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      decimals: 6,
      symbol: "USDC",
    },
  },
};

export const ERC20_ABI = [
  "function balanceOf(address owner) view returns (uint256)",
  "function transfer(address to, uint256 amount) returns (bool)",
];

/** Minimal ERC-20 ABI for Turnkey smart contract interface / policy parsing */
export const ERC20_TRANSFER_ABI = [
  {
    type: "function",
    name: "transfer",
    inputs: [{ name: "to", type: "address" }, { name: "value", type: "uint256" }],
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "nonpayable",
  },
];

export const POLICY_NAME_PREFIX = "payflow-merchant-usdc-to-treasury";
export const SWEEP_BOT_USER_NAME = "payflow-sweep-bot";
export const SWEEP_BOT_API_KEY_NAME = "payflow-sweep-bot-key";

/** Attacker wallet used in the negative demo (Does not possess a matching ALLOW policy) */
export const MALICIOUS_RECIPIENT = "0x000000000000000000000000000000000000dEaD";

export function resolveNetwork(): SupportedNetwork {
  const configured = (process.env.PAYFLOW_NETWORK ?? "sepolia").toLowerCase();
  if (configured === "sepolia" || configured === "base") {
    return configured;
  }
  throw new Error(`Invalid PAYFLOW_NETWORK "${configured}". Use "sepolia" or "base".`);
}

export function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing ${name}. Copy .env.local.example to .env.local.`);
  }
  return value;
}

