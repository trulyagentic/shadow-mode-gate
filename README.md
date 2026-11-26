# `@trulyagentic/shadow-mode-gate`

**Drop-in `Read-Only` -> `Shadow-Mode` -> `Slack / Teams HMAC` promotion middleware & empirical accuracy evaluator for LangGraph and MCP agents** (Apache-2.0).

Built by [Truly Agentic](https://trulyagentic.io) ([Trust Center](https://trust.trulyagentic.io) · [Docs & MCP](https://docs.trulyagentic.io)) to operationalize a safe 4-week pilot sequence inside customer VPCs (BYOC):

1. **Weeks 1–2 (`READ_ONLY_OBSERVE`):** Permits read tools (`erp.get_invoice`), hard-blocks `propose`/`write` calls.
2. **Weeks 3–4 (`SHADOW_DRY_RUN`):** Executes reads live, intercepts write calls without mutating ERP/CRM systems, and appends SHA-256 hash-chained `ShadowProposal` records.
3. **Empirical Promotion Gate (`evaluateShadowAccuracy`):** Compares recorded shadow proposals against historical human operator actions (`actionMatchRate`, `falsePositiveWrites`, `missedExceptions`, `maxFinancialDeltaUsd`) before unlocking writes.
4. **Level 3 (`HUMAN_APPROVED_EXECUTION`):** Enforces named individual (`usr_*`) Slack `v0=<hmac-sha256>` or Microsoft Teams `HMAC <base64-sha256>` approvals bound to `(agentId, toolName, inputSha256, idempotencyKey)` with one-time replay protection.

> **Benchmark & Lab Transparency:** The included `pnpm run demo:pilot` scenario executes strictly on a **synthetic 20-invoice AP Exception fixture** (`0` real customer invoices or production ERPs). All metrics reported by the CLI are outputs of that deterministic synthetic harness.

## Quickstart

```bash
pnpm install
pnpm run typecheck
pnpm test
pnpm run build
pnpm run demo:pilot
```

## Minimal Example

```ts
import {
  NamedHmacApprovalVerifier,
  ShadowModeGate,
  ShadowRecorder,
  evaluateShadowAccuracy,
} from '@trulyagentic/shadow-mode-gate';

const recorder = new ShadowRecorder({ jsonlPath: './logs/shadow-proposals.jsonl' });
const gate = new ShadowModeGate({
  phase: 'SHADOW_DRY_RUN',
  recorder,
  approvalVerifier: new NamedHmacApprovalVerifier({
    slackSigningSecret: process.env.SLACK_SIGNING_SECRET,
    teamsSigningSecretBase64: process.env.TEAMS_SIGNING_SECRET_B64,
  }),
});

const postBill = gate.wrapTool('netsuite.post_vendor_bill', 'write', async (input) => {
  // Executed ONLY once phase === 'HUMAN_APPROVED_EXECUTION' and valid usr_* HMAC token is supplied
  return { ok: true, input };
});
```

## Companion Repositories

- [`truly-agentic-governance-kit`](https://github.com/trulyagentic/truly-agentic-governance-kit) — BYOC AI/MCP Gateway, Five Runtime Controls & AWS/GCP Terraform starters.
- [`owasp-agentic-policy-pack`](https://github.com/trulyagentic/owasp-agentic-policy-pack) — 15 zero-LLM deterministic OWASP `ASI01`–`ASI10` CI rules & SARIF 2.1.0 auditor.
