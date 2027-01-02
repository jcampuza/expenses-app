import { defineApp } from "convex/server";
import { v } from "convex/values";

export default defineApp({
  env: {
    FX_RATES_API_KEY: v.optional(v.string()),
    MCP_SEARCH_SUBJECT: v.optional(v.string()),
    MCP_CREATE_SUBJECT: v.optional(v.string()),
    MCP_PREVIEW_SECRET: v.optional(v.string()),
  },
});
