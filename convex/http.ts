import { httpRouter } from "convex/server";
import { env, httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { balanceApi, verifyUser } from "../shared/mcp";
import { mcpTrialUrl } from "../shared/workos";

const http = httpRouter();
if (env.CONVEX_CLOUD_URL === mcpTrialUrl) {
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
