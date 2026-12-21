/**
 * Scope isolation helpers for BOQ Revision Management.
 * Keeps baseline project studies (`tenderId = null`) strictly separated from tender studies.
 */

import type { BoqRevisionRecord } from "./types";

export function formatRevLabel(revNo: number): string {
  return `REV.${String(Math.max(0, Math.floor(revNo))).padStart(2, "0")}`;
}

export function buildRevisionScopeKey(projectId: string, tenderId: string | null | undefined): string {
  return tenderId ? `${projectId}::tender::${tenderId}` : `${projectId}::baseline`;
}

export function buildRevisionCacheKey(params: {
  projectId: string;
  tenderId?: string | null;
  revisionId?: string | null;
}): string {
  const scope = buildRevisionScopeKey(params.projectId, params.tenderId);
  return params.revisionId ? `${scope}::rev::${params.revisionId}` : `${scope}::latest`;
}

export function findActiveDraftOrReview(revisions: BoqRevisionRecord[]): BoqRevisionRecord | null {
  return revisions.find((r) => r.state === "draft" || r.state === "in_review") ?? null;
}

export function isRevisionFrozen(state: BoqRevisionRecord["state"]): boolean {
  return state === "approved" || state === "submitted" || state === "archived";
}
