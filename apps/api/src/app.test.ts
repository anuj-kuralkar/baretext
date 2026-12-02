import { describe, expect, it } from "vitest";
import { app } from "./app";

describe("api app", () => {
  it.each([
    ["GET", "/notes/live"],
    ["PUT", "/yjs/update?room=room-1"],
  ])("rejects unauthenticated %s %s with 401", async (method, path) => {
    const response = await app.handle(
      new Request(`http://localhost${path}`, { method }),
    );

    expect(response.status).toBe(401);
  });

  it("rejects a malformed note id with 422", async () => {
    const response = await app.handle(
      new Request("http://localhost/notes/not-a-uuid", {
        method: "DELETE",
      }),
    );

    expect(response.status).toBe(422);
  });
});
