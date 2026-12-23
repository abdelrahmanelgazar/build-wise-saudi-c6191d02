/**
 * Smart Merge transfer eligibility policy per diff status.
 */

import type { DiffGroup } from "../types/diff";
import type { MergeIdentityDecision } from "../types/merge";

export function suggestMergeDecision(group: DiffGroup): MergeIdentityDecision {
  switch (group.status) {
    case "unchanged":
    case "moved":
      return "keep_old";
    case "added":
      return "mark_unpriced";
    case "deleted":
      return "exclude_deleted";
    case "conflict":
    case "ambiguous":
      return "manual_conflict";
    case "formula_changed":
      return "review_rate";
    case "modified":
      return group.rateTransferAllowed ? "accept_new" : "review_rate";
  }
}
