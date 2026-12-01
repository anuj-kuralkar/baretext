import type {
  MaterializedLiveQuerySubscription,
  RealtimeClient,
  SealedLiveQuery,
} from "@neon/realtime/client";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "@y/protocols/awareness";
import * as Y from "@y/y";

import { env } from "@/lib/env/client";
import { createAppRealtime } from "@/lib/realtime";

export interface YUpdateRow {
  readonly id: string;
  readonly noteId: string;
  /** `bytea` as it arrives from Postgres; decode with {@link toUint8Array}. */
  readonly op: unknown;
  readonly userId: string;
}

export interface YAwarenessRow {
  readonly noteId: string;
  readonly op: unknown;
  readonly updatedAt: Date | string;
  readonly userId: string;
}

export interface NeonRealtimeProviderOptions {
  readonly doc: Y.Doc;
  readonly noteId: string;
  readonly awareness?: Awareness;
  readonly realtimeClient?: RealtimeClient;
  readonly apiUrl?: string;
  readonly renewalIntervalMs?: number;
  readonly fetchClient?: typeof fetch;
  readonly debounceMs?: number;
  /** Source of `online`/`offline` events. Defaults to `window` when present. */
  readonly connectivityTarget?: ConnectivityTarget | null;
  /** First retry delay after a transient connection failure. */
  readonly reconnectBaseDelayMs?: number;
  /** Upper bound for the exponential reconnect backoff. */
  readonly reconnectMaxDelayMs?: number;
}

export type ProviderStatus = "connecting" | "connected" | "disconnected";

export type ProviderEventMap = {
  synced: [boolean];
  status: [{ status: ProviderStatus; error?: Error }];
};

/** Minimal connectivity source, satisfied by `window` in the browser. */
export interface ConnectivityTarget {
  addEventListener(type: "online" | "offline", listener: () => void): void;
  removeEventListener(type: "online" | "offline", listener: () => void): void;
}

interface SealedQueries {
  updates: SealedLiveQuery<YUpdateRow>;
  awareness: SealedLiveQuery<YAwarenessRow>;
  initialUpdates?: readonly YUpdateRow[];
  initialAwareness?: readonly YAwarenessRow[];
}

const REMOTE_ORIGIN = "remote";

/** The update Y encodes for an empty document (two zero bytes). */
function encodeEmptyUpdate(): Uint8Array<ArrayBuffer> {
  const doc = new Y.Doc();
  try {
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

const EMPTY_UPDATE = encodeEmptyUpdate();

/** A failed request to the app's Y API, with retry intent attached. */
class YRequestError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "YRequestError";
  }
}

function isRetryableError(error: unknown): boolean {
  return !(error instanceof YRequestError) || error.retryable;
}

function isEmptyUpdate(update: Uint8Array): boolean {
  return (
    update.byteLength === EMPTY_UPDATE.byteLength &&
    update.every((byte, index) => byte === EMPTY_UPDATE[index])
  );
}

/**
 * Decode the representations a bytea value can take on its way from Neon to
 * the browser: a typed array, a JSON Buffer (`{type: "Buffer", data}`), a
 * number array, or a hex string (`\x...`, as Postgres prints it).
 */
export function toUint8Array(val: unknown): Uint8Array {
  if (val instanceof Uint8Array) {
    return val;
  }
  if (val instanceof ArrayBuffer) {
    return new Uint8Array(val);
  }
  if (ArrayBuffer.isView(val)) {
    return new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
  }
  if (typeof val === "string") {
    const hex = val.startsWith("\\x") ? val.slice(2) : val;
    if (hex.length % 2 === 0 && /^[0-9a-fA-F]*$/.test(hex)) {
      const bytes = new Uint8Array(hex.length / 2);
      for (let i = 0; i < bytes.length; i++) {
        bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
      }
      return bytes;
    }
    try {
      const binary = atob(hex);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return bytes;
    } catch {
      return new Uint8Array(0);
    }
  }
  if (Array.isArray(val)) {
    return new Uint8Array(val);
  }
  if (val && typeof val === "object" && "data" in val) {
    return toUint8Array((val as { data: unknown }).data);
  }
  return new Uint8Array(0);
}

