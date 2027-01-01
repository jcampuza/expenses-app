import { defineConfig } from "vite";
import solid from "@solidjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { fileRoutes } from "filesystem-routing/vite";
import { analyzer } from "vite-bundle-analyzer";
import { dualClientId, productionUrl } from "./shared/workos-preview";

// Vercel runs this build before convex deploy publishes the backend.
if (
  process.env.VERCEL_ENV === "production" &&
  (process.env.VITE_CONVEX_URL !== productionUrl ||
    process.env.WORKOS_CLIENT_ID !== dualClientId(productionUrl) ||
    process.env.WORKOS_APP_ORIGIN !== "https://www.expensemate.fyi" ||
    !process.env.WORKOS_API_KEY ||
    (process.env.WORKOS_COOKIE_PASSWORD?.length ?? 0) < 32)
) {
  throw new Error("Check production Convex target and WorkOS settings");
}

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
  },
  server: {
    port: Number(process.env.PORT) || 3000,
  },
  plugins: [
    tailwindcss(),
    solid({
      start: true,
      extensions: [".jsx", ".tsx"],
    }),
    fileRoutes(),
    process.env.ANALYZE === "true" ? analyzer() : null,
  ],
});
