# Goldfish Annotated Review Report — Round 1

- **Target Document:** [MVP_AND_ENGINEERING_V2_PLAN_AR.md](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/docs/MVP_AND_ENGINEERING_V2_PLAN_AR.md) (Lines 1–145, `full file`)
- **Reviewers Completed:**
  - `egm-implementation-readiness`: **completed**
  - `egm-design`: **completed**
  - `egm-codebase-details`: **completed**
- **P0 Baseline Captured:** Git SHA `0820cd0` | `node scripts/cloud-release-check.mjs --strict`: **PASSED** (23 migrations) | Nitro preset in `vite.config.ts`: `cloudflare-module`.

---

## Blocker

### 1. [ir-1-1 / design-1] P0/P1: Missing Concrete Cloudflare Workers Cutover Spec & Residual Fallback Credentials
- **Affected Scope:** [MVP_AND_ENGINEERING_V2_PLAN_AR.md](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/docs/MVP_AND_ENGINEERING_V2_PLAN_AR.md#L51-L52), [client.ts](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/src/integrations/supabase/client.ts#L49-L68), [deploy.yml](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/.github/workflows/deploy.yml#L35-L76), [vite.config.ts](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/vite.config.ts#L23-L34)
- **Discrepancy Description:** Lines 51–52 require removing old Supabase fallbacks (`desjchcthsjaeiplhuls.supabase.co`) and replacing GitHub Pages (`actions/deploy-pages@v4`) with Nitro/Cloudflare Workers, but do not specify the Wrangler config file, Cloudflare deploy workflow steps, or whether `FALLBACK_SUPABASE_*` in `client.ts` is deleted outright vs gated by `VITE_REQUIRE_EXPLICIT_SUPABASE=true` in `vite.config.ts`.
- **AI Suggestion:** `PROPOSE FIX`
- **Proposed Edit:** Explicitly specify in lines 51–52: (a) delete `FALLBACK_SUPABASE_*` or enforce `VITE_REQUIRE_EXPLICIT_SUPABASE=true` + client/server URL parity check in `vite.config.ts`, and (b) define the `wrangler.jsonc`/deploy workflow replacing static Pages steps in `.github/workflows/deploy.yml`.

---

### 2. [ir-1-2 / cb-1-3] P0/P1: Server-Side Auth & Project/Tender Access Contracts Missing for AI ServerFns
- **Affected Scope:** [MVP_AND_ENGINEERING_V2_PLAN_AR.md](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/docs/MVP_AND_ENGINEERING_V2_PLAN_AR.md#L53), [ai-estimation-fn.ts](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/src/lib/ai-estimation-fn.ts#L951-L1082)
- **Discrepancy Description:** `matchBoqChunkServerFn` (L965–1001) does not accept `projectId`/`tenderId` in its input schema and calls `resolveRuntimeAiExecutionConfig` without verifying `auth.getUser()` or workspace/project membership. `activateQualifiedTaskPolicyServerFn`, `rollbackTaskPolicyServerFn`, `qualifyTaskModelServerFn`, and `checkAiProviderHealthServer` have similar authorization contract gaps.
- **AI Suggestion:** `PROPOSE FIX`
- **Proposed Edit:** Specify in line 53 adding `projectId`/`tenderId` to project-scoped AI ServerFns and invoking a shared `requireAuthenticatedServerUser` + membership guard before `resolveRuntimeAiExecutionConfig`, returning `401`/`403` on failure.

---

### 3. [ir-1-3 / cb-1-1 / cb-1-5] P2: Open DB Schema/RPC Contract & Unaddressed SQL Calculation Drifts
- **Affected Scope:** [MVP_AND_ENGINEERING_V2_PLAN_AR.md](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/docs/MVP_AND_ENGINEERING_V2_PLAN_AR.md#L68-L70), [20261126000007_assurance_hardening_and_staging.sql](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/supabase/migrations/20261126000007_assurance_hardening_and_staging.sql#L188-L384), [template-draft-engine.ts](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/src/lib/template-draft-engine.ts#L443-L527)
- **Discrepancy Description:**
  1. Lines 68–70 leave the `template_drafts` table schema and atomic RPC signature open ("عند الحاجة...").
  2. `knowledge_template_components` and `knowledge_price_evidence` SQL `CHECK` constraints omit `quality_control`, and `save_knowledge_template_atomic` SQL ignores `is_waste_inclusive`, `reuse_cycles`, `unit_conversion_factor`, and `quality_control` lot-sizing.
  3. `submit_tender_version` SQL (L579) omits `financing_pct`, `insurance_pct`, and `cascaded_sheet_v1` supported by `computePricingPhase2`.
  4. `workspace_memberships` is missing from `src/integrations/supabase/types.ts`.
- **AI Suggestion:** `PROPOSE FIX`
- **Proposed Edit:** Pin the exact `template_drafts` / `template_operation_receipts` migration contract and `save_template_draft_atomic` RPC in lines 68–70, and add SQL migration alignment for `quality_control`, `is_waste_inclusive`, `reuse_cycles`, `submit_tender_version` markups, and `types.ts` regeneration.

---

### 4. [design-1-1 / design-1-3 / ir-1-5] P1/P4: Worker Execution Limits for Large Excel & 55-Batch AI Loops
- **Affected Scope:** [MVP_AND_ENGINEERING_V2_PLAN_AR.md](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/docs/MVP_AND_ENGINEERING_V2_PLAN_AR.md#L52), [MVP_AND_ENGINEERING_V2_PLAN_AR.md](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/docs/MVP_AND_ENGINEERING_V2_PLAN_AR.md#L117-L119)
- **Discrepancy Description:** Lines 52 and 117–119 specify moving large files to a "background worker" and running 60s × 3 retries across ~55 AI batches without defining the queue/job-state mechanism, file-size/row threshold, or how Worker HTTP execution caps are respected.
- **AI Suggestion:** `ESCALATE`
- **Proposed Edit:** Define the async job table + polling endpoint (or Cloudflare Queue) and threshold (e.g., >500 rows or >5 MB), cap per-request Worker LLM calls within isolate limits, and clarify whether retries deduct from the 100/day quota.

---

### 5. [design-1-2 / design-1-4] P2/P4: Client-Side Export Bypass & Shared-Device Local Migration Leak
- **Affected Scope:** [MVP_AND_ENGINEERING_V2_PLAN_AR.md](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/docs/MVP_AND_ENGINEERING_V2_PLAN_AR.md#L75-L77), [MVP_AND_ENGINEERING_V2_PLAN_AR.md](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/docs/MVP_AND_ENGINEERING_V2_PLAN_AR.md#L115)
- **Discrepancy Description:**
  1. Line 115 notes local-only export cannot satisfy central kill-switch control, yet no P4 exit gate requires disabling browser-only export or adding a server-gated export endpoint.
  2. Line 75 proposes displaying unowned legacy local storage records in the multi-tenant UI on shared devices, risking cross-user data exposure.
- **AI Suggestion:** `PROPOSE FIX`
- **Proposed Edit:** Require server-gated kill-switch checks before export issuance (or explicit P4 gate decision), and replace shared-device UI listing with an admin/IT-supervised offline export/import CLI or key-bound verification.

---

## Major

### 6. [ir-1-4 / cb-1-4] P3: `computeFileSha256` Non-Cryptographic `fallback-` Branch Violates 64-Hex SHA-256 Gate
- **Affected Scope:** [MVP_AND_ENGINEERING_V2_PLAN_AR.md](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/docs/MVP_AND_ENGINEERING_V2_PLAN_AR.md#L103), [excel-roundtrip.ts](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/src/lib/excel-roundtrip.ts#L94-L113)
- **Discrepancy Description:** `computeFileSha256` falls back to a 25-char `fallback-${h1}${h2}` FNV-style hash when `crypto.subtle` is unavailable instead of using `node:crypto` on the server or failing closed.
- **AI Suggestion:** `PROPOSE FIX`
- **Proposed Edit:** Specify removing the `fallback-` branch in `src/lib/excel-roundtrip.ts`, normalizing `Uint8Array` views, supporting `node:crypto` on server, and throwing an error to block approval if real 64-hex SHA-256 cannot be computed.

---

### 7. [design-1-5 / design-1-6 / design-1-7 / design-1-8] P2/P3/P4: Policy Propagation, Lease TTLs, Decimal Parity & 1,097-Row Payload Limits
- **Affected Scope:** [MVP_AND_ENGINEERING_V2_PLAN_AR.md](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/docs/MVP_AND_ENGINEERING_V2_PLAN_AR.md#L39-L44), [MVP_AND_ENGINEERING_V2_PLAN_AR.md](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/docs/MVP_AND_ENGINEERING_V2_PLAN_AR.md#L70-L89)
- **Discrepancy Description:** Unspecified mechanisms for: (a) Worker-to-DB kill-switch propagation without stale cache across PoPs, (b) lease/TTL on the 2-concurrent-request lock + true two-session concurrent race test in P2-AC01, (c) fixed-point decimal parity between TS and Postgres `NUMERIC`, and (d) 1,097-row JSONB RPC payload bounds.
- **AI Suggestion:** `PROPOSE FIX`
- **Proposed Edit:** Add lease TTLs for concurrency slots, canonical payload hashing for `operation_id` checks, a two-session race test in P2-AC01, and explicit decimal/staging-RPC contracts.

---

### 8. [ir-1-6 / design-1-9 / design-1-10] P0–P5 Timeline Risk & P6–P10 V2 Contracts
- **Affected Scope:** [MVP_AND_ENGINEERING_V2_PLAN_AR.md](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/docs/MVP_AND_ENGINEERING_V2_PLAN_AR.md#L11-L25), [MVP_AND_ENGINEERING_V2_PLAN_AR.md](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/docs/MVP_AND_ENGINEERING_V2_PLAN_AR.md#L139-L143)
- **Discrepancy Description:** 10 working days for P0–P5 is tight given `0820cd0` still persists templates locally; P6–P10 lack target file paths, feature flag keys, benchmark dataset paths (20 items in P8 is statistically narrow), and P10 inventory/progress/change-order prerequisite schemas.
- **AI Suggestion:** `PROPOSE FIX`
- **Proposed Edit:** Mark P7–P10 as design-pending after P5 sign-off (or add target paths/flag keys), expand P8 sample size, and re-scope P10 to start with a data-model design.

---

## Nit

### 9. [ir-1-7 / cb-1-6 / cb-1-7 / design-1-11 / design-1-12] Missing File Links, Exact Test Commands & Minor Gate Additions
- **Affected Scope:** [MVP_AND_ENGINEERING_V2_PLAN_AR.md](file:///c:/A.Elgazar/github/build-wise-saudi-c6191d02-1/docs/MVP_AND_ENGINEERING_V2_PLAN_AR.md#L15-L145)
- **Discrepancy Description:**
  - Missing inline paths for `src/lib/estimation-calc.ts`, `src/lib/template-draft-engine.ts`, `src/lib/workspace-settings.ts`, and `src/lib/ai-provider-server-store.ts`.
  - Line 133 omits the exact `TAQDIRI_REVIEW_WORKBOOK=... npx.cmd vitest run src/test/boq-workbook-smoke.test.ts` command.
  - Missing CI bundle audit (`VITE_*` secret check) in P0/P1 and a "delete last resource reverts to unpriced" test step in P2-AC01.
- **AI Suggestion:** `PROPOSE FIX`
- **Proposed Edit:** Add the missing file links, exact smoke test command, `VITE_*` bundle audit gate, and last-resource deletion verification step.
