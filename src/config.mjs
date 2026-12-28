import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import tokens from "./tokens.json" with { type: "json" };
import watchedWallets from "./watched-wallets.json" with { type: "json" };

export function loadDotEnv(path = resolve(process.cwd(), ".env"), env = process.env) {
  let contents;
  try {
    contents = readFileSync(path, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }

  for (const sourceLine of contents.split(/\r?\n/)) {
    const line = sourceLine.trim();
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator < 1) throw new Error(`Invalid .env line: ${sourceLine}`);
    const key = line.slice(0, separator).trim().replace(/^export\s+/, "");
    let value = line.slice(separator + 1).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(`Invalid .env key: ${key}`);
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) value = value.slice(1, -1);
    if (env[key] === undefined) env[key] = value;
  }
}

export function loadIndexerConfig(env = process.env) {
  const storage = loadStorageConfig(env);
  const rpcUrl = required(env, "GOOGLE_BLOCKCHAIN_RPC_URL");
  const parsedUrl = new URL(rpcUrl);
  if (parsedUrl.protocol !== "https:" && !isLoopback(parsedUrl.hostname)) {
    throw new Error("GOOGLE_BLOCKCHAIN_RPC_URL must use HTTPS");
  }

  const config = {
    ...storage,
    rpcUrl,
    chain: "ethereum",
    chainId: integer(env, "CHAIN_ID", { min: 1, max: 2 ** 31 - 1 }),
    startBlock: integer(env, "START_BLOCK", { min: 0 }),
    confirmationBuffer: integer(env, "CONFIRMATION_BUFFER", { min: 0, max: 1_000 }),
    blockBatchSize: integer(env, "BLOCK_BATCH_SIZE", { min: 1, max: 10_000 }),
    rpcLogChunkSize: integer(env, "RPC_LOG_CHUNK_SIZE", { min: 1, max: 10_000 }),
    pollIntervalMs: integer(env, "POLL_INTERVAL_MS", { min: 1_000, max: 3_600_000 }),
    rpcTimeoutMs: integer(env, "RPC_TIMEOUT_MS", { min: 1_000, max: 120_000 }),
    rpcMaxRetries: integer(env, "RPC_MAX_RETRIES", { min: 0, max: 8 }),
    rpcRetryBaseMs: integer(env, "RPC_RETRY_BASE_MS", { min: 100, max: 60_000 }),
    maxRpcResponseBytes: integer(env, "MAX_RPC_RESPONSE_BYTES", { min: 1_024, max: 150_000_000 }),
    minimumAmount: decimal(env, "MIN_AMOUNT"),
    watchedAddresses: watchedAddresses(watchedWallets),
    transferTopic: topic(env, "TRANSFER_TOPIC"),
    tokens,
    lockFile: resolve(process.cwd(), env.INDEXER_LOCK_FILE || "data/indexer.lock"),
  };

  for (const { symbol, address } of tokens) {
    if (!/^0x[0-9a-f]{40}$/.test(address)) throw new Error(`Token ${symbol} must have a lowercase address`);
  }
  if (new Set(tokens.map((item) => item.address)).size !== tokens.length) {
    throw new Error("Configured token addresses must be unique");
  }
  if (config.rpcLogChunkSize > config.blockBatchSize) {
    throw new Error("RPC_LOG_CHUNK_SIZE cannot exceed BLOCK_BATCH_SIZE");
  }
  return config;
}