/**
 * Custom Y provider using Neon Realtime for live SQL query subscriptions.
 *
 * The provider is intentionally inert until {@link connect} is called: React
 * (and React Strict Mode) mounts effects twice, so construction must not open
 * sockets or fetch. {@link disconnect} tears the connection down without
 * touching the document, which makes the provider safe to reuse when an
 * editor is hidden and shown again.
 */
export class NeonRealtimeProvider {
  readonly doc: Y.Doc;
  readonly noteId: string;
  readonly awareness: Awareness;

  synced = false;
  status: ProviderStatus = "connecting";

  private readonly realtimeClient: RealtimeClient;
  private readonly apiUrl: string;
  private readonly renewalIntervalMs: number;
  private readonly fetchClient: typeof fetch;
  private readonly connectivityTarget: ConnectivityTarget | null;
  readonly debounceMs: number;

  private pendingDocUpdates: Uint8Array<ArrayBuffer>[] = [];
  private docUpdateTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingAwarenessClients = new Set<number>();
  private awarenessTimer: ReturnType<typeof setTimeout> | null = null;
  private flushInFlight = false;
  private connectivityListening = false;
  private autoReconnect = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private readonly reconnectBaseDelayMs: number;
  private readonly reconnectMaxDelayMs: number;

  private updatesSubscription: MaterializedLiveQuerySubscription<YUpdateRow> | null =
    null;
  private awarenessSubscription: MaterializedLiveQuerySubscription<YAwarenessRow> | null =
    null;

  private readonly appliedUpdates = new Set<string>();
  private renewalTimer: ReturnType<typeof setInterval> | null = null;
  private destroyed = false;
  private readonly ownsAwareness: boolean;
  private listening = false;
  private connectionId = 0;

  private readonly listeners: {
    [K in keyof ProviderEventMap]?: Set<(...args: ProviderEventMap[K]) => void>;
  } = {};

  constructor({
    doc,
    noteId,
    awareness,
    realtimeClient,
    apiUrl = env.NEXT_PUBLIC_API_URL,
    renewalIntervalMs = 30_000,
    fetchClient = ((url, init) =>
      fetch(url, { ...init, credentials: "include" })) as typeof fetch,
    debounceMs = 150,
    connectivityTarget = typeof window === "undefined" ? null : window,
    reconnectBaseDelayMs = 1_000,
    reconnectMaxDelayMs = 30_000,
  }: NeonRealtimeProviderOptions) {
    this.doc = doc;
    this.noteId = noteId;
    this.apiUrl = apiUrl;
    this.renewalIntervalMs = renewalIntervalMs;
    this.fetchClient = fetchClient;
    this.realtimeClient = realtimeClient ?? createAppRealtime();
    this.connectivityTarget = connectivityTarget;
    this.reconnectBaseDelayMs = Math.max(1, reconnectBaseDelayMs);
    this.reconnectMaxDelayMs = Math.max(
      this.reconnectBaseDelayMs,
      reconnectMaxDelayMs,
    );
    // Debounce saves by at least 100ms.
    this.debounceMs = Math.max(100, debounceMs);

    this.awareness = awareness ?? new Awareness(doc);
    this.ownsAwareness = awareness === undefined;
  }

  on<K extends keyof ProviderEventMap>(
    event: K,
    listener: (...args: ProviderEventMap[K]) => void,
  ): () => void {
    if (!this.listeners[event]) {
      this.listeners[event] = new Set() as never;
    }
    this.listeners[event]?.add(listener as never);
    return () => this.off(event, listener);
  }

  once<K extends keyof ProviderEventMap>(
    event: K,
    listener: (...args: ProviderEventMap[K]) => void,
  ): () => void {
    const unsubscribe = this.on(event, ((...args: ProviderEventMap[K]) => {
      unsubscribe();
      listener(...args);
    }) as never);
    return unsubscribe;
  }

