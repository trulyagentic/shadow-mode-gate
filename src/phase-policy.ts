import { canonicalJson, sha256Hex, ShadowRecorder } from './shadow-recorder.js';
import type { NamedHmacApprovalVerifier } from './hmac-approval.js';
import type { AgencyPhase, ApprovalToken, GateExecutionResult, ToolIntent } from './types.js';

export interface ShadowModeGateOptions {
  phase: AgencyPhase;
  recorder: ShadowRecorder;
  approvalVerifier?: NamedHmacApprovalVerifier;
  now?: () => Date;
}

/**
 * Drop-in middleware enforcing 4-Week Pilot progression:
 * - READ_ONLY_OBSERVE (Weeks 1-2): execute `read` tools; hard-block `propose`/`write`.
 * - SHADOW_DRY_RUN (Weeks 3-4): execute `read` live; dry-run & hash-log `propose`/`write`.
 * - HUMAN_APPROVED_EXECUTION (Level 3): require named Slack/Teams HMAC token for writes.
 */
export class ShadowModeGate {
  private phase: AgencyPhase;
  private readonly recorder: ShadowRecorder;
  private readonly approvalVerifier?: NamedHmacApprovalVerifier;
  private readonly now: () => Date;

  constructor(options: ShadowModeGateOptions) {
    this.phase = options.phase;
    this.recorder = options.recorder;
    this.approvalVerifier = options.approvalVerifier;
    this.now = options.now ?? (() => new Date());
  }

  getPhase(): AgencyPhase {
    return this.phase;
  }

  promotePhase(nextPhase: AgencyPhase): void {
    this.phase = nextPhase;
  }

  async execute<TInput = Record<string, unknown>, TResult = unknown>(
    intent: ToolIntent<TInput>,
    executor: (input: TInput) => Promise<TResult> | TResult,
    approval?: ApprovalToken,
  ): Promise<GateExecutionResult<TResult>> {
    const inputSha256 = sha256Hex(canonicalJson(intent.input));
    const impact = intent.estimatedFinancialImpactUsd ?? 0;
    const timestamp = this.now().toISOString();

    if (intent.kind === 'read') {
      const result = await executor(intent.input);
      const proposal = this.recorder.append({
        timestamp,
        phase: this.phase,
        correlationId: intent.correlationId,
        entityId: intent.entityId,
        agentId: intent.agentId,
        toolName: intent.toolName,
        kind: intent.kind,
        inputSha256,
        confidence: intent.confidence,
        rationale: intent.rationale,
        estimatedFinancialImpactUsd: impact,
        decision: 'EXECUTED_READ',
      });
      return { allowed: true, executedLive: true, decision: 'EXECUTED_READ', proposal, result };
    }

    if (this.phase === 'READ_ONLY_OBSERVE') {
      const proposal = this.recorder.append({
        timestamp,
        phase: this.phase,
        correlationId: intent.correlationId,
        entityId: intent.entityId,
        agentId: intent.agentId,
        toolName: intent.toolName,
        kind: intent.kind,
        inputSha256,
        confidence: intent.confidence,
        rationale: intent.rationale,
        estimatedFinancialImpactUsd: impact,
        decision: 'BLOCKED_READ_ONLY',
      });
      return {
        allowed: false,
        executedLive: false,
        decision: 'BLOCKED_READ_ONLY',
        proposal,
        reason: `Tool "${intent.toolName}" (${intent.kind}) blocked during READ_ONLY_OBSERVE phase`,
      };
    }

    if (this.phase === 'SHADOW_DRY_RUN') {
      const proposal = this.recorder.append({
        timestamp,
        phase: this.phase,
        correlationId: intent.correlationId,
        entityId: intent.entityId,
        agentId: intent.agentId,
        toolName: intent.toolName,
        kind: intent.kind,
        inputSha256,
        confidence: intent.confidence,
        rationale: intent.rationale,
        estimatedFinancialImpactUsd: impact,
        decision: 'SHADOW_LOGGED',
      });
      return {
        allowed: true,
        executedLive: false,
        decision: 'SHADOW_LOGGED',
        proposal,
        reason: 'Dry-run shadow proposal logged without downstream ERP/CRM mutation',
      };
    }

    // HUMAN_APPROVED_EXECUTION: enforce fail-closed named Slack/Teams HMAC verification for writes
    if (intent.kind === 'propose') {
      const result = await executor(intent.input);
      const proposal = this.recorder.append({
        timestamp,
        phase: this.phase,
        correlationId: intent.correlationId,
        entityId: intent.entityId,
        agentId: intent.agentId,
        toolName: intent.toolName,
        kind: intent.kind,
        inputSha256,
        confidence: intent.confidence,
        rationale: intent.rationale,
        estimatedFinancialImpactUsd: impact,
        decision: 'SHADOW_LOGGED',
      });
      return { allowed: true, executedLive: true, decision: 'SHADOW_LOGGED', proposal, result };
    }

    if (!this.approvalVerifier) {
      const proposal = this.recorder.append({
        timestamp,
        phase: this.phase,
        correlationId: intent.correlationId,
        entityId: intent.entityId,
        agentId: intent.agentId,
        toolName: intent.toolName,
        kind: intent.kind,
        inputSha256,
        confidence: intent.confidence,
        rationale: intent.rationale,
        estimatedFinancialImpactUsd: impact,
        decision: 'DENIED_APPROVAL',
      });
      return {
        allowed: false,
        executedLive: false,
        decision: 'DENIED_APPROVAL',
        proposal,
        reason: 'Approval verifier not configured (fail-closed)',
      };
    }

    const check = this.approvalVerifier.verify(
      approval,
      {
        agentId: intent.agentId,
        toolName: intent.toolName,
        inputSha256,
        idempotencyKey: intent.idempotencyKey,
      },
      Math.floor(this.now().getTime() / 1000),
    );
    if (!check.valid) {
      const proposal = this.recorder.append({
        timestamp,
        phase: this.phase,
        correlationId: intent.correlationId,
        entityId: intent.entityId,
        agentId: intent.agentId,
        toolName: intent.toolName,
        kind: intent.kind,
        inputSha256,
        confidence: intent.confidence,
        rationale: intent.rationale,
        estimatedFinancialImpactUsd: impact,
        decision: 'DENIED_APPROVAL',
      });
      return {
        allowed: false,
        executedLive: false,
        decision: 'DENIED_APPROVAL',
        proposal,
        reason: check.reason,
      };
    }

    const result = await executor(intent.input);
    const proposal = this.recorder.append({
      timestamp,
      phase: this.phase,
      correlationId: intent.correlationId,
      entityId: intent.entityId,
      agentId: intent.agentId,
      toolName: intent.toolName,
      kind: intent.kind,
      inputSha256,
      confidence: intent.confidence,
      rationale: intent.rationale,
      estimatedFinancialImpactUsd: impact,
      decision: 'EXECUTED_APPROVED_WRITE',
      approvedBy: approval?.approverId,
    });
    return { allowed: true, executedLive: true, decision: 'EXECUTED_APPROVED_WRITE', proposal, result };
  }

  /** Convenience adapter compatible with LangGraph / MCP tool callbacks. */
  wrapTool<TInput = Record<string, unknown>, TResult = unknown>(
    toolName: string,
    kind: ToolIntent['kind'],
    executor: (input: TInput) => Promise<TResult> | TResult,
  ) {
    return async (
      params: Omit<ToolIntent<TInput>, 'toolName' | 'kind'>,
      approval?: ApprovalToken,
    ): Promise<GateExecutionResult<TResult>> => {
      return this.execute({ ...params, toolName, kind }, executor, approval);
    };
  }
}
