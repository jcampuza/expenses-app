import { defineConfig } from "vite";
import solid from "@solidjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { fileRoutes } from "filesystem-routing/vite";
import { analyzer } from "vite-bundle-analyzer";
import { workosClientId, productionUrl, previewUrl } from "./shared/workos";

const isPreview = process.env.VERCEL_ENV === "preview";
if (isPreview) process.env.VITE_CONVEX_URL = previewUrl;

// Vercel runs this build before convex deploy publishes the backend.
if (
  process.env.VERCEL_ENV === "production" &&
  (process.env.VITE_CONVEX_URL !== productionUrl ||
    process.env.WORKOS_CLIENT_ID !== workosClientId(productionUrl) ||
    process.env.WORKOS_APP_ORIGIN !== "https://www.expensemate.fyi" ||
    !process.env.WORKOS_API_KEY ||
    (process.env.WORKOS_COOKIE_PASSWORD?.length ?? 0) < 32)
) {
  throw new Error("Check production Convex target and WorkOS settings");
}

export default defineConfig({
  define: { "import.meta.env.VERCEL_PREVIEW": JSON.stringify(isPreview) },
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
