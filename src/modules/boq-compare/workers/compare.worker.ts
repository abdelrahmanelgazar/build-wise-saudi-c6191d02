/**
 * Dedicated Web Worker for non-blocking local workbook diffing (3,000–20,000 rows).
 * Supports job cancellation by ignoring superseded jobIds.
 */

import { runCompareEngine } from "../engine/diffEngine";
import type { CanonicalWorkbook } from "../types/canonical";
import type { CompareConfig } from "../types/config";

let activeJobId: string | null = null;

self.onmessage = (event: MessageEvent<{
  type: "compare" | "cancel";
  jobId: string;
  leftWorkbook?: CanonicalWorkbook;
  rightWorkbook?: CanonicalWorkbook;
  config?: CompareConfig;
}>) => {
  const msg = event.data;
  if (msg.type === "cancel") {
    if (activeJobId === msg.jobId) activeJobId = null;
    return;
  }
  if (msg.type === "compare" && msg.leftWorkbook && msg.rightWorkbook && msg.config) {
    activeJobId = msg.jobId;
    try {
      const result = runCompareEngine({
        leftWorkbook: msg.leftWorkbook,
        rightWorkbook: msg.rightWorkbook,
        config: msg.config,
        jobId: msg.jobId,
      });
      if (activeJobId !== msg.jobId) return; // superseded/cancelled
      (self as any).postMessage({ type: "done", jobId: msg.jobId, result });
    } catch (err: any) {
      if (activeJobId !== msg.jobId) return;
      (self as any).postMessage({
        type: "error",
        jobId: msg.jobId,
        error: err?.message || "فشل تنفيذ المقارنة",
      });
    }
  }
};
