import { defineConfig, loadEnv } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import tsConfigPaths from "vite-tsconfig-paths";
import { localEstimationDb } from "./scripts/local-estimation-db";

export default defineConfig(async ({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  const envDefine: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    envDefine[`import.meta.env.${key}`] = JSON.stringify(value);
  }

  const plugins: any[] = [
    tsConfigPaths({ projects: ["./tsconfig.json"] }),
    tailwindcss(),
    tanstackStart({
      server: { entry: "server" },
    }),
  ];

  if (command === "build") {
    const clientUrl = (env["VITE_SUPABASE_URL"] || process.env["VITE_SUPABASE_URL"] || "").replace(/\/+$/, "");
    const serverUrl = (process.env["SUPABASE_URL"] || "").replace(/\/+$/, "");
    if (clientUrl && serverUrl && clientUrl !== serverUrl) {
      throw new Error(
        `Build aborted: VITE_SUPABASE_URL (${clientUrl}) does not match SUPABASE_URL (${serverUrl}).`,
      );
    }
    if (process.env["VITE_REQUIRE_EXPLICIT_SUPABASE"] === "true" || process.env["REQUIRE_EXPLICIT_SUPABASE"] === "true") {
      const clientKey = env["VITE_SUPABASE_PUBLISHABLE_KEY"] || process.env["VITE_SUPABASE_PUBLISHABLE_KEY"] || "";
      if (!clientUrl || !clientKey) {
        throw new Error(
          "Build aborted: VITE_REQUIRE_EXPLICIT_SUPABASE=true requires VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.",
        );
      }
    }

    const { nitro } = await import("nitro/vite");
    plugins.push(
      nitro({
        preset: process.env["NITRO_PRESET"] || "cloudflare-module",
        cloudflare: {
          nodeCompat: true,
          deployConfig: true,
        },
      } as any),
    );
  }

  plugins.push(viteReact() as any, localEstimationDb() as any);

  return {
    base: process.env["VITE_PUBLIC_BASE"] || "/",
    define: envDefine,
    css: { transformer: "lightningcss" as const },
    resolve: {
      alias: { "@": `${process.cwd()}/src` },
      dedupe: [
        "react",
        "react-dom",
        "react/jsx-runtime",
        "react/jsx-dev-runtime",
        "@tanstack/react-query",
        "@tanstack/query-core",
      ],
    },
    optimizeDeps: {
      include: [
        "react",
        "react-dom",
        "react-dom/client",
        "react/jsx-runtime",
        "react/jsx-dev-runtime",
        "exceljs",
        "xlsx",
        "jszip",
        "recharts",
        "lucide-react",
        "@radix-ui/react-dialog",
        "@radix-ui/react-select",
        "@radix-ui/react-tabs",
        "@radix-ui/react-checkbox",
        "@radix-ui/react-dropdown-menu",
        "@radix-ui/react-popover",
        "@tanstack/react-query",
        "@tanstack/react-router",
        "sonner",
        "clsx",
        "tailwind-merge",
        "class-variance-authority",
        "@supabase/supabase-js",
      ],
      ignoreOutdatedRequests: true,
    },
    server: {
      host: "127.0.0.1",
      port: 8080,
      strictPort: false,
      watch: {
        ignored: [
          "**/data/*.sqlite*",
          "**/src/routeTree.gen.ts",
          "**/.output/**",
          "**/.wrangler/**",
          "**/playwright-artifacts/**",
          "**/test-results/**",
        ],
      },
      fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/*.sqlite*"] },
    },
    plugins,
  };
});