  off<K extends keyof ProviderEventMap>(
    event: K,
    listener: (...args: ProviderEventMap[K]) => void,
  ): void {
    this.listeners[event]?.delete(listener as never);
  }

  private emit<K extends keyof ProviderEventMap>(
    event: K,
    ...args: ProviderEventMap[K]
  ): void {
    this.listeners[event]?.forEach((fn) => {
      try {
        fn(...args);
      } catch (err) {
        console.error(
          `Error in NeonRealtimeProvider listener for ${event}:`,
          err,
        );
      }
    });
  }

  /**
   * Connect the document to its note. Safe to call again after
   * {@link disconnect}; a call while another connect is in flight
   * supersedes it.
   */
  async connect(): Promise<void> {
    if (this.destroyed || this.status === "connected") return;

    this.autoReconnect = true;
    this.startConnectivityListening();

    const connection = ++this.connectionId;
    this.status = "connecting";
    this.emit("status", { status: "connecting" });
    this.startListening();

    let sealed: SealedQueries;
    try {
      sealed = await this.fetchSealedQueries();
    } catch (error) {
      if (this.isStale(connection)) return;
      this.fail(error, isRetryableError(error));
      throw error;
    }
    if (this.isStale(connection)) return;

    for (const row of sealed.initialUpdates ?? []) {
      this.applyRemoteUpdate(row);
    }
    for (const row of sealed.initialAwareness ?? []) {
      this.applyRemoteAwareness(row);
    }

    if (this.isStale(connection)) return;

    const localOnly = this.encodeLocalOnly(sealed.initialUpdates ?? []);

    // Everything pending is included in `localOnly` (it is the document with
    // the server's vector removed), so replacing the queue avoids sending
    // the same structs twice.
    this.pendingDocUpdates = [];
    if (!isEmptyUpdate(localOnly)) {
      await this.sendDocUpdate(localOnly).catch((error) => {
        if (this.status === "disconnected") return;
        console.warn("Failed to send local edits to server:", error);
        this.pendingDocUpdates.push(localOnly);
        this.scheduleFlush();
      });
    }
    if (this.isStale(connection)) return;

    this.updatesSubscription = this.realtimeClient.subscribe(sealed.updates, {
      materialize: true,
    });
    this.awarenessSubscription = this.realtimeClient.subscribe(
      sealed.awareness,
      {
        materialize: true,
      },
    );

    this.updatesSubscription.onChange((snapshot) => {
      if (this.destroyed || this.isStale(connection)) return;

      if (snapshot.status === "live" && snapshot.data) {
        for (const row of snapshot.data) {
          this.applyRemoteUpdate(row);
        }
        this.markSynced();
      } else if (snapshot.status === "error") {
        // A fresh sealed query is the fix for an expired or failed stream,
        // so treat stream errors as transient even when the client's own
        // reconnect budget is exhausted.
        this.fail(snapshot.error, true);
      }
    });

    this.awarenessSubscription.onChange((snapshot) => {
      if (this.destroyed || this.isStale(connection)) return;
      if (snapshot.status === "live" && snapshot.data) {
        for (const row of snapshot.data) {
          this.applyRemoteAwareness(row);
        }
      }
    });

    this.renewalTimer = setInterval(() => {
      this.renewSubscriptions(connection).catch((err) => {
        console.warn("Failed to renew Neon Realtime sealed queries:", err);
      });
    }, this.renewalIntervalMs);

    this.markSynced();
    this.flushDocUpdates().catch(() => {});
  }

  /**
   * Stop syncing without destroying the document or awareness. The next
   * {@link connect} resumes from whatever the document holds.
   */
  disconnect(): void {
    this.autoReconnect = false;
    this.cancelReconnect();
    this.stopConnectivityListening();

    if (
      this.status === "disconnected" &&
      !this.listening &&
      !this.updatesSubscription &&
      !this.awarenessSubscription
    ) {
      return;
    }

    // Take the last local edits with us. If the send fails they stay queued
    // for the next connect, whose diff also covers them.
    void this.flushDocUpdates().catch(() => {});
    void this.flushAwarenessUpdates().catch(() => {});
    this.teardownConnection();

    this.synced = false;
    this.status = "disconnected";
    this.emit("status", { status: "disconnected" });
  }

