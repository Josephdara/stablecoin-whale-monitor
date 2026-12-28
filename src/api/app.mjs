import express from "express";
import { eventKey, parseAmount } from "../event.mjs";
import tokens from "../tokens.json" with { type: "json" };

const TOKEN_DECIMALS = new Map(tokens.map((token) => [token.symbol, token.decimals]));

export class EventIndex {
  constructor(storage, chainId = 1, retentionDays = 0) {
    this.storage = storage;
    this.chainId = chainId;
    this.retentionDays = retentionDays;
    this.events = [];
    this.eventObjectNames = new Set();
    this.highestObjectName = null;
    this.refreshedAt = null;
    this.lastError = null;
    this.refreshPromise = null;
    this.refreshTimer = null;
  }

  // Refreshes on a timer instead of on the request path. Requires CPU to stay
  // allocated between requests (cpu_idle = false on the Cloud Run service),
  // which is how the API is deployed.
  startBackgroundRefresh(intervalMs) {
    if (this.refreshTimer || !intervalMs) return;
    this.refreshTimer = setInterval(() => {
      this.refresh().catch((error) => {
        console.error(JSON.stringify({
          level: "error",
          component: "api",
          event: "background_refresh_failed",
          message: error instanceof Error ? error.message : String(error),
        }));
      });
    }, intervalMs);
    this.refreshTimer.unref?.();
  }

