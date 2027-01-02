import { httpRouter } from "convex/server";
import { env, httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import {
  balanceApi,
  createApi,
  chatGPTClient,
  verifyUser,
} from "../shared/mcp";
import { mcpTrialUrl } from "../shared/workos";

const http = httpRouter();
if (env.CONVEX_CLOUD_URL === mcpTrialUrl) {
  http.route({
    path: new URL(createApi).pathname,
    method: "POST",
    handler: httpAction(async (ctx, request) => {
      const actor = await verifyUser(request, createApi).catch(() => null);
      if (!actor?.allowed || actor.clientId !== chatGPTClient)
        return new Response(null, { status: 403 });
      const input = await request.text();
      if (input.length > 4096) return new Response(null, { status: 413 });
      const args = {
        subject: actor.subject,
        sessionId: actor.sessionId,
        clientId: actor.clientId,
        input,
      };
      try {
        const operation = request.headers.get("X-Expense-Operation");
        if (operation !== "preview" && operation !== "add")
          return new Response(null, { status: 400 });
        const result =
          operation === "preview"
            ? await ctx.runQuery(internal.mcp.preview, {
                ...args,
                issued: Date.now(),
              })
            : await ctx.runMutation(internal.mcp.add, args);
        return Response.json(result, {
          status: result === null ? 403 : 200,
          headers: { "Cache-Control": "private, no-store" },
        });
      } catch {
        return new Response(null, { status: 400 });
      }
    }),
  });
  http.route({
    path: new URL(balanceApi).pathname,
    method: "POST",
    handler: httpAction(async (ctx, request) => {
      const actor = await verifyUser(request, balanceApi).catch(() => null);
      if (!actor?.allowed || actor.clientId !== chatGPTClient)
        return new Response(null, { status: 403 });
      const input = await request.text();
      if (input.length > 16384) return new Response(null, { status: 413 });
      try {
        const result = await ctx.runQuery(internal.mcp.search, {
          subject: actor.subject,
          clientId: actor.clientId,
          input,
        });
        return Response.json(result, {
          status: result === null ? 403 : 200,
          headers: { "Cache-Control": "private, no-store" },
        });
      } catch {
        return new Response(null, { status: 400 });
      }
    }),
  });
  http.route({
    path: new URL(balanceApi).pathname,
    method: "GET",
    handler: httpAction(async (ctx, request) => {
      const actor = await verifyUser(request, balanceApi).catch(() => null);
      if (!actor?.allowed) return new Response(null, { status: 403 });
      const result = await ctx.runQuery(internal.mcp.balances, {
        subject: actor.subject,
      });
      return Response.json(result, {
        status: result ? 200 : 403,
        headers: { "Cache-Control": "private, no-store" },
      });
    }),
  });
}
export default http;
