import { db } from "@baretext/db";
import { ydocAwareness, ydocUpdate } from "@baretext/db/schema";
import { and, eq } from "@baretext/test";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
} from "@y/protocols/awareness";
import * as Y from "@y/y";
import { afterEach, describe, expect, it } from "vitest";

import { toUint8Array } from "@/lib/neon-realtime-provider";

import {
  apiRequest,
  cleanupTestData,
  createNote,
  createUser,
  readLive,
} from "./support";

afterEach(cleanupTestData);

function binaryBody(bytes: Uint8Array): BodyInit {
  return bytes as unknown as BodyInit;
}

describe("Y document API", () => {
  it("persists a document update and returns it to a reconnecting client", async () => {
    const user = await createUser("Document owner");
    const noteId = await createNote(user);

    const source = new Y.Doc();
    source.get("content").insert(0, "hello from the first client");
    const update = Y.encodeStateAsUpdate(source);

    const writeResponse = await apiRequest(`/y/update?noteId=${noteId}`, user, {
      method: "PUT",
      headers: { "content-type": "application/octet-stream" },
      body: binaryBody(update),
    });
    expect(writeResponse.status).toBe(200);

    const live = await readLive(noteId, user);
    expect(live.initialUpdates).toHaveLength(1);

    const stored = live.initialUpdates[0];
    if (!stored) throw new Error("expected the stored update");

    const reopened = new Y.Doc();
    Y.applyUpdate(reopened, toUint8Array(stored.op));
    expect(String(reopened.get("content"))).toBe("hello from the first client");

    const rows = await db
      .select({ id: ydocUpdate.id })
      .from(ydocUpdate)
      .where(eq(ydocUpdate.noteId, noteId));
    expect(rows).toHaveLength(1);

    source.destroy();
    reopened.destroy();
  });

  it("keeps one awareness row per user and stores the latest presence", async () => {
    const user = await createUser("Present user");
    const noteId = await createNote(user);

    const doc = new Y.Doc();
    const awareness = new Awareness(doc);

    awareness.setLocalStateField("user", { name: "First name" });
    const first = encodeAwarenessUpdate(awareness, [awareness.clientID]);
    const firstResponse = await apiRequest(
      `/y/awareness?noteId=${noteId}`,
      user,
      {
        method: "PUT",
        headers: { "content-type": "application/octet-stream" },
        body: binaryBody(first),
      },
    );
    expect(firstResponse.status).toBe(200);

    awareness.setLocalStateField("user", { name: "Updated name" });
    const second = encodeAwarenessUpdate(awareness, [awareness.clientID]);
    const secondResponse = await apiRequest(
      `/y/awareness?noteId=${noteId}`,
      user,
      {
        method: "PUT",
        headers: { "content-type": "application/octet-stream" },
        body: binaryBody(second),
      },
    );
    expect(secondResponse.status).toBe(200);

    const live = await readLive(noteId, user);
    expect(live.initialAwareness).toHaveLength(1);

    const stored = live.initialAwareness[0];
    if (!stored) throw new Error("expected the stored awareness row");

    const remoteDoc = new Y.Doc();
    const remoteAwareness = new Awareness(remoteDoc);
    applyAwarenessUpdate(remoteAwareness, toUint8Array(stored.op), "remote");

    const states = Array.from(remoteAwareness.getStates().values());
    expect(states).toContainEqual({ user: { name: "Updated name" } });

    const rows = await db
      .select({ userId: ydocAwareness.userId })
      .from(ydocAwareness)
      .where(
        and(
          eq(ydocAwareness.noteId, noteId),
          eq(ydocAwareness.userId, user.id),
        ),
      );
    expect(rows).toHaveLength(1);

    remoteAwareness.destroy();
    remoteDoc.destroy();
    awareness.destroy();
    doc.destroy();
  });

  it("returns 404 when a different user requests or writes another user's document", async () => {
    const owner = await createUser("Note owner");
    const intruder = await createUser("Other user");
    const noteId = await createNote(owner);

    const liveResponse = await apiRequest(`/y/live?noteId=${noteId}`, intruder);
    expect(liveResponse.status).toBe(404);

    const updateResponse = await apiRequest(
      `/y/update?noteId=${noteId}`,
      intruder,
      {
        method: "PUT",
        headers: { "content-type": "application/octet-stream" },
        body: new Uint8Array([1, 2, 3]),
      },
    );
    expect(updateResponse.status).toBe(404);

    const awarenessResponse = await apiRequest(
      `/y/awareness?noteId=${noteId}`,
      intruder,
      {
        method: "PUT",
        headers: { "content-type": "application/octet-stream" },
        body: new Uint8Array([4, 5, 6]),
      },
    );
    expect(awarenessResponse.status).toBe(404);

    const rows = await db
      .select({ id: ydocUpdate.id })
      .from(ydocUpdate)
      .where(
        and(eq(ydocUpdate.noteId, noteId), eq(ydocUpdate.userId, intruder.id)),
      );
    expect(rows).toHaveLength(0);
  });

  it("rejects unauthenticated requests with 401", async () => {
    const noteId = crypto.randomUUID();

    const liveResponse = await apiRequest(`/y/live?noteId=${noteId}`);
    expect(liveResponse.status).toBe(401);

    const updateResponse = await apiRequest(
      `/y/update?noteId=${noteId}`,
      undefined,
      {
        method: "PUT",
        headers: { "content-type": "application/octet-stream" },
        body: new Uint8Array([1, 2, 3]),
      },
    );
    expect(updateResponse.status).toBe(401);

    const awarenessResponse = await apiRequest(
      `/y/awareness?noteId=${noteId}`,
      undefined,
      {
        method: "PUT",
        headers: { "content-type": "application/octet-stream" },
        body: new Uint8Array([1, 2, 3]),
      },
    );
    expect(awarenessResponse.status).toBe(401);
  });
});
