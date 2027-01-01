import { defineConfig } from "vite";
import solid from "@solidjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  cacheDir: "node_modules/.vite-browser-tests",
  resolve: { tsconfigPaths: true },
  plugins: [solid(), tailwindcss()],
});
