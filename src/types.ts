export type AgencyPhase =
  | 'READ_ONLY_OBSERVE'
  | 'SHADOW_DRY_RUN'
  | 'HUMAN_APPROVED_EXECUTION';

export type ToolOperationKind = 'read' | 'propose' | 'write';

export interface ToolIntent<TInput = Record<string, unknown>> {
  correlationId: string;
  entityId: string;
  agentId: string;
  toolName: string;
  kind: ToolOperationKind;
  input: TInput;
  confidence: number;
  rationale: string;
  estimatedFinancialImpactUsd?: number;
  idempotencyKey?: string;
}

export interface ApprovalToken {
  channel: 'slack' | 'teams';
  approverId: string;
  timestampSec: number;
  idempotencyKey: string;
  signature: string;
  rawBody: string;
}

export interface ShadowProposal {
  seq: number;
  timestamp: string;
  phase: AgencyPhase;
  correlationId: string;
  entityId: string;
  agentId: string;
  toolName: string;
  kind: ToolOperationKind;
  inputSha256: string;
  confidence: number;
  rationale: string;
  estimatedFinancialImpactUsd: number;
  decision: 'EXECUTED_READ' | 'BLOCKED_READ_ONLY' | 'SHADOW_LOGGED' | 'EXECUTED_APPROVED_WRITE' | 'DENIED_APPROVAL';
  approvedBy?: string;
  prevHash: string;
  entryHash: string;
}

export interface HumanBaselineAction {
  correlationId: string;
  entityId: string;
  toolName: string;
  inputSha256: string;
  financialImpactUsd: number;
  isException?: boolean;
}

export interface PromotionThresholds {
  minSamples: number;
  minMatchRate: number;
  maxFalsePositiveWrites: number;
  maxMissedExceptions: number;
  maxFinancialDeltaUsd: number;
}

export interface EvaluationMetrics {
  totalEvaluated: number;
  exactMatchCount: number;
  actionMatchRate: number;
  falsePositiveWrites: number;
  missedExceptions: number;
  maxFinancialDeltaUsd: number;
  readyForLevel3Promotion: boolean;
  blockingReasons: string[];
}

export interface GateExecutionResult<TResult = unknown> {
  allowed: boolean;
  executedLive: boolean;
  decision: ShadowProposal['decision'];
  proposal: ShadowProposal;
  result?: TResult;
  reason?: string;
}