export function loadApiConfig(env = process.env) {
  const config = {
    ...loadStorageConfig(env),
    port: integer(env, "API_PORT", { min: 1, max: 65_535 }),
    host: env.API_HOST?.trim() || "127.0.0.1",
    refreshMs: integer(env, "API_REFRESH_MS", { min: 1_000, max: 3_600_000 }),
    refreshDeadlineMs: optionalInteger(env, "API_REFRESH_DEADLINE_MS", 5_000, { min: 100, max: 60_000 }),
    maxStaleMs: optionalInteger(env, "API_MAX_STALE_MS", 600_000, { min: 1_000, max: 86_400_000 }),
    maxPageSize: integer(env, "API_MAX_PAGE_SIZE", { min: 1, max: 200 }),
    allowedOrigins: origins(env, "API_ALLOWED_ORIGIN"),
    chainId: integer(env, "CHAIN_ID", { min: 1, max: 2 ** 31 - 1 }),
    retentionDays: integer(env, "RETENTION_DAYS", { min: 1, max: 365 }),
    // Indexer settings reported by /api/health. Optional: reported as null when unset.
    minimumAmount: optionalDecimal(env, "MIN_AMOUNT"),
    confirmationBuffer: optionalInteger(env, "CONFIRMATION_BUFFER", null, { min: 0, max: 1_000 }),
    pollIntervalMs: optionalInteger(env, "POLL_INTERVAL_MS", null, { min: 1_000, max: 3_600_000 }),
  };
  if (config.maxStaleMs < config.refreshMs) {
    throw new Error("API_MAX_STALE_MS cannot be less than API_REFRESH_MS");
  }
  return config;
}

export function loadAlerterConfig(env = process.env) {
  return {
    gcsEventsBucket: required(env, "GCS_EVENTS_BUCKET"),
    port: integer(env, "API_PORT", { min: 1, max: 65_535 }),
    host: env.API_HOST?.trim() || "127.0.0.1",
    alertMinimumAmount: decimal(env, "ALERT_MIN_AMOUNT"),
    emailTo: required(env, "ALERT_EMAIL_TO"),
    emailFrom: required(env, "ALERT_EMAIL_FROM"),
    gmailAppPassword: required(env, "GMAIL_APP_PASSWORD"),
  };
}

function loadStorageConfig(env) {
  const backend = required(env, "STORAGE_BACKEND").toLowerCase();
  if (!new Set(["local", "gcs"]).has(backend)) {
    throw new Error("STORAGE_BACKEND must be local or gcs");
  }
  return {
    storageBackend: backend,
    localStorageRoot: resolve(process.cwd(), env.LOCAL_STORAGE_ROOT || "data/local-storage"),
    gcsEventsBucket: backend === "gcs" ? required(env, "GCS_EVENTS_BUCKET") : "",
    gcsStateBucket: backend === "gcs" ? required(env, "GCS_STATE_BUCKET") : "",
  };
}

function watchedAddresses(wallets) {
  for (const { name, address } of wallets) {
    if (!/^0x[0-9a-f]{40}$/.test(address)) throw new Error(`Watched wallet ${name} must have a lowercase address`);
  }
  return new Set(wallets.map((wallet) => wallet.address));
}

function required(env, key) {
  const value = env[key]?.trim();
  if (!value) throw new Error(`Missing required environment value: ${key}`);
  return value;
}

function integer(env, key, { min, max = Number.MAX_SAFE_INTEGER }) {
  const raw = required(env, key);
  if (!/^[0-9]+$/.test(raw)) throw new Error(`${key} must be an integer`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${key} must be between ${min} and ${max}`);
  }
  return value;
}

function optionalInteger(env, key, fallback, bounds) {
  return env[key]?.trim() ? integer(env, key, bounds) : fallback;
}

function optionalDecimal(env, key) {
  return env[key]?.trim() ? decimal(env, key) : null;
}

function decimal(env, key) {
  const value = required(env, key);
  if (!/^[0-9]+(?:\.[0-9]+)?$/.test(value)) throw new Error(`${key} must be a non-negative decimal`);
  return value;
}

function topic(env, key) {
  const value = required(env, key).toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(value)) throw new Error(`${key} must be a 32-byte topic`);
  return value;
}

function origins(env, key) {
  const values = (env[key] ?? "").split(",").map((value) => value.trim()).filter(Boolean);
  for (const value of values) {
    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      throw new Error(`${key} has an invalid origin: ${value}`);
    }
    if (parsed.origin !== value) throw new Error(`${key} entries must be bare origins: ${value}`);
  }
  return values;
}

function isLoopback(hostname) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}
