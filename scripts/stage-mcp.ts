// Build a minimal Vercel project without the SPA, auth API or production deploy command.
import { cp, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dependencies } from "../package.json";

const dir = await mkdtemp(join(tmpdir(), "expensemate-mcp-"));
await cp("mcp/handler.ts", join(dir, "api/mcp.ts"));
for (const file of [
  "shared/mcp.ts",
  "shared/workos.ts",
  "shared/dollars.ts",
  "shared/mcpSearch.ts",
  "shared/mcpCreate.ts",
  "shared/expenseSearch.ts",
]) {
  await cp(file, join(dir, file));
}
await mkdir(join(dir, "public"));
await writeFile(join(dir, "public/robots.txt"), "User-agent: *\nDisallow: /\n");
await writeFile(
  join(dir, "package.json"),
  JSON.stringify({
    private: true,
    type: "module",
    dependencies: Object.fromEntries(
      ["@modelcontextprotocol/server", "mcp-handler", "jose", "zod"].map(
        (name) => [name, dependencies[name as keyof typeof dependencies]],
      ),
    ),
  }),
);
await writeFile(
  join(dir, "vercel.json"),
  JSON.stringify({
    rewrites: [
      "/mcp",
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/mcp",
    ].map((source) => ({ source, destination: "/api/mcp" })),
  }),
);
console.log(dir);
