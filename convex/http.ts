import { httpRouter } from "convex/server";
import { env, httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { balanceApi, chatGPTClient, verifyUser } from "../shared/mcp";
import { mcpTrialUrl } from "../shared/workos";

const http = httpRouter();
if (env.CONVEX_CLOUD_URL === mcpTrialUrl) {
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
