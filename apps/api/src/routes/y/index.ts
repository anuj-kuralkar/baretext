import { Elysia } from "elysia";
import { authPlugin } from "../../plugins/auth";
import * as YModel from "./model";
import { getYLive, saveAwareness, saveUpdate } from "./service";

export const y = new Elysia({ prefix: "/y" })
  .use(authPlugin)
  .get(
    "/live",
    {
      query: YModel.LiveGet.Query,
      auth: true,
    },
    async ({ query: { noteId }, user }) => {
      return getYLive({ noteId, userId: user.id });
    },
  )
  .put(
    "/update",
    {
      query: YModel.UpdatePut.Query,
      auth: true,
    },
    async ({ request, query: { noteId }, user }) => {
      const buffer = Buffer.from(await request.arrayBuffer());
      await saveUpdate({ noteId, buffer, userId: user.id });
    },
  )
  .put(
    "/awareness",
    {
      query: YModel.AwarenessPut.Query,
      auth: true,
    },
    async ({ request, user, query: { noteId } }) => {
      const buffer = Buffer.from(await request.arrayBuffer());
      await saveAwareness({ noteId, buffer, userId: user.id });
    },
  );
