import { randomUUID } from "crypto";

export type StorageMode = "redis" | "memory";

interface RedisCredentials {
  url: string;
  token: string;
}

function getRedisCredentials(): RedisCredentials | null {
  const url =
    process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token =
    process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) {
    return { url: url.replace(/\/$/, ""), token };
  }
  return null;
}

export function getStorageMode(): StorageMode {
  return getRedisCredentials() ? "redis" : "memory";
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
};

function getMemoryStore(): GlobalMemoryStore {
  if (!globalForStore.__schachMemoryStore) {
    globalForStore.__schachMemoryStore = {
      data: new Map<string, MemoryEntry>(),
      locks: new Map<string, Promise<void>>(),
    };
  }
  return globalForStore.__schachMemoryStore;
}

async function redisCommand<T = unknown>(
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
  const creds = getRedisCredentials();
  if (creds) {
    const raw = await redisCommand<string | null>(creds, ["GET", key]);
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
  const creds = getRedisCredentials();
  if (creds) {
    if (ttlSeconds && ttlSeconds > 0) {
      await redisCommand(creds, ["SET", key, serialized, "EX", ttlSeconds]);
    } else {
      await redisCommand(creds, ["SET", key, serialized]);
    }
    return;
  }

  const mem = getMemoryStore();
  mem.data.set(key, {
    value: serialized,
    expiresAt: ttlSeconds && ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : null,
  });
}

export async function storeDelete(key: string): Promise<void> {
  const creds = getRedisCredentials();
  if (creds) {
    await redisCommand(creds, ["DEL", key]);
    return;
  }

  const mem = getMemoryStore();
  mem.data.delete(key);
}

/**
 * Executes a critical section under a named lock so matchmaking and game
 * state transitions are atomic in both single-process memory and Redis.
 */
export async function withLock<T>(
  lockName: string,
  fn: () => Promise<T>
): Promise<T> {
  const creds = getRedisCredentials();
  if (creds) {
    const lockKey = `schach:lock:${lockName}`;
    const token = randomUUID();
    let acquired = false;

    for (let attempt = 0; attempt < 25; attempt++) {
      const res = await redisCommand<string | null>(creds, [
        "SET",
        lockKey,
        token,
        "NX",
        "PX",
        5000,
      ]);
      if (res === "OK") {
        acquired = true;
        break;
      }
      await sleep(40 + Math.floor(Math.random() * 40));
    }

    if (!acquired) {
      throw new Error("Server beschäftigt, bitte erneut versuchen.");
    }

    try {
      return await fn();
    } finally {
      const current = await redisCommand<string | null>(creds, ["GET", lockKey]);
      if (current === token) {
        await redisCommand(creds, ["DEL", lockKey]).catch(() => undefined);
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
