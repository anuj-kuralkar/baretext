import { app } from "@baretext/api";
import { db } from "@baretext/db";
import { note } from "@baretext/db/schema";
import { eq, testAuth } from "@baretext/test";

export const API_URL = "http://localhost:8080";

export interface TestUser {
  readonly id: string;
  readonly headers: Headers;
}

export interface LiveResponse {
  readonly updates: unknown;
  readonly awareness: unknown;
  readonly initialUpdates: readonly {
    readonly id: string;
    readonly noteId: string;
    readonly op: unknown;
    readonly userId: string;
  }[];
  readonly initialAwareness: readonly {
    readonly noteId: string;
    readonly op: unknown;
    readonly updatedAt: string;
    readonly userId: string;
  }[];
}

const userIds: string[] = [];
const noteIds: string[] = [];

export async function createUser(name: string): Promise<TestUser> {
  const ctx = await testAuth.$context;
  const user = ctx.test.createUser({
    name,
    email: `${crypto.randomUUID()}@example.com`,
    emailVerified: true,
  });
  const saved = await ctx.test.saveUser(user);
  userIds.push(saved.id);

  const { headers } = await ctx.test.login({ userId: saved.id });
  return { id: saved.id, headers };
}

export async function createNote(
  user: TestUser,
  textContent = "Note",
): Promise<string> {
  const noteId = crypto.randomUUID();
  await db.insert(note).values({ id: noteId, textContent, userId: user.id });
  noteIds.push(noteId);
  return noteId;
}

export function apiRequest(
  path: string,
  user?: TestUser,
  init: RequestInit = {},
): Promise<Response> {
  return app.handle(
    new Request(`${API_URL}${path}`, {
      ...init,
      headers: {
        ...(init.headers as Record<string, string> | undefined),
        ...Object.fromEntries(user?.headers.entries() ?? []),
      },
    }),
  );
}

export async function readLive(
  noteId: string,
  user: TestUser,
): Promise<LiveResponse> {
  const response = await apiRequest(`/y/live?noteId=${noteId}`, user);
  if (response.status !== 200) {
    throw new Error(`GET /y/live failed with ${response.status}`);
  }
  return (await response.json()) as LiveResponse;
}

export async function cleanupTestData(): Promise<void> {
  const notes = noteIds.splice(0);
  const users = userIds.splice(0);

  await Promise.allSettled(
    notes.map((noteId) => db.delete(note).where(eq(note.id, noteId))),
  );

  const ctx = await testAuth.$context;
  await Promise.allSettled(users.map((userId) => ctx.test.deleteUser(userId)));
}