  private teardownConnection(): void {
    this.connectionId++;
    this.stopListening();
    this.clearTimers();
    this.clearRemoteAwareness();

    this.updatesSubscription?.unsubscribe();
    this.updatesSubscription = null;
    this.awarenessSubscription?.unsubscribe();
    this.awarenessSubscription = null;
  }

  /**
   * Drop presence from peers whose stream just ended so their cursors do not
   * linger. The next connect re-applies the rows the server still stores.
   * `REMOTE_ORIGIN` keeps the removal from being sent back as a local change.
   */
  private clearRemoteAwareness(): void {
    const remoteClients = [...this.awareness.getStates().keys()].filter(
      (clientId) => clientId !== this.awareness.clientID,
    );
    if (remoteClients.length === 0) return;
    removeAwarenessStates(this.awareness, remoteClients, REMOTE_ORIGIN);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.disconnect();
    this.destroyed = true;
    if (this.ownsAwareness) {
      this.awareness.destroy();
    }
  }

  private isStale(connection: number): boolean {
    return this.destroyed || this.connectionId !== connection;
  }

  private isDisconnected(): boolean {
    return this.status === "disconnected";
  }

  private startListening(): void {
    if (this.listening) return;
    this.listening = true;
    this.doc.on("update", this.handleDocUpdate);
    this.awareness.on("update", this.handleAwarenessUpdate);
  }

  private stopListening(): void {
    if (!this.listening) return;
    this.listening = false;
    this.doc.off("update", this.handleDocUpdate);
    this.awareness.off("update", this.handleAwarenessUpdate);
  }

  private startConnectivityListening(): void {
    if (this.connectivityListening || !this.connectivityTarget) return;
    this.connectivityListening = true;
    this.connectivityTarget.addEventListener("online", this.handleOnline);
    this.connectivityTarget.addEventListener("offline", this.handleOffline);
  }

  private stopConnectivityListening(): void {
    if (!this.connectivityListening || !this.connectivityTarget) return;
    this.connectivityListening = false;
    this.connectivityTarget.removeEventListener("online", this.handleOnline);
    this.connectivityTarget.removeEventListener("offline", this.handleOffline);
  }

  private handleOnline = (): void => {
    if (this.destroyed || !this.autoReconnect) return;
    this.cancelReconnect();
    if (this.status === "connected" || this.status === "connecting") return;
    void this.connect().catch(() => {});
  };

  private handleOffline = (): void => {
    // Retrying while the browser is offline only burns the backoff budget;
    // the next `online` event starts a fresh attempt immediately.
    this.cancelReconnect();
  };

