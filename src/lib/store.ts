import { randomUUID } from "crypto";
import Redis from "ioredis";

export type StorageMode = "redis" | "memory";

interface RedisCredentials {
  url: string;
  token: string;
}

function getRedisRestCredentials(): RedisCredentials | null {
  const url =
    process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token =
    process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) {
    return { url: url.replace(/\/$/, ""), token };
  }
  return null;
}

function getRedisTcpUrl(): string | null {
  return process.env.REDIS_URL || process.env.KV_URL || null;
}

export function getStorageMode(): StorageMode {
  return getRedisRestCredentials() || getRedisTcpUrl() ? "redis" : "memory";
}

export function isVercelWithoutRedis(): boolean {
  return Boolean(process.env.VERCEL && getStorageMode() === "memory");
}

interface MemoryEntry {
  value: string;
  expiresAt: number | null;
}

interface GlobalMemoryStore {
  data: Map<string, MemoryEntry>;
  locks: Map<string, Promise<void>>;
}

const globalForStore = globalThis as unknown as {
  __schachMemoryStore?: GlobalMemoryStore;
  __schachTcpRedis?: Redis;
  __schachTcpRedisUrl?: string;
};

function getTcpClient(): Redis | null {
  const tcpUrl = getRedisTcpUrl();
  if (!tcpUrl) return null;

  if (
    !globalForStore.__schachTcpRedis ||
    globalForStore.__schachTcpRedisUrl !== tcpUrl
  ) {
    globalForStore.__schachTcpRedis = new Redis(tcpUrl, {
      maxRetriesPerRequest: 2,
      connectTimeout: 5000,
      lazyConnect: true,
    });
    globalForStore.__schachTcpRedisUrl = tcpUrl;
  }
  return globalForStore.__schachTcpRedis;
}

function getMemoryStore(): GlobalMemoryStore {
  if (!globalForStore.__schachMemoryStore) {
    globalForStore.__schachMemoryStore = {
      data: new Map<string, MemoryEntry>(),
      locks: new Map<string, Promise<void>>(),
    };
  }
  return globalForStore.__schachMemoryStore;
}

async function redisRestCommand<T = unknown>(
  creds: RedisCredentials,
  args: (string | number)[]
): Promise<T> {
  const res = await fetch(creds.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${creds.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
    cache: "no-store",
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Redis REST error (${res.status}): ${text}`);
  }

  const json = (await res.json()) as { result: T; error?: string };
  if (json.error) {
    throw new Error(`Redis error: ${json.error}`);
  }
  return json.result;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function storeGet<T>(key: string): Promise<T | null> {
  const restCreds = getRedisRestCredentials();
  if (restCreds) {
    const raw = await redisRestCommand<string | null>(restCreds, ["GET", key]);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  const tcp = getTcpClient();
  if (tcp) {
    const raw = await tcp.get(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  const mem = getMemoryStore();
  const entry = mem.data.get(key);
  if (!entry) return null;
  if (entry.expiresAt !== null && Date.now() > entry.expiresAt) {
    mem.data.delete(key);
    return null;
  }
  try {
    return JSON.parse(entry.value) as T;
  } catch {
    return null;
  }
}

export async function storeSet<T>(
  key: string,
  value: T,
  ttlSeconds?: number
): Promise<void> {
  const serialized = JSON.stringify(value);
  const restCreds = getRedisRestCredentials();
  if (restCreds) {
    if (ttlSeconds && ttlSeconds > 0) {
      await redisRestCommand(restCreds, [
        "SET",
        key,
        serialized,
        "EX",
        ttlSeconds,
      ]);
    } else {
      await redisRestCommand(restCreds, ["SET", key, serialized]);
    }
    return;
  }

  const tcp = getTcpClient();
  if (tcp) {
    if (ttlSeconds && ttlSeconds > 0) {
      await tcp.set(key, serialized, "EX", ttlSeconds);
    } else {
      await tcp.set(key, serialized);
    }
    return;
  }

  const mem = getMemoryStore();
  mem.data.set(key, {
    value: serialized,
    expiresAt:
      ttlSeconds && ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : null,
  });
}

export async function storeDelete(key: string): Promise<void> {
  const restCreds = getRedisRestCredentials();
  if (restCreds) {
    await redisRestCommand(restCreds, ["DEL", key]);
    return;
  }

  const tcp = getTcpClient();
  if (tcp) {
    await tcp.del(key);
    return;
  }

  const mem = getMemoryStore();
  mem.data.delete(key);
}

/**
 * Executes a critical section under a named lock so matchmaking and game
 * state transitions are atomic across single-process memory, Upstash REST, or TCP Redis.
 */
export async function withLock<T>(
  lockName: string,
  fn: () => Promise<T>
): Promise<T> {
  const restCreds = getRedisRestCredentials();
  const tcp = restCreds ? null : getTcpClient();

  if (restCreds || tcp) {
    const lockKey = `schach:lock:${lockName}`;
    const token = randomUUID();
    let acquired = false;

    for (let attempt = 0; attempt < 30; attempt++) {
      const res = restCreds
        ? await redisRestCommand<string | null>(restCreds, [
            "SET",
            lockKey,
            token,
            "NX",
            "PX",
            5000,
          ])
        : await tcp!.set(lockKey, token, "PX", 5000, "NX");

      if (res === "OK") {
        acquired = true;
        break;
      }
      await sleep(35 + Math.floor(Math.random() * 35));
    }

    if (!acquired) {
      throw new Error("Server beschäftigt, bitte erneut versuchen.");
    }

    try {
      return await fn();
    } finally {
      if (restCreds) {
        const current = await redisRestCommand<string | null>(restCreds, [
          "GET",
          lockKey,
        ]).catch(() => null);
        if (current === token) {
          await redisRestCommand(restCreds, ["DEL", lockKey]).catch(
            () => undefined
          );
        }
      } else if (tcp) {
        const current = await tcp.get(lockKey).catch(() => null);
        if (current === token) {
          await tcp.del(lockKey).catch(() => undefined);
        }
      }
    }
  }

  const mem = getMemoryStore();
  const prev = mem.locks.get(lockName) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  mem.locks.set(lockName, prev.then(() => next));

  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}
