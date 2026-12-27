---
name: taqdiri-quality-gate
description: Apply when implementing, testing, reviewing or approving Taqdiri changes, especially Excel comparison, workbook merge, BOQ pricing, imports and revision isolation. Require reproducible evidence before marking a task complete.
---

# Taqdiri quality gate

Read AGENTS.md first. For Compare work use docs/COMPARE_REMAINING_AR.md and docs/ANTIGRAVITY_COMPARE_START_AR.md from the workspace root. Follow this procedure even after a handoff.

1. Record HEAD, local modifications, scope and acceptance IDs before editing. Preserve ongoing work. Assign a single writer per file. Agree on shared contracts before parallel edits.
2. Reproduce each defect with a failing test or a recorded interaction. Derive expected values independently. Exercise the actual route and controls with synthetic files. Never replace a failed session with a demo, bypass authentication, or use customer records in tests.
3. Treat missing, unsupported, ambiguous and zero as distinct. Block unsafe financial exports. Verify source immutability, final references and recalculated totals independently. Check company and revision isolation wherever data is persisted.
4. Run focused tests and type checking after each change group. For UI flows run Playwright on the real app. Verify downloaded files after reopening. Run the full suite, build and applicable independent checks before release. A successful command with zero cases, skipped checks, stale evidence or a missing executable does not pass its acceptance criterion.
5. Have a separate reviewer challenge the diff and evidence when available. Reproduce findings, fix the cause, add regression coverage and rerun affected checks. If reviewing your own work, disclose that explicitly. Never claim independent review in that case.
6. Record requirement ID, input, expected result, actual result, command, environment, evidence path, reviewer and status in the project tracker. Mark PASS only with current matching evidence. Use FAIL for observed defects, BLOCKED for missing prerequisites and PENDING for untested work. Reopen dependent checks after a change.
7. Keep test accounts, session state, tokens and client files out of source control and artifacts. Use synthetic data and redact recordings. No deployment, remote push, real email or production writes under the Compare handoff. Finish independent work when a check is blocked, then report the exact gap.
