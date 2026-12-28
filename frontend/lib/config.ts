// Values shown in copy and used by the monitor. They mirror the deployment
// defaults so the docs and the interface never disagree. Live screens prefer
// what the API reports when it reports it.

const SERVICES_PAUSED_DEFAULT = false;
const EXPECTED_RETURN_DEFAULT = "2026-10-25";

export const SITE = {
  name: "Onchain Monitoring Platform",
  origin: "https://swm.josephdara.com",
  repository: "https://github.com/Josephdara/stablecoin-whale-monitor",
  runbook: "https://github.com/Josephdara/stablecoin-whale-monitor/blob/main/docs/RUNBOOK.md",
  issues: "https://github.com/Josephdara/stablecoin-whale-monitor/issues",
} as const;

export type Token = "USDC" | "USDT" | "USDe";

export const TOKENS: Array<{ symbol: Token; address: string; decimals: number }> = JSON.parse(process.env.TOKENS ?? "[]");

export function findToken(symbol: string) {
  return TOKENS.find((token) => token.symbol.toLowerCase() === symbol.toLowerCase());
}

export type WatchedWallet = { name: string; address: string; source: string };

export const WATCHED_WALLETS: WatchedWallet[] = JSON.parse(process.env.WATCHED_WALLETS ?? "[]");

export function watchedWallet(address: string) {
  return WATCHED_WALLETS.find((wallet) => wallet.address === address);
}

export const COVERAGE = {
  network: "Ethereum mainnet",
  chainId: 1,
  indexThreshold: "100000",
  alertThreshold: "1000000",
  confirmationBlocks: 6,
  blockTimeSeconds: 12,
  pollIntervalSeconds: 3600,
  apiRefreshSeconds: 30,
  monitorRefreshSeconds: 30,
  retentionDays: 7,
  maxStaleMinutes: 10,
  pageSize: 50,
  rateLimitRequests: 60,
  rateLimitWindowSeconds: 60,
} as const;

export const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL ?? "";

export const MAINTENANCE = {
  paused: parseFlag(process.env.NEXT_PUBLIC_SERVICES_PAUSED, SERVICES_PAUSED_DEFAULT),
  expectedReturn: process.env.NEXT_PUBLIC_EXPECTED_RETURN?.trim() || EXPECTED_RETURN_DEFAULT,
};

// Set when the checkpoint is moved forward after a pause, as YYYY-MM-DD.
export const HISTORY_STARTS = process.env.NEXT_PUBLIC_HISTORY_STARTS?.trim() || null;

export const CONFIRMATION_SECONDS = COVERAGE.confirmationBlocks * COVERAGE.blockTimeSeconds;

function parseFlag(value: string | undefined, fallback: boolean) {
  const normalized = value?.trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  return fallback;
}
