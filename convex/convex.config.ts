import { defineApp } from "convex/server";
import { v } from "convex/values";
import mcp from "@convex-dev/mcp/convex.config.js";

const app = defineApp({
  env: {
    FX_RATES_API_KEY: v.optional(v.string()),
    MCP_CONSENT_URL: v.optional(v.string()),
  },
});
app.use(mcp);
export default app;
