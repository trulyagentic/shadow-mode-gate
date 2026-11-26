import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PROMOTION_THRESHOLDS,
  NamedHmacApprovalVerifier,
  ShadowModeGate,
  ShadowRecorder,
  canonicalJson,
  evaluateShadowAccuracy,
  renderPromotionReport,
  sha256Hex,
  signSlackApproval,
  signTeamsApproval,
  verifyShadowChain,
} from '../src/index.js';
import type { HumanBaselineAction } from '../src/types.js';

const SLACK_SECRET = 'test-slack-secret-32-bytes-minimum';
const TEAMS_SECRET_B64 = Buffer.from('test-teams-secret-32-bytes-minimum').toString('base64');

describe('@trulyagentic/shadow-mode-gate', () => {
  it('permits reads and blocks write/propose tools in READ_ONLY_OBSERVE', async () => {
    const recorder = new ShadowRecorder();
    const gate = new ShadowModeGate({ phase: 'READ_ONLY_OBSERVE', recorder });
    let mutations = 0;

    const readRes = await gate.execute(
      {
        correlationId: 'r-1',
        entityId: 'INV-1',
        agentId: 'svc-agent-ap',
        toolName: 'erp.get_invoice',
        kind: 'read',
        input: { invoiceId: 'INV-1' },
        confidence: 1,
        rationale: 'Read invoice details',
      },
      async (input) => ({ found: input.invoiceId }),
    );
    expect(readRes.allowed).toBe(true);
    expect(readRes.executedLive).toBe(true);

    const writeRes = await gate.execute(
      {
        correlationId: 'w-1',
        entityId: 'INV-1',
        agentId: 'svc-agent-ap',
        toolName: 'erp.post_invoice',
        kind: 'write',
        input: { invoiceId: 'INV-1', amountUsd: 500 },
        confidence: 0.99,
        rationale: 'Should be blocked in Weeks 1-2',
      },
      async () => {
        mutations += 1;
        return { ok: true };
      },
    );
    expect(writeRes.allowed).toBe(false);
    expect(writeRes.decision).toBe('BLOCKED_READ_ONLY');
    expect(mutations).toBe(0);
  });

  it('intercepts writes in SHADOW_DRY_RUN without calling downstream executor', async () => {
    const recorder = new ShadowRecorder();
    const gate = new ShadowModeGate({ phase: 'SHADOW_DRY_RUN', recorder });
    let mutations = 0;

    const wrapped = gate.wrapTool('erp.post_invoice', 'write', async () => {
      mutations += 1;
      return { ok: true };
    });

    const res = await wrapped({
      correlationId: 's-1',
      entityId: 'INV-2',
      agentId: 'svc-agent-ap',
      input: { invoiceId: 'INV-2', amountUsd: 900 },
      confidence: 0.96,
      rationale: 'Shadow proposal',
      estimatedFinancialImpactUsd: 900,
    });

    expect(res.allowed).toBe(true);
    expect(res.executedLive).toBe(false);
    expect(res.decision).toBe('SHADOW_LOGGED');
    expect(mutations).toBe(0);
    expect(recorder.getShadowProposals()).toHaveLength(1);
  });

  it('evaluates shadow accuracy and blocks promotion when mismatch or delta breaches thresholds', () => {
    const recorder = new ShadowRecorder();
    const baselines: HumanBaselineAction[] = [];

    for (let i = 1; i <= 20; i += 1) {
      const input = { id: i, amount: 100 };
      const pInput = i === 20 ? { id: i, amount: 999 } : input;
      recorder.append({
        timestamp: '2026-11-26T00:00:00Z',
        phase: 'SHADOW_DRY_RUN',
        correlationId: `c-${i}`,
        entityId: `E-${i}`,
        agentId: 'svc-agent-ap',
        toolName: 'erp.post',
        kind: 'write',
        inputSha256: sha256Hex(canonicalJson(pInput)),
        confidence: 0.95,
        rationale: 'Test',
        estimatedFinancialImpactUsd: i === 20 ? 999 : 100,
        decision: 'SHADOW_LOGGED',
      });
      baselines.push({
        correlationId: `c-${i}`,
        entityId: `E-${i}`,
        toolName: 'erp.post',
        inputSha256: sha256Hex(canonicalJson(input)),
        financialImpactUsd: 100,
      });
    }

    const strict = evaluateShadowAccuracy(recorder.getShadowProposals(), baselines, DEFAULT_PROMOTION_THRESHOLDS);
    expect(strict.exactMatchCount).toBe(19);
    expect(strict.actionMatchRate).toBe(0.95);
    expect(strict.falsePositiveWrites).toBe(1);
    expect(strict.maxFinancialDeltaUsd).toBe(899);
    expect(strict.readyForLevel3Promotion).toBe(false);
    expect(renderPromotionReport('AP Triage', strict)).toContain('HOLD IN SHADOW MODE');

    // Now test clean 20/20 baseline passing strict thresholds
    const cleanRecorder = new ShadowRecorder();
    for (let i = 1; i <= 20; i += 1) {
      const input = { id: i, amount: 100 };
      cleanRecorder.append({
        timestamp: '2026-11-26T00:00:00Z',
        phase: 'SHADOW_DRY_RUN',
        correlationId: `c-${i}`,
        entityId: `E-${i}`,
        agentId: 'svc-agent-ap',
        toolName: 'erp.post',
        kind: 'write',
        inputSha256: sha256Hex(canonicalJson(input)),
        confidence: 0.99,
        rationale: 'Exact match',
        estimatedFinancialImpactUsd: 100,
        decision: 'SHADOW_LOGGED',
      });
    }
    const passed = evaluateShadowAccuracy(cleanRecorder.getShadowProposals(), baselines);
    expect(passed.readyForLevel3Promotion).toBe(true);
    expect(passed.blockingReasons).toHaveLength(0);
  });

  it('enforces Slack and Teams HMAC approval signatures, rejects generic aliases, and blocks replays', async () => {
    const recorder = new ShadowRecorder();
    const verifier = new NamedHmacApprovalVerifier({
      slackSigningSecret: SLACK_SECRET,
      teamsSigningSecretBase64: TEAMS_SECRET_B64,
    });
    const fixedNow = new Date('2026-11-26T12:00:00Z');
    const gate = new ShadowModeGate({
      phase: 'HUMAN_APPROVED_EXECUTION',
      recorder,
      approvalVerifier: verifier,
      now: () => fixedNow,
    });
    const ts = Math.floor(fixedNow.getTime() / 1000);
    const input = { vendor: 'Acme', amount: 1500 };
    const inputSha256 = sha256Hex(canonicalJson(input));

    // Reject generic non-usr_* alias
    const aliasToken = signSlackApproval(
      SLACK_SECRET,
      {
        agentId: 'svc-agent-ap',
        toolName: 'erp.pay',
        inputSha256,
        idempotencyKey: 'k-1',
        approverId: 'finance-team',
      },
      ts,
    );
    const rejectedAlias = await gate.execute(
      {
        correlationId: 'p-1',
        entityId: 'INV-9',
        agentId: 'svc-agent-ap',
        toolName: 'erp.pay',
        kind: 'write',
        input,
        confidence: 0.99,
        rationale: 'Test alias rejection',
        idempotencyKey: 'k-1',
      },
      async () => ({ paid: true }),
      aliasToken,
    );
    expect(rejectedAlias.allowed).toBe(false);
    expect(rejectedAlias.reason).toContain('usr_*');

    // Accept valid Microsoft Teams HMAC from named usr_* approver
    const teamsToken = signTeamsApproval(
      TEAMS_SECRET_B64,
      {
        agentId: 'svc-agent-ap',
        toolName: 'erp.pay',
        inputSha256,
        idempotencyKey: 'k-2',
        approverId: 'usr_cfo_02',
      },
      ts,
    );
    const acceptedTeams = await gate.execute(
      {
        correlationId: 'p-2',
        entityId: 'INV-9',
        agentId: 'svc-agent-ap',
        toolName: 'erp.pay',
        kind: 'write',
        input,
        confidence: 0.99,
        rationale: 'Valid Teams approval',
        idempotencyKey: 'k-2',
      },
      async () => ({ paid: true }),
      teamsToken,
    );
    expect(acceptedTeams.allowed).toBe(true);
    expect(acceptedTeams.executedLive).toBe(true);
    expect(acceptedTeams.proposal.approvedBy).toBe('usr_cfo_02');

    // Replay same Teams token -> must block
    const replayed = await gate.execute(
      {
        correlationId: 'p-3',
        entityId: 'INV-9',
        agentId: 'svc-agent-ap',
        toolName: 'erp.pay',
        kind: 'write',
        input,
        confidence: 0.99,
        rationale: 'Replay attack',
        idempotencyKey: 'k-2',
      },
      async () => ({ paid: true }),
      teamsToken,
    );
    expect(replayed.allowed).toBe(false);
    expect(replayed.reason).toContain('Replay blocked');

    // Detect tampered ledger chain
    const entries = recorder.list();
    expect(verifyShadowChain(entries).valid).toBe(true);
    const tampered = [...entries];
    tampered[0] = { ...tampered[0], confidence: 0.1 };
    expect(verifyShadowChain(tampered)).toEqual({ valid: false, brokenAtSeq: 1 });
  });
});
