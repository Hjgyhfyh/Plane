import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { readStringSession } from "@mtcute/core/utils.js";
import { TelegramFailure } from "./telegram-queue.js";

/**
 * @typedef {import("./types/contracts.js").BackupStore} BackupStore
 * @typedef {import("./types/contracts.js").QueueContext} QueueContext
 * @typedef {import("./types/contracts.js").SdkAction} SdkAction
 */

/** @param {string | { authKey: Buffer | Uint8Array }} session */
export function sessionKey(session) {
  const data = typeof session === "string" ? readStringSession(session) : session;
  return createHash("sha256").update(data.authKey).digest("hex");
}

/**
 * @param {{
 *   backups: BackupStore, makeClient: () => any, session: string | object, key: string,
 *   context: Pick<QueueContext, "signal" | "now" | "guard" | "read" | "call">,
 * }} options
 * @param {(client: any, context: QueueContext & { assertCurrent: () => void }) => Promise<any>} work
 * @returns {Promise<any>}
 */
export async function withOwnedSession({ backups, makeClient, session, key, context }, work) {
  const owner = randomUUID();
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, context.signal]);
  const now = context.now;
  const failure = new TelegramFailure(409, "SESSION_BUSY", "Сессия занята другим экземпляром Plane.");
  context.guard(key);
  signal.throwIfAborted();
  const deadline = Date.now() + 3_000;
  while (!backups.acquireConnection(key, owner, now())) {
    if (Date.now() >= deadline) throw failure;
    await delay(150, undefined, { signal });
    context.guard(key);
    signal.throwIfAborted();
  }

  function extend() {
    if (!backups.renewConnection(key, owner, now())) throw failure;
  }
  const timer = setInterval(() => {
    try {
      extend();
    } catch (error) {
      controller.abort(error);
    }
  }, 30_000);
  timer.unref();
  const lease = {
    key,
    renew() {
      signal.throwIfAborted();
      extend();
    },
  };
  /** @type {any} */
  let client;
  /** @type {Promise<boolean> | undefined} */
  let closed;
  const close = () => closed ??= Promise.resolve().then(() => client?.destroy()).then(() => true, () => false);
  const abort = () => { void close(); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    lease.renew();
    client = makeClient();
    await client.importSession(session);
    lease.renew();
    /**
     * @param {(action: SdkAction, lease: { key: string, renew(): void }) => Promise<any>} send
     * @param {SdkAction} action
     */
    const withLease = (send, action) => send((options) => action({
      ...options,
      abortSignal: AbortSignal.any([signal, options.abortSignal]),
    }), lease);
    return await work(client, {
      ...context,
      signal,
      read: (action) => withLease(context.read, action),
      call: (action) => withLease(context.call, action),
      assertCurrent: lease.renew,
    });
  } finally {
    signal.removeEventListener("abort", abort);
    const disconnected = await close();
    clearInterval(timer);
    if (disconnected) backups.releaseConnection(key, owner);
  }
}
