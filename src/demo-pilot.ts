import { evaluateShadowAccuracy, renderPromotionReport } from './accuracy-evaluator.js';
import { NamedHmacApprovalVerifier, signSlackApproval } from './hmac-approval.js';
import { ShadowModeGate } from './phase-policy.js';
import { canonicalJson, sha256Hex, ShadowRecorder, verifyShadowChain } from './shadow-recorder.js';
import type { HumanBaselineAction } from './types.js';

const SLACK_DEMO_SECRET = 'synthetic-demo-slack-signing-secret';

async function runDemo(): Promise<void> {
  console.log('=== @trulyagentic/shadow-mode-gate v0.1.0 (Synthetic 4-Week AP Pilot Fixture) ===\n');

  const recorder = new ShadowRecorder();
  const verifier = new NamedHmacApprovalVerifier({ slackSigningSecret: SLACK_DEMO_SECRET });
  const gate = new ShadowModeGate({
    phase: 'READ_ONLY_OBSERVE',
    recorder,
    approvalVerifier: verifier,
  });

  const counters: { downstreamMutations: number } = { downstreamMutations: 0 };
  const getMutationCount = (): number => counters.downstreamMutations;
  const erpPostVoucher = async (input: { invoiceId: string; amountUsd: number }) => {
    counters.downstreamMutations += 1;
    return { voucherId: `VCH-${input.invoiceId}`, amountUsd: input.amountUsd };
  };

  // Weeks 1-2: Read-Only Observe
  const readOnlyBlocked = await gate.execute(
    {
      correlationId: 'inv-000',
      entityId: 'INV-000',
      agentId: 'svc-agent-ap-triage',
      toolName: 'netsuite.post_vendor_bill',
      kind: 'write',
      input: { invoiceId: 'INV-000', amountUsd: 1200 },
      confidence: 0.99,
      rationale: 'Synthetic write attempt during Weeks 1-2',
      estimatedFinancialImpactUsd: 1200,
    },
    erpPostVoucher,
  );
  console.log(`[1] Weeks 1-2 READ_ONLY_OBSERVE blocked write: ${!readOnlyBlocked.allowed} (mutations=${getMutationCount()})`);

  // Weeks 3-4: Shadow Mode across N=20 synthetic AP invoices
  gate.promotePhase('SHADOW_DRY_RUN');
  const baselines: HumanBaselineAction[] = [];

  for (let i = 1; i <= 20; i += 1) {
    const input = { invoiceId: `INV-10${i}`, amountUsd: 250 + i * 25 };
    await gate.execute(
      {
        correlationId: `corr-${i}`,
        entityId: input.invoiceId,
        agentId: 'svc-agent-ap-triage',
        toolName: 'netsuite.post_vendor_bill',
        kind: 'write',
        input,
        confidence: 0.97,
        rationale: 'Synthetic 3-way PO/receipt match',
        estimatedFinancialImpactUsd: input.amountUsd,
      },
      erpPostVoucher,
    );
    baselines.push({
      correlationId: `corr-${i}`,
      entityId: input.invoiceId,
      toolName: 'netsuite.post_vendor_bill',
      inputSha256: sha256Hex(canonicalJson(input)),
      financialImpactUsd: input.amountUsd,
    });
  }

  console.log(`[2] Weeks 3-4 SHADOW_DRY_RUN logged ${recorder.getShadowProposals().length} proposals (mutations=${getMutationCount()})`);

  const metrics = evaluateShadowAccuracy(recorder.getShadowProposals(), baselines);
  if (!metrics.readyForLevel3Promotion || getMutationCount() !== 0) {
    throw new Error('Expected synthetic shadow evaluation to pass with 0 mutations');
  }
  console.log('\n' + renderPromotionReport('AP Invoice Triage (Synthetic Fixture)', metrics) + '\n');

  // Level 3: Human-Approved Execution via named Slack approver usr_controller_01
  gate.promotePhase('HUMAN_APPROVED_EXECUTION');
  const liveInput = { invoiceId: 'INV-201', amountUsd: 4800 };
  const token = signSlackApproval(SLACK_DEMO_SECRET, {
    agentId: 'svc-agent-ap-triage',
    toolName: 'netsuite.post_vendor_bill',
    inputSha256: sha256Hex(canonicalJson(liveInput)),
    idempotencyKey: 'idem-inv-201',
    approverId: 'usr_controller_01',
  });

  const approvedRes = await gate.execute(
    {
      correlationId: 'corr-201',
      entityId: 'INV-201',
      agentId: 'svc-agent-ap-triage',
      toolName: 'netsuite.post_vendor_bill',
      kind: 'write',
      input: liveInput,
      confidence: 0.98,
      rationale: 'Approved Level 3 write',
      estimatedFinancialImpactUsd: 4800,
      idempotencyKey: 'idem-inv-201',
    },
    erpPostVoucher,
    token,
  );
  console.log(`[3] Level 3 Slack HMAC write executed: ${approvedRes.executedLive} (mutations=${getMutationCount()})`);

  const replayBlocked = await gate.execute(
    {
      correlationId: 'corr-201-replay',
      entityId: 'INV-201',
      agentId: 'svc-agent-ap-triage',
      toolName: 'netsuite.post_vendor_bill',
      kind: 'write',
      input: liveInput,
      confidence: 0.98,
      rationale: 'Duplicate click replay attempt',
      estimatedFinancialImpactUsd: 4800,
      idempotencyKey: 'idem-inv-201',
    },
    erpPostVoucher,
    token,
  );
  console.log(`[4] Duplicate-click replay blocked: ${!replayBlocked.allowed} (${replayBlocked.reason})`);

  const chainCheck = verifyShadowChain(recorder.list());
  console.log(`[5] Hash-chained shadow ledger integrity valid=${chainCheck.valid} entries=${recorder.list().length}`);
  if (!chainCheck.valid || getMutationCount() !== 1) {
    throw new Error('Ledger integrity or mutation count assertion failed');
  }
}

runDemo().catch((err) => {
  console.error(err);
  process.exit(1);
});
