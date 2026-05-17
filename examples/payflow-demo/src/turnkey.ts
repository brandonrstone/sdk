import { Turnkey } from "@turnkey/sdk-server";
import { requireEnv } from "./config";

export function getAdminClient() {
  return new Turnkey({
    apiBaseUrl: process.env.BASE_URL ?? "https://api.turnkey.com",
    apiPublicKey: requireEnv("API_PUBLIC_KEY"),
    apiPrivateKey: requireEnv("API_PRIVATE_KEY"),
    defaultOrganizationId: requireEnv("ORGANIZATION_ID"),
  });
}

export function getSweepBotClient(params: {
  publicKey: string;
  privateKey: string;
  organizationId: string;
}) {
  return new Turnkey({
    apiBaseUrl: process.env.BASE_URL ?? "https://api.turnkey.com",
    apiPublicKey: params.publicKey,
    apiPrivateKey: params.privateKey,
    defaultOrganizationId: params.organizationId,
  });
}
