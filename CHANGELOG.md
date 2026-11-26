# Changelog

## v0.1.0 (2026-11-26)

- Added deterministic three-phase `ShadowModeGate` enforcing `READ_ONLY_OBSERVE` (Weeks 1–2), `SHADOW_DRY_RUN` (Weeks 3–4), and `HUMAN_APPROVED_EXECUTION` (Level 3).
- Added append-only SHA-256 hash-chained `ShadowRecorder` with `verifyShadowChain()` tamper verification.
- Added `AccuracyEvaluator` comparing shadow proposals against historical human baseline decisions (precision, match rate, false-positive writes, financial delta, promotion readiness report).
- Added dual-channel **Slack** (`v0=<hmac-sha256>`) and **Microsoft Teams** (`HMAC <base64-sha256>`) approval verifier enforcing named individual `usr_*` approvers and idempotency replay protection.
- Added zero-LLM synthetic 4-week AP Invoice Exception pilot (`pnpm run demo:pilot`).
