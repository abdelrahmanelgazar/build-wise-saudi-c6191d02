export type MergeIdentityDecision =
  | "pending"
  | "accept_new"
  | "keep_old"
  | "review_rate"
  | "mark_unpriced"
  | "exclude_deleted"
  | "manual_conflict";

export interface MergeDecisionRecord {
  groupId: string;
  identityDecision: MergeIdentityDecision;
  rateTransferApproved: boolean;
  reason?: string;
  decidedBy: string;
  decidedAt: string;
}