  stopBackgroundRefresh() {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  refresh() {
    if (!this.refreshPromise) {
      this.refreshPromise = this.refreshOnce().finally(() => {
        this.refreshPromise = null;
      });
    }
    return this.refreshPromise;
  }

  async refreshOnce() {
    try {
      if (typeof this.storage.iterateEvents === "function") {
        const additions = [];
        const objectNames = [];
        for await (const { name, event } of this.storage.iterateEvents({
          knownNames: this.eventObjectNames,
          startOffset: this.highestObjectName ?? undefined,
        })) {
          validateEvent(event, this.chainId);
          additions.push(event);
          objectNames.push(name);
        }
        if (additions.length) {
          const combined = this.events.length ? [...this.events, ...additions] : additions;
          this.events = deduplicate(combined).sort(compareNewestFirst);
          for (const name of objectNames) {
            this.eventObjectNames.add(name);
            if (this.highestObjectName === null || name > this.highestObjectName) {
              this.highestObjectName = name;
            }
          }
        }
      } else {
        const events = await this.storage.listEvents();
        for (const event of events) validateEvent(event, this.chainId);
        this.events = deduplicate(events).sort(compareNewestFirst);
      }
      this.prune();
      this.refreshedAt = new Date().toISOString();
      this.lastError = null;
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }

  isStale(maxAgeMs, now = Date.now()) {
    if (this.refreshedAt === null) return true;
    const refreshedAtMs = Date.parse(this.refreshedAt);
    return !Number.isFinite(refreshedAtMs) || now - refreshedAtMs >= maxAgeMs;
  }

  async ensureFresh(maxAgeMs, refreshDeadlineMs = 0) {
    if (!this.isStale(maxAgeMs)) return;
    const refreshed = this.refresh();
    if (!refreshDeadlineMs) {
      await refreshed;
      return;
    }
    let deadlineTimer;
    try {
      await Promise.race([
        refreshed,
        new Promise((_, reject) => {
          deadlineTimer = setTimeout(
            () => reject(new Error(`Event index refresh exceeded ${refreshDeadlineMs}ms`)),
            refreshDeadlineMs,
          );
        }),
      ]);
    } finally {
      clearTimeout(deadlineTimer);
    }
  }

  prune(now = Date.now()) {
    if (!this.retentionDays) return;
    const cutoff = now - this.retentionDays * 86_400_000;
    this.events = this.events.filter((event) => Date.parse(event.blockTimestamp) >= cutoff);
  }

  query({ token, minimumAmount, address, limit, cursor }) {
    this.prune();
    const filtered = this.events.filter((event) => {
      if (token && event.token !== token) return false;
      const decimals = TOKEN_DECIMALS.get(event.token);
      const amount = parseAmount(event.amount, decimals);
      if (address) {
        if (event.from !== address && event.to !== address) return false;
      } else if (amount < parseAmount(event.threshold, decimals)) return false;
      if (minimumAmount && amount < parseAmount(minimumAmount, decimals)) return false;
      return true;
    });

    let start = 0;
    if (cursor) {
      const cursorKey = decodeCursor(cursor);
      const position = filtered.findIndex((event) => eventKey(event) === cursorKey);
      if (position < 0) throw httpError(400, "Cursor is invalid or no longer available");
      start = position + 1;
    }
    const items = filtered.slice(start, start + limit);
    const hasMore = start + items.length < filtered.length;
    return {
      items,
      nextCursor: hasMore && items.length ? encodeCursor(eventKey(items.at(-1))) : null,
      total: filtered.length,
      counts: Object.fromEntries(
        tokens.map(({ symbol }) => [symbol, filtered.filter((event) => event.token === symbol).length]),
      ),
      refreshedAt: this.refreshedAt,
    };
  }

  findByTransactionHash(transactionHash) {
    this.prune();
    return this.events.filter(
      (event) => event.transactionHash.toLowerCase() === transactionHash.toLowerCase(),
    );
  }

}

export function createApiApp({ config, storage, index, logger = console.error }) {
  const app = express();
  app.disable("x-powered-by");

  app.use((request, response, next) => {
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    response.setHeader("Vary", "Origin");
    const origin = request.get("Origin");
    if (origin && config.allowedOrigins?.includes(origin)) {
      response.setHeader("Access-Control-Allow-Origin", origin);
    }
    next();
  });

  // Startup probe target. Outside /api, so the load balancer never routes it.
  app.get("/readyz", (_request, response) => {
    response.status(index.refreshedAt === null ? 503 : 200).json({ ready: index.refreshedAt !== null });
  });

  app.get("/api/transfers", async (request, response, next) => {
    try {
      const token = parseToken(request.query.token);
      const minimumAmount = parseMinimum(request.query.minimumAmount);
      const address = parseAddress(request.query.address);
      const limit = parseLimit(request.query.limit, config.maxPageSize);
      const cursor = parseCursor(request.query.cursor);
      await requireFreshIndex(index, config);
      response.json(index.query({ token, minimumAmount, address, limit, cursor }));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/transfers/:txHash", async (request, response, next) => {
    try {
      const transactionHash = parseTransactionHash(request.params.txHash);
      await requireFreshIndex(index, config);
      response.json(getTransfersByTransactionHash(index, transactionHash));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/health", async (_request, response, next) => {
    try {
      let refreshError = null;
      try {
        await index.ensureFresh(config.refreshMs, config.refreshDeadlineMs);
      } catch (error) {
        refreshError = error instanceof Error ? error.message : String(error);
      }
      index.prune();

      let checkpointState = null;
      let checkpointError = null;
      try {
        checkpointState = await storage.readCheckpoint();
      } catch (error) {
        checkpointError = error instanceof Error ? error.message : String(error);
      }
      const checkpoint = checkpointState?.value ?? null;
      const checkpointAgeSeconds = checkpoint
        ? Math.max(0, Math.floor((Date.now() - Date.parse(checkpoint.updatedAt)) / 1000))
        : null;

      const maxStaleMs = config.maxStaleMs ?? config.refreshMs;
      const indexTooStale = index.refreshedAt === null || index.isStale(maxStaleMs);
      const lastRefreshError = index.lastError ?? refreshError;
      const indexError = indexTooStale
        ? lastRefreshError ?? "Event index is stale"
        : null;
      const degraded = Boolean(indexError || lastRefreshError || checkpointError);
      if (degraded) {
        logSafely(logger, {
          level: "warning",
          component: "api",
          event: "health_degraded",
          message: "API health degraded",
          indexError,
          lastRefreshError,
          checkpointError,
        });
      }
      // Raw messages can name buckets and service accounts; they stay in the log.
      response.status(indexError ? 503 : 200).json({
        status: degraded ? "degraded" : "ok",
        chainId: config.chainId,
        lastProcessedBlock: checkpoint?.lastProcessedBlock ?? null,
        chainHeadBlock: checkpoint?.chainHeadBlock ?? null,
        checkpointUpdatedAt: checkpoint?.updatedAt ?? null,
        checkpointAgeSeconds,
        retentionDays: config.retentionDays,
        indexThreshold: config.minimumAmount ?? null,
        confirmationBuffer: config.confirmationBuffer ?? null,
        pollIntervalSeconds: config.pollIntervalMs ? config.pollIntervalMs / 1000 : null,
        indexedEvents: index.events.length,
        indexRefreshedAt: index.refreshedAt,
        indexError: indexError ? "Event index unavailable" : null,
        lastRefreshError: lastRefreshError ? "Event index refresh failed" : null,
        checkpointError: checkpointError ? "Checkpoint read failed" : null,
      });
    } catch (error) {
      next(error);
    }
  });

  for (const path of ["/api/transfers", "/api/transfers/:txHash", "/api/health"]) {
    app.all(path, (_request, response) => {
      response.setHeader("Allow", "GET, HEAD");
      response.status(405).json({ error: "Method not allowed" });
    });
  }

  app.use((_request, response) => {
    response.status(404).json({ error: "Not found" });
  });

  app.use((error, _request, response, _next) => {
    const status = error instanceof ApiError ? error.status : Number(error?.status) || 500;
    const message = error instanceof ApiError
      ? error.message
      : status >= 500 ? "Internal server error" : "Invalid request";
    response.status(status).json({ error: message });
  });

  return app;
}

export function getTransfersByTransactionHash(index, value) {
  const transactionHash = parseTransactionHash(value);
  const items = index.findByTransactionHash(transactionHash);
  if (!items.length) throw httpError(404, "Transaction was not found in the indexed transfers");
  return {
    transactionHash,
    items,
    total: items.length,
    refreshedAt: index.refreshedAt,
  };
}

function validateEvent(event, chainId) {
  if (
    typeof event !== "object" || event === null ||
    event.chain !== "ethereum" || event.chainId !== chainId ||
    !TOKEN_DECIMALS.has(event.token) ||
    !isAddress(event.tokenContract) || !isAddress(event.from) || !isAddress(event.to) ||
    !/^0x[0-9a-fA-F]{64}$/.test(event.transactionHash) ||
    !Number.isSafeInteger(event.blockNumber) || !Number.isSafeInteger(event.logIndex) ||
    typeof event.blockTimestamp !== "string" || Number.isNaN(Date.parse(event.blockTimestamp)) ||
    !/^[0-9]+$/.test(event.rawAmount) || !/^[0-9]+(?:\.[0-9]+)?$/.test(event.amount) ||
    !/^[0-9]+(?:\.[0-9]+)?$/.test(event.threshold) || event.transactionStatus !== "success" ||
    !new Set(["mint", "burn", "normal"]).has(event.transferType) ||
    typeof event.detectedAt !== "string" || Number.isNaN(Date.parse(event.detectedAt))
  ) throw new Error("Stored event failed schema validation");
}

function deduplicate(events) {
  const unique = new Map();
  for (const event of events) unique.set(eventKey(event), event);
  return [...unique.values()];
}

function compareNewestFirst(a, b) {
  return b.blockNumber - a.blockNumber || b.logIndex - a.logIndex;
}

function encodeCursor(value) {
  return Buffer.from(JSON.stringify({ key: value })).toString("base64url");
}

function decodeCursor(value) {
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (typeof parsed.key !== "string") throw new Error();
    return parsed.key;
  } catch {
    throw httpError(400, "Malformed cursor");
  }
}

function parseToken(value) {
  if (value === undefined || value === "") return "";
  const token = typeof value === "string" && tokens.find(({ symbol }) => symbol.toLowerCase() === value.toLowerCase());
  if (!token) throw httpError(400, "Invalid token filter");
  return token.symbol;
}

function parseMinimum(value) {
  if (value === undefined || value === "") return "";
  if (typeof value !== "string" || value.length > 30 || !/^[0-9]+(?:\.[0-9]{1,6})?$/.test(value)) throw httpError(400, "Invalid minimumAmount filter");
  return value;
}

function parseAddress(value) {
  if (value === undefined || value === "") return "";
  if (typeof value !== "string" || !isAddress(value)) throw httpError(400, "Invalid address filter");
  return value.toLowerCase();
}

function parseLimit(value, max) {
  if (value === undefined || value === "") return max;
  if (typeof value !== "string" || !/^[0-9]+$/.test(value)) throw httpError(400, "Invalid limit");
  const parsed = Number(value);
  if (parsed < 1 || parsed > max) throw httpError(400, `limit must be between 1 and ${max}`);
  return parsed;
}

function parseCursor(value) {
  if (value === undefined || value === "") return "";
  if (typeof value !== "string" || value.length > 512) throw httpError(400, "Invalid cursor");
  decodeCursor(value);
  return value;
}

function parseTransactionHash(value) {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw httpError(400, "Invalid transaction hash");
  }
  return value.toLowerCase();
}

function isAddress(value) {
  return typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value);
}

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function httpError(status, message) {
  return new ApiError(status, message);
}

function logSafely(logger, payload) {
  try {
    logger(JSON.stringify(payload));
  } catch {
    // Observability must not change endpoint availability.
  }
}

async function requireFreshIndex(index, config) {
  try {
    await index.ensureFresh(config.refreshMs, config.refreshDeadlineMs);
  } catch {
    // A missed deadline is not an outage. The in-memory index is still loaded
    // and typically only seconds stale, so serve it and fail only when it is
    // genuinely unusable: never loaded, or older than maxStaleMs.
  }
  if (index.refreshedAt === null || index.isStale(config.maxStaleMs ?? config.refreshMs)) {
    throw httpError(503, "Event index could not be refreshed");
  }
}
