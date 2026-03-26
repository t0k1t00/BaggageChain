// backend/src/lib/nonce-store.ts
// Nonce persistence abstraction.
// In development: in-memory Map with persistence to a local JSON file.
// In production: swap RedisNonceStore in for full distributed support.
// The interface is identical — no call-site changes needed.

import fs from 'fs';
import path from 'path';
import { logger } from './logger';

// ── Interface ─────────────────────────────────────────────────────────────────

export interface NonceStore {
  get(bagId: string): Promise<bigint>;
  set(bagId: string, nonce: bigint): Promise<void>;
  increment(bagId: string): Promise<bigint>;
  delete(bagId: string): Promise<void>;
}

// ── In-memory store with file persistence ────────────────────────────────────

const PERSIST_FILE = path.resolve(process.cwd(), '.nonce-cache.json');

class InMemoryNonceStore implements NonceStore {
  private store = new Map<string, bigint>();

  constructor() {
    this.loadFromDisk();
  }

  async get(bagId: string): Promise<bigint> {
    return this.store.get(bagId) ?? 0n;
  }

  async set(bagId: string, nonce: bigint): Promise<void> {
    this.store.set(bagId, nonce);
    this.persistToDisk();
  }

  async increment(bagId: string): Promise<bigint> {
    const current = this.store.get(bagId) ?? 0n;
    const next = current + 1n;
    this.store.set(bagId, next);
    this.persistToDisk();
    return next;
  }

  async delete(bagId: string): Promise<void> {
    this.store.delete(bagId);
    this.persistToDisk();
  }

  private persistToDisk(): void {
    try {
      const obj: Record<string, string> = {};
      for (const [k, v] of this.store.entries()) {
        obj[k] = v.toString();
      }
      fs.writeFileSync(PERSIST_FILE, JSON.stringify(obj, null, 2));
    } catch {
      // Non-fatal — cache is in-memory, disk is just a warm-start optimisation
    }
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(PERSIST_FILE)) return;
      const raw = fs.readFileSync(PERSIST_FILE, 'utf8');
      const obj = JSON.parse(raw) as Record<string, string>;
      for (const [k, v] of Object.entries(obj)) {
        this.store.set(k, BigInt(v));
      }
      logger.debug(`NonceStore: loaded ${this.store.size} entries from disk`);
    } catch {
      logger.warn('NonceStore: could not load from disk — starting fresh');
    }
  }
}

// ── Redis store stub (production) ─────────────────────────────────────────────
// Uncomment and install ioredis: npm install ioredis @types/ioredis

/*
import Redis from 'ioredis';

class RedisNonceStore implements NonceStore {
  private redis: Redis;
  private readonly TTL = 60 * 60 * 24 * 7; // 7 days

  constructor() {
    this.redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379');
    this.redis.on('error', err => logger.error('Redis error', { err: err.message }));
  }

  async get(bagId: string): Promise<bigint> {
    const val = await this.redis.get(`nonce:${bagId}`);
    return val ? BigInt(val) : 0n;
  }

  async set(bagId: string, nonce: bigint): Promise<void> {
    await this.redis.set(`nonce:${bagId}`, nonce.toString(), 'EX', this.TTL);
  }

  async increment(bagId: string): Promise<bigint> {
    const val = await this.redis.incr(`nonce:${bagId}`);
    await this.redis.expire(`nonce:${bagId}`, this.TTL);
    return BigInt(val);
  }

  async delete(bagId: string): Promise<void> {
    await this.redis.del(`nonce:${bagId}`);
  }
}
*/

// ── Singleton ─────────────────────────────────────────────────────────────────

let _store: NonceStore | null = null;

export function getNonceStore(): NonceStore {
  if (!_store) _store = new InMemoryNonceStore();
  return _store;
}

// Replace with: if (!_store) _store = new RedisNonceStore();
// when deploying to production with Redis available.
