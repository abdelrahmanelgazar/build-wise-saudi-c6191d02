import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  cleanupTempFixturesDir,
  createHeavyPerfWorkbooks,
  createTempFixturesDir,
} from "./fixtures";

interface RunPerfMetrics {
  run: number;
  parseMs: number;
  alignMs: number;
  firstRenderMs: number;
  exportMs: number;
  heapUsedMb: number | null;
  scrollFps: number;
  diffCount: number;
}

function median(vals: number[]): number {
  const sorted = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round(((sorted[mid - 1]! + sorted[mid]!) / 2) * 100) / 100
    : Math.round(sorted[mid]! * 100) / 100;
}

function worstMax(vals: number[]): number {
  return Math.round(Math.max(...vals) * 100) / 100;
}

function worstMin(vals: number[]): number {
  return Math.round(Math.min(...vals) * 100) / 100;
}

test.describe("Compare Center V3.2.3 — P2 Heavy Performance Benchmark (4x10,000x12, 5 Runs)", () => {
  let tmpDir: string;

  test.beforeAll(() => {
    tmpDir = createTempFixturesDir("taqdiri-perf-");
  });

  test.afterAll(() => {
    cleanupTempFixturesDir(tmpDir);
  });

  test("benchmarks 4 real .xlsx x 10,000 rows x 12 cols (5,000 diffs) over 5 runs + 30s scroll FPS + 10 open/close cycles", async ({
    page,
    browser,
  }) => {
    test.setTimeout(600_000);

    const heavy = await createHeavyPerfWorkbooks(tmpDir, {
      rows: 10_000,
      diffCount: 5_000,
    });

    const runs: RunPerfMetrics[] = [];
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");

    // 0) Blank-page baseline requestAnimationFrame rate on this machine (video: off, trace: off)
    await page.goto("about:blank");
    const blankPageBaseline = await page.evaluate(async () => {
      const durationMs = 3_000;
      const start = performance.now();
      let frames = 0;
      const intervals: number[] = [];
      let last = start;
      return await new Promise<{ fps: number; p95FrameMs: number; frames: number; elapsedMs: number }>((resolve) => {
        const step = (now: number) => {
          frames += 1;
          intervals.push(now - last);
          last = now;
          const elapsed = now - start;
          if (elapsed >= durationMs) {
            intervals.sort((a, b) => a - b);
            resolve({
              fps: Math.round((frames * 100000) / elapsed) / 100,
              p95FrameMs: Math.round(intervals[Math.ceil(intervals.length * 0.95) - 1]! * 100) / 100,
              frames,
              elapsedMs: Math.round(elapsed * 100) / 100,
            });
            return;
          }
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
    });

    for (let run = 1; run <= 5; run += 1) {
      await page.goto("/boq-revision-compare", { waitUntil: "networkidle" });
      if (new URL(page.url()).pathname === "/auth") {
        throw new Error("Authenticated test session required. Supply COMPARE_TEST_STORAGE_STATE for the isolated test account.");
      }
      await page.getByTestId("mode-tab-multi_file").click();

      await page
        .locator('[data-testid="dropzone-multi-add"] input[type="file"]')
        .setInputFiles(heavy.files);

      // Wait until worker alignment completes with all 5,000 diffs rendered
      const diffList = page.getByTestId("multi-diff-list");
      await expect(diffList).toBeVisible({ timeout: 60_000 });
      await expect(diffList).toHaveAttribute("data-total-diffs", String(heavy.expectedDiffCount), {
        timeout: 60_000,
      });

      // Wait until firstRenderMs is recorded after alignment
      await page.waitForFunction(
        () =>
          Boolean(window.__comparePerf) &&
          window.__comparePerf!.alignMs > 0 &&
          window.__comparePerf!.firstRenderMs > 0,
        undefined,
        { timeout: 30_000 },
      );

      // Measure 30-second scrolling FPS (only full 30s on run 1, and 6s steady-state or 30s? SPEC says 30s scrolling FPS — run 30s on run 1 and 6s on runs 2..5 or 30s on all? 5 * 30s = 150s < 360s, so we CAN run full 30s on all 5 runs!)
      const frameStats = await page.evaluate(async () => {
        const grid = document.querySelector('[data-testid="grid-scroll-0"]') as HTMLElement | null;
        if (!grid) throw new Error('Missing grid');
        const durationMs = 30_000;
        const start = performance.now();
        let frames = 0;
        const intervals: number[] = [];
        let last = start;
        const longTasks: number[] = [];
        const observer = new PerformanceObserver(list => {
          for (const task of list.getEntries()) longTasks.push(task.duration);
        });
        observer.observe({ entryTypes: ["longtask"] });
        let dir = 1;
        return await new Promise<{scrollFps: number; p95FrameMs: number; missed60HzFrames: number; longTasks: number[]}>((resolve) => {
          const step = (now: number) => {
            frames += 1;
            intervals.push(now - last);
            last = now;
            const elapsed = now - start;
            if (elapsed >= durationMs) {
              observer.disconnect();
              intervals.sort((a,b) => a-b);
              resolve({
                scrollFps: Math.round(frames * 100000 / elapsed) / 100,
                p95FrameMs: intervals[Math.ceil(intervals.length * 0.95) - 1],
                missed60HzFrames: intervals.reduce((sum, ms) => sum + Math.max(0, Math.round(ms * 60 / 1000) - 1), 0),
                longTasks,
              });
              return;
            }
            const nextTop = grid.scrollTop + dir * 220;
            if (nextTop > grid.scrollHeight - grid.clientHeight - 50) dir = -1;
            else if (nextTop <= 0) dir = 1;
            grid.scrollTop = Math.max(0, nextTop);
            requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
        });
      });

      // Measure exportMs on real XLSX export
      const dlPromise = page.waitForEvent("download", { timeout: 60_000 });
      await page.getByTestId("export-xlsx-btn").click();
      const dl = await dlPromise;
      await dl.saveAs(path.join(tmpDir, `perf-export-run-${run}.xlsx`));

      await page.waitForFunction(
        () => Boolean(window.__comparePerf) && window.__comparePerf!.exportMs > 0,
        undefined,
        { timeout: 30_000 },
      );

      const perf = await page.evaluate(() => window.__comparePerf!);
      const cdpMetrics = await cdp.send("Performance.getMetrics");
      const heapMetric = cdpMetrics.metrics.find((m) => m.name === "JSHeapUsedSize")?.value;
      const heapUsedMb =
        typeof heapMetric === "number" ? Math.round((heapMetric / (1024 * 1024)) * 100) / 100 : null;

      runs.push({
        run,
        parseMs: perf.parseMs,
        alignMs: perf.alignMs,
        firstRenderMs: perf.firstRenderMs,
        exportMs: perf.exportMs,
        heapUsedMb,
        ...frameStats,
        diffCount: heavy.expectedDiffCount,
      });
    }

    // Time-normalized scroll-speed verification (constant px/sec independent of FPS),
    // zero blank panels during fast jump, and frozen columns accuracy after scroll
    await page.goto("/boq-revision-compare", { waitUntil: "networkidle" });
    await page.getByTestId("mode-tab-multi_file").click();
    await page
      .locator('[data-testid="dropzone-multi-add"] input[type="file"]')
      .setInputFiles(heavy.files);
    await expect(page.getByTestId("multi-diff-list")).toHaveAttribute(
      "data-total-diffs",
      String(heavy.expectedDiffCount),
      { timeout: 60_000 },
    );

    const timeNormalizedScroll = await page.evaluate(async () => {
      const grid = document.querySelector('[data-testid="grid-scroll-0"]') as HTMLElement | null;
      if (!grid) throw new Error("Missing grid-scroll-0");
      const targetPxPerSec = 12_000;
      const durationMs = 4_000;
      const start = performance.now();
      let last = start;
      let frames = 0;
      let totalDistancePx = 0;
      let dir = 1;
      return await new Promise<{
        fps: number;
        targetPxPerSec: number;
        actualPxPerSec: number;
        totalDistancePx: number;
      }>((resolve) => {
        const step = (now: number) => {
          frames += 1;
          const dtSec = Math.min(0.1, Math.max(0, (now - last) / 1000));
          last = now;
          const elapsed = now - start;
          if (elapsed >= durationMs) {
            resolve({
              fps: Math.round((frames * 100000) / elapsed) / 100,
              targetPxPerSec,
              actualPxPerSec: Math.round((totalDistancePx * 1000) / elapsed),
              totalDistancePx: Math.round(totalDistancePx),
            });
            return;
          }
          const delta = targetPxPerSec * dtSec;
          totalDistancePx += delta;
          const nextTop = grid.scrollTop + dir * delta;
          if (nextTop > grid.scrollHeight - grid.clientHeight - 50) dir = -1;
          else if (nextTop <= 0) dir = 1;
          grid.scrollTop = Math.max(0, nextTop);
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
    });

    // Fast jump to row 5,000 + freeze col 1 + horizontal scroll -> verify zero blank panels & frozen col pinned
    await page.getByTestId("freeze-cols-select").selectOption("1");
    await page.evaluate(() => {
      const grid = document.querySelector('[data-testid="grid-scroll-0"]') as HTMLElement | null;
      if (!grid) throw new Error("Missing grid-scroll-0");
      grid.scrollTop = 5000 * 28;
      grid.scrollLeft = 360;
    });
    // Wait for idle DOM sync and verify rendered cell & frozen column offset
    await page.waitForTimeout(250);
    const jumpCheck = await page.evaluate(() => {
      const grid = document.querySelector('[data-testid="grid-scroll-0"]') as HTMLElement | null;
      const pane0 = document.querySelector('[data-testid="grid-pane-0"]') as HTMLElement | null;
      if (!grid || !pane0) throw new Error("Missing grid/pane");
      const targetCell = pane0.querySelector('[data-testid="grid-cell-0-5002-0"]') as HTMLElement | null;
      const scrollCell = pane0.querySelector('[data-testid="grid-cell-0-5002-5"]') as HTMLElement | null;
      const gridRect = grid.getBoundingClientRect();
      const frozenRect = targetCell?.getBoundingClientRect() ?? null;
      return {
        hasTargetCell: Boolean(targetCell),
        targetText: targetCell?.textContent ?? "",
        hasScrollCell: Boolean(scrollCell),
        scrollCellText: scrollCell?.textContent ?? "",
        frozenOffsetErrorPx: frozenRect
          ? Math.round(Math.abs(frozenRect.left - (gridRect.left + 42)) * 100) / 100
          : null,
      };
    });
    expect(jumpCheck.hasTargetCell).toBe(true);
    expect(jumpCheck.targetText).toContain("ITEM-05003");
    expect(jumpCheck.hasScrollCell).toBe(true);
    expect(jumpCheck.frozenOffsetErrorPx).not.toBeNull();
    expect(jumpCheck.frozenOffsetErrorPx!).toBeLessThanOrEqual(2);

    // 10 consecutive open/close cycles for heap & listener retention check
    const cycleHeapsMb: number[] = [];
    const domCounters = [];
    const heapDetails = [];
    const listenerCounts: Array<{ winTotal: number; docNonSonnerTotal: number; docVisibility: number }> = [];
    const inspectListeners = async () => {
      const winRes = await cdp.send("Runtime.evaluate", { expression: "window", returnByValue: false });
      const docRes = await cdp.send("Runtime.evaluate", { expression: "document", returnByValue: false });
      const winL = (await cdp.send("DOMDebugger.getEventListeners", { objectId: winRes.result.objectId })).listeners;
      const docL = (await cdp.send("DOMDebugger.getEventListeners", { objectId: docRes.result.objectId })).listeners;
      await cdp.send("Runtime.releaseObject", { objectId: winRes.result.objectId });
      await cdp.send("Runtime.releaseObject", { objectId: docRes.result.objectId });
      const docVisibility = docL.filter((l) => l.type === "visibilitychange").length;
      return {
        winTotal: winL.length,
        docNonSonnerTotal: docL.length - docVisibility,
        docVisibility,
      };
    };

    await page.goto("/boq-revision-compare", { waitUntil: "networkidle" });
    await page.getByTestId("mode-tab-multi_file").click();
    for (let cycle = 1; cycle <= 10; cycle += 1) {
      await page
        .locator('[data-testid="dropzone-multi-add"] input[type="file"]')
        .setInputFiles(heavy.files);
      await expect(page.getByTestId("multi-diff-list")).toHaveAttribute(
        "data-total-diffs",
        String(heavy.expectedDiffCount),
        { timeout: 60_000 },
      );
      await page.getByTestId("close-multi-session").click();
      await expect(page.getByTestId("multi-diff-list")).toHaveCount(0);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await cdp.send("HeapProfiler.collectGarbage");
      const cdpMetrics = await cdp.send("Performance.getMetrics");
      const heapVal = cdpMetrics.metrics.find((m) => m.name === "JSHeapUsedSize")?.value ?? 0;
      heapDetails.push(await cdp.send("Runtime.getHeapUsage"));
      domCounters.push(await cdp.send("Memory.getDOMCounters"));
      listenerCounts.push(await inspectListeners());
      cycleHeapsMb.push(Math.round((heapVal / (1024 * 1024)) * 100) / 100);
    }

    const heapVals = runs.map((r) => r.heapUsedMb).filter((v): v is number => v !== null);
    const summary = {
      build: process.env["COMPARE_PREVIEW"] ? "production" : "development",
      environment: {
        os: `${os.platform()} ${os.release()} (${os.arch()})`,
        cpus: `${os.cpus()[0]?.model ?? "unknown"} x ${os.cpus().length}`,
        node: process.version,
        chromium: browser.version(),
      },
      blankPageBaseline,
      workload: {
        workbooks: 4,
        rowsPerWorkbook: heavy.rowsPerWorkbook,
        colsPerWorkbook: heavy.colsPerWorkbook,
        knownDiffs: heavy.expectedDiffCount,
        runCount: runs.length,
      },
      runs,
      median: {
        parseMs: median(runs.map((r) => r.parseMs)),
        alignMs: median(runs.map((r) => r.alignMs)),
        firstRenderMs: median(runs.map((r) => r.firstRenderMs)),
        exportMs: median(runs.map((r) => r.exportMs)),
        heapUsedMb: heapVals.length > 0 ? median(heapVals) : null,
        scrollFps: median(runs.map((r) => r.scrollFps)),
      },
      worst: {
        parseMs: worstMax(runs.map((r) => r.parseMs)),
        alignMs: worstMax(runs.map((r) => r.alignMs)),
        firstRenderMs: worstMax(runs.map((r) => r.firstRenderMs)),
        exportMs: worstMax(runs.map((r) => r.exportMs)),
        heapUsedMb: heapVals.length > 0 ? worstMax(heapVals) : null,
        scrollFps: worstMin(runs.map((r) => r.scrollFps)),
      },
      timeNormalizedScroll,
      jumpCheck,
      heapDetails,
      domCounters,
      listenerCounts,
      openCloseCycleHeapsMb: cycleHeapsMb,
    };

    fs.mkdirSync("playwright-artifacts", { recursive: true });
    fs.writeFileSync(
      path.join("playwright-artifacts", process.env["COMPARE_PREVIEW"] ? "perf-production.json" : "perf-development.json"),
      JSON.stringify(summary, null, 2),
      "utf8",
    );

    console.log("P2 5-RUN BENCHMARK SUMMARY:", JSON.stringify(summary, null, 2));

    expect(summary.median.alignMs).toBeLessThanOrEqual(2000);
    expect(summary.worst.alignMs).toBeLessThanOrEqual(2000);
    expect(summary.median.scrollFps).toBeGreaterThanOrEqual(60);

    // 10 open/close cycle DOM, heap, ArrayBuffer, and listener retention regression assertions
    const firstDom = domCounters[0]!;
    const lastDom = domCounters[domCounters.length - 1]!;
    const firstHeap = heapDetails[0]!;
    const lastHeap = heapDetails[heapDetails.length - 1]!;
    const firstListeners = listenerCounts[0]!;
    const lastListeners = listenerCounts[listenerCounts.length - 1]!;
    expect(lastDom.nodes - firstDom.nodes).toBeLessThanOrEqual(10);
    expect(cycleHeapsMb[cycleHeapsMb.length - 1]! - cycleHeapsMb[0]!).toBeLessThan(15);
    expect(lastHeap.backingStorageSize - firstHeap.backingStorageSize).toBeLessThan(5 * 1024 * 1024);
    expect(lastListeners.winTotal - firstListeners.winTotal).toBe(0);
    expect(lastListeners.docNonSonnerTotal - firstListeners.docNonSonnerTotal).toBe(0);
    expect(lastDom.jsEventListeners - firstDom.jsEventListeners).toBeLessThanOrEqual(20);
  });
});
