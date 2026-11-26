import { db } from "@baretext/db";
import { ydocUpdate } from "@baretext/db/schema";
import { eq } from "@baretext/test";
import type {
  MaterializedLiveQuerySubscription,
  RealtimeClient,
} from "@neon/realtime/client";
import * as Y from "@y/y";
import { afterEach, describe, expect, it } from "vitest";

import { NeonRealtimeProvider } from "@/lib/neon-realtime-provider";

import {
  API_URL,
  apiRequest,
  cleanupTestData,
  createNote,
  createUser,
  type TestUser,
} from "./support";

afterEach(cleanupTestData);

/**
 * The live transport is not available in the test environment, so this stub
 * models the only behavior the editor relies on: a subscription that stays
 * silent. Everything below the transport — sealing, persistence, diffing, and
 * rehydration — runs against the real API and database.
 */
function stubRealtimeClient(): RealtimeClient {
  const subscription = {
    onChange: () => () => {},
    renew: async () => {},
    unsubscribe: () => {},
  } as unknown as MaterializedLiveQuerySubscription<never>;

  return { subscribe: () => subscription } as unknown as RealtimeClient;
}

function createFetch(user: TestUser): typeof fetch {
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    return apiRequest(`${url.pathname}${url.search}`, user, init);
  }) as typeof fetch;
}

async function waitForSync(provider: NeonRealtimeProvider): Promise<void> {
  if (provider.synced) return;

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(
      () =>
        reject(new Error(`provider did not sync (status: ${provider.status})`)),
      15_000,
    );
    provider.on("synced", () => {
      clearTimeout(timeout);
      resolve();
    });
  });
}

describe("editor document rehydration", () => {
  it("restores a closed document without duplicating stored updates", async () => {
    const user = await createUser("Editor user");
    const noteId = await createNote(user);
    const fetchClient = createFetch(user);

    const firstDoc = new Y.Doc();
    const firstProvider = new NeonRealtimeProvider({
      doc: firstDoc,
      noteId,
      realtimeClient: stubRealtimeClient(),
      fetchClient,
      apiUrl: API_URL,
    });

    try {
      await firstProvider.connect();
      await waitForSync(firstProvider);

      firstDoc.get("content").insert(0, "persisted by the editor");
      await firstProvider.flushDocUpdates();
    } finally {
      firstProvider.destroy();
      firstDoc.destroy();
    }

    const storedRows = await db
      .select({ id: ydocUpdate.id })
      .from(ydocUpdate)
      .where(eq(ydocUpdate.noteId, noteId));
    expect(storedRows).toHaveLength(1);

    const reopenedDoc = new Y.Doc();
    const reopenedProvider = new NeonRealtimeProvider({
      doc: reopenedDoc,
      noteId,
      realtimeClient: stubRealtimeClient(),
      fetchClient,
      apiUrl: API_URL,
    });

    try {
      await reopenedProvider.connect();
      await waitForSync(reopenedProvider);

      expect(String(reopenedDoc.get("content"))).toBe(
        "persisted by the editor",
      );
    } finally {
      reopenedProvider.destroy();
      reopenedDoc.destroy();
    }

    const rowsAfterReopen = await db
      .select({ id: ydocUpdate.id })
      .from(ydocUpdate)
      .where(eq(ydocUpdate.noteId, noteId));
    expect(rowsAfterReopen).toHaveLength(1);
  });
});
