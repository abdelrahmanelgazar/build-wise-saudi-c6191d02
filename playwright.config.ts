import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env["PLAYWRIGHT_BASE_URL"] || "http://127.0.0.1:8080";
const parsedBaseURL = new URL(baseURL);
const isLocalHost = ["localhost", "127.0.0.1", "[::1]"].includes(parsedBaseURL.hostname);

// Fail closed: prevent running destructive/write E2E suites against remote/production URLs
if (!isLocalHost && process.env["PLAYWRIGHT_ALLOW_REMOTE"] !== "1") {
  throw new Error(
    `[playwright.config.ts] Refusing to run Playwright against non-local host "${parsedBaseURL.hostname}". ` +
      `Use localhost/127.0.0.1 or set PLAYWRIGHT_ALLOW_REMOTE=1 explicitly for read-only smoke.`,
  );
}

const serverMode = process.env["COMPARE_PREVIEW"] ? "preview" : "dev";
const isWin = process.platform === "win32";
const devPort = parsedBaseURL.port || "8080";
const devServerUrl = `${parsedBaseURL.protocol}//${parsedBaseURL.hostname}:${devPort}`;

export default defineConfig({
  testDir: "./e2e",
  outputDir: "./playwright-artifacts/runs",
  fullyParallel: false,
  forbidOnly: !!process.env["CI"],
  retries: process.env["CI"] ? 1 : 0,
  workers: 1,
  reporter: [["html", { open: "never", outputFolder: "playwright-artifacts/html-report" }], ["list"]],
  use: {
    baseURL,
    storageState: process.env["COMPARE_TEST_STORAGE_STATE"],
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      testIgnore: /performance\.spec\.ts/,
      use: {
        ...devices["Desktop Chrome"],
        video: "on",
      },
    },
    {
      name: "performance",
      testMatch: /performance\.spec\.ts/,
      use: {
        ...devices["Desktop Chrome"],
        video: "off",
        trace: "off",
        screenshot: "off",
      },
    },
  ],
  webServer: process.env["PLAYWRIGHT_SKIP_WEBSERVER"]
    ? undefined
    : {
        command: process.env["COMPARE_PREVIEW"] ? "node .output/server/index.mjs" : isWin
          ? `npm.cmd run ${serverMode} -- --port ${devPort}`
          : `npm run ${serverMode} -- --port ${devPort}`,
        env: { PORT: devPort, HOST: "127.0.0.1" },
        url: devServerUrl,
        reuseExistingServer: process.env["PLAYWRIGHT_FRESH_SERVER"] === "1" ? false : true,
        timeout: 60_000,
      },
});
