// Durable lease locks backed by the cloud_locks table.
// Used to coordinate OAuth token refresh across stateless instances without
// relying on process-local primitives or advisory-lock extensions.

import crypto from "node:crypto";
import { acquireLock, releaseLock } from "../db/repositories.js";

export async function tryAcquireLease(name, ttlSeconds = 30) {
  const owner = crypto.randomUUID();
  const acquired = await acquireLock(name, owner, ttlSeconds);
  if (!acquired) return null;
  return {
    name,
    owner,
    async release() {
      try {
        await releaseLock(name, owner);
      } catch {
        // Lease expires on its own; never fail the caller on release errors.
      }
    },
  };
}

// Run `fn` while holding a lease. Returns { acquired: false } when another
// instance holds the lease; callers decide whether to wait/re-read or proceed.
export async function withLease(name, ttlSeconds, fn) {
  const lease = await tryAcquireLease(name, ttlSeconds);
  if (!lease) return { acquired: false };
  try {
    const value = await fn(lease);
    return { acquired: true, value };
  } finally {
    await lease.release();
  }
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