  private scheduleReconnect(): void {
    if (
      this.destroyed ||
      !this.autoReconnect ||
      this.reconnectTimer !== null ||
      this.status === "connected" ||
      this.status === "connecting"
    ) {
      return;
    }

    const delay = Math.min(
      this.reconnectBaseDelayMs * 2 ** this.reconnectAttempts,
      this.reconnectMaxDelayMs,
    );
    this.reconnectAttempts += 1;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.destroyed || !this.autoReconnect) return;
      void this.connect().catch(() => {});
    }, delay);
  }

  private cancelReconnect(): void {
    if (this.reconnectTimer === null) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private clearTimers(): void {
    if (this.renewalTimer) {
      clearInterval(this.renewalTimer);
      this.renewalTimer = null;
    }
    if (this.docUpdateTimer) {
      clearTimeout(this.docUpdateTimer);
      this.docUpdateTimer = null;
    }
    if (this.awarenessTimer) {
      clearTimeout(this.awarenessTimer);
      this.awarenessTimer = null;
    }
    this.cancelReconnect();
  }

  private fail(error: unknown, retryable = true): void {
    const normalized =
      error instanceof Error ? error : new Error(String(error));
    this.teardownConnection();
    this.synced = false;
    this.status = "disconnected";
    if (!retryable) {
      this.autoReconnect = false;
    }
    this.emit("status", { status: "disconnected", error: normalized });
    if (retryable) {
      this.scheduleReconnect();
    }
  }

  private markSynced(): void {
    if (!this.synced) {
      this.reconnectAttempts = 0;
      this.synced = true;
      this.status = "connected";
      this.emit("synced", true);
      this.emit("status", { status: "connected" });
    }
  }

  private applyRemoteUpdate(row: YUpdateRow): void {
    if (this.appliedUpdates.has(row.id)) return;
    this.appliedUpdates.add(row.id);

    const bytes = toUint8Array(row.op);
    if (bytes.byteLength === 0) return;
    try {
      Y.applyUpdate(this.doc, bytes, REMOTE_ORIGIN);
    } catch (error) {
      // One corrupt row must not stop the rest of the document from
      // syncing. The server keeps the row; the client stays usable.
      console.warn(`Skipping invalid Y update row ${row.id}:`, error);
    }
  }

  private applyRemoteAwareness(row: YAwarenessRow): void {
    const bytes = toUint8Array(row.op);
    if (bytes.byteLength === 0) return;
    try {
      applyAwarenessUpdate(this.awareness, bytes, REMOTE_ORIGIN);
    } catch (error) {
      console.warn(
        `Skipping invalid Y awareness row for ${row.noteId}:`,
        error,
      );
    }
  }

  /**
   * The local edits the server does not have yet. The stored rows are merged
   * into a state vector without constructing a document. A corrupt row falls
   * back to the full local document; re-sending structs the server already
   * has is safe because updates only add state.
   */
  private encodeLocalOnly(
    initialUpdates: readonly YUpdateRow[],
  ): Uint8Array<ArrayBuffer> {
    const updates = initialUpdates
      .map((row) => toUint8Array(row.op))
      .filter((bytes) => bytes.byteLength > 0);

    if (updates.length === 0) {
      return Y.encodeStateAsUpdate(this.doc);
    }

    try {
      const serverStateVector = Y.encodeStateVectorFromUpdate(
        Y.mergeUpdates(updates as Array<Uint8Array<ArrayBuffer>>),
      );
      return Y.encodeStateAsUpdate(this.doc, serverStateVector);
    } catch {
      return Y.encodeStateAsUpdate(this.doc);
    }
  }

  private async fetchSealedQueries(): Promise<SealedQueries> {
    const liveUrl = new URL("/y/live", this.apiUrl);
    liveUrl.searchParams.set("noteId", this.noteId);

    const res = await this.fetchClient(liveUrl.toString(), {
      method: "GET",
      credentials: "include",
    });

    if (!res.ok) {
      throw new YRequestError(
        `Failed to fetch live queries for note ${this.noteId}: ${res.status} ${res.statusText}`,
        res.status !== 401 && res.status !== 403 && res.status !== 404,
      );
    }

    return (await res.json()) as SealedQueries;
  }

  private async renewSubscriptions(connection: number): Promise<void> {
    if (
      this.isStale(connection) ||
      !this.updatesSubscription ||
      !this.awarenessSubscription
    ) {
      return;
    }

    const sealed = await this.fetchSealedQueries();
    if (this.isStale(connection)) return;

    await Promise.all([
      this.updatesSubscription.renew(sealed.updates),
      this.awarenessSubscription.renew(sealed.awareness),
    ]);
  }

  private handleDocUpdate = (
    update: Uint8Array<ArrayBuffer>,
    origin: unknown,
  ) => {
    if (
      this.destroyed ||
      origin === REMOTE_ORIGIN ||
      this.status === "disconnected"
    ) {
      return;
    }

    this.pendingDocUpdates.push(update);
    this.scheduleFlush();
  };

  private scheduleFlush(delay = this.debounceMs): void {
    if (this.destroyed) return;
    if (this.docUpdateTimer !== null) {
      clearTimeout(this.docUpdateTimer);
    }
    this.docUpdateTimer = setTimeout(() => {
      this.docUpdateTimer = null;
      this.flushDocUpdates().catch((err) => {
        if (this.status !== "disconnected") {
          console.warn("Failed to send doc update to server:", err);
        }
      });
    }, delay);
  }

  async flushDocUpdates(): Promise<void> {
    if (this.docUpdateTimer !== null) {
      clearTimeout(this.docUpdateTimer);
      this.docUpdateTimer = null;
    }

    if (
      this.flushInFlight ||
      this.pendingDocUpdates.length === 0 ||
      this.status !== "connected"
    ) {
      return;
    }

    const updates = this.pendingDocUpdates;
    this.pendingDocUpdates = [];
    const first = updates[0];
    if (!first) return;

    const merged = updates.length === 1 ? first : Y.mergeUpdates(updates);
    if (isEmptyUpdate(merged)) return;

    this.flushInFlight = true;
    let failed = false;
    try {
      await this.sendDocUpdate(merged);
    } catch (error) {
      failed = true;
      this.pendingDocUpdates.unshift(merged);
      throw error;
    } finally {
      this.flushInFlight = false;
      if (this.pendingDocUpdates.length > 0 && !this.isDisconnected()) {
        this.scheduleFlush(failed ? 2_000 : this.debounceMs);
      }
    }
  }

  private async sendDocUpdate(update: Uint8Array<ArrayBuffer>): Promise<void> {
    const updateUrl = new URL("/y/update", this.apiUrl);
    updateUrl.searchParams.set("noteId", this.noteId);

    const res = await this.fetchClient(updateUrl.toString(), {
      method: "PUT",
      credentials: "include",
      headers: {
        "Content-Type": "application/octet-stream",
      },
      body: update,
    });

    if (!res.ok) {
      const err = new Error(`Failed to save doc update: ${res.statusText}`);
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        this.fail(err, false);
      }
      throw err;
    }
  }

  private handleAwarenessUpdate = (
    {
      added,
      updated,
      removed,
    }: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) => {
    if (
      this.destroyed ||
      origin === REMOTE_ORIGIN ||
      this.status === "disconnected"
    ) {
      return;
    }

    for (const client of added.concat(updated, removed)) {
      this.pendingAwarenessClients.add(client);
    }

    if (this.awarenessTimer !== null) {
      clearTimeout(this.awarenessTimer);
    }

    this.awarenessTimer = setTimeout(() => {
      this.awarenessTimer = null;
      this.flushAwarenessUpdates().catch((err) => {
        if (this.status !== "disconnected") {
          console.warn("Failed to send awareness update to server:", err);
        }
      });
    }, this.debounceMs);
  };

  async flushAwarenessUpdates(): Promise<void> {
    if (this.awarenessTimer !== null) {
      clearTimeout(this.awarenessTimer);
      this.awarenessTimer = null;
    }

    if (
      this.pendingAwarenessClients.size === 0 ||
      this.status === "disconnected"
    ) {
      return;
    }

    const clients = Array.from(this.pendingAwarenessClients);
    this.pendingAwarenessClients.clear();

    try {
      await this.sendAwarenessUpdate(clients);
    } catch (error) {
      for (const client of clients) {
        this.pendingAwarenessClients.add(client);
      }
      throw error;
    }
  }

  private async sendAwarenessUpdate(clients: number[]): Promise<void> {
    if (clients.length === 0) return;

    const update = encodeAwarenessUpdate(this.awareness, clients);
    const awarenessUrl = new URL("/y/awareness", this.apiUrl);
    awarenessUrl.searchParams.set("noteId", this.noteId);

    const res = await this.fetchClient(awarenessUrl.toString(), {
      method: "PUT",
      credentials: "include",
      headers: {
        "Content-Type": "application/octet-stream",
      },
      body: update as unknown as BodyInit,
    });

    if (!res.ok) {
      const err = new Error(
        `Failed to save awareness update: ${res.statusText}`,
      );
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        this.fail(err, false);
      }
      throw err;
    }
  }
}
