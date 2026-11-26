import type { EvaluationMetrics, HumanBaselineAction, PromotionThresholds, ShadowProposal } from './types.js';

export const DEFAULT_PROMOTION_THRESHOLDS: PromotionThresholds = {
  minSamples: 20,
  minMatchRate: 0.95,
  maxFalsePositiveWrites: 0,
  maxMissedExceptions: 1,
  maxFinancialDeltaUsd: 0,
};

/**
 * Compares Shadow-Mode agent proposals against historical human operator actions
 * to produce empirical accuracy proof before promoting a workflow to Level 3.
 */
export function evaluateShadowAccuracy(
  proposals: readonly ShadowProposal[],
  baselines: readonly HumanBaselineAction[],
  thresholds: PromotionThresholds = DEFAULT_PROMOTION_THRESHOLDS,
): EvaluationMetrics {
  const proposalByCorr = new Map<string, ShadowProposal>();
  for (const p of proposals) {
    proposalByCorr.set(p.correlationId, p);
  }

  const baselineByCorr = new Map<string, HumanBaselineAction>();
  for (const b of baselines) {
    baselineByCorr.set(b.correlationId, b);
  }

  let exactMatchCount = 0;
  let falsePositiveWrites = 0;
  let missedExceptions = 0;
  let maxFinancialDeltaUsd = 0;

  for (const [corrId, baseline] of baselineByCorr) {
    const proposal = proposalByCorr.get(corrId);
    if (!proposal) {
      if (baseline.isException) {
        missedExceptions += 1;
      }
      continue;
    }

    const toolMatches = proposal.toolName === baseline.toolName;
    const argsMatch = proposal.inputSha256 === baseline.inputSha256;
    const delta = Math.abs(proposal.estimatedFinancialImpactUsd - baseline.financialImpactUsd);
    if (delta > maxFinancialDeltaUsd) {
      maxFinancialDeltaUsd = delta;
    }

    if (toolMatches && argsMatch) {
      exactMatchCount += 1;
    } else if (baseline.isException && proposal.toolName !== baseline.toolName) {
      missedExceptions += 1;
    } else {
      falsePositiveWrites += 1;
    }
  }

  for (const [corrId, proposal] of proposalByCorr) {
    if (!baselineByCorr.has(corrId) && proposal.kind === 'write') {
      falsePositiveWrites += 1;
      if (proposal.estimatedFinancialImpactUsd > maxFinancialDeltaUsd) {
        maxFinancialDeltaUsd = proposal.estimatedFinancialImpactUsd;
      }
    }
  }

  const totalEvaluated = baselineByCorr.size;
  const actionMatchRate = totalEvaluated === 0 ? 0 : Number((exactMatchCount / totalEvaluated).toFixed(4));

  const blockingReasons: string[] = [];
  if (totalEvaluated < thresholds.minSamples) {
    blockingReasons.push(`Sample count ${totalEvaluated} below required minimum ${thresholds.minSamples}`);
  }
  if (actionMatchRate < thresholds.minMatchRate) {
    blockingReasons.push(`Match rate ${(actionMatchRate * 100).toFixed(1)}% below ${(thresholds.minMatchRate * 100).toFixed(1)}%`);
  }
  if (falsePositiveWrites > thresholds.maxFalsePositiveWrites) {
    blockingReasons.push(`False-positive writes (${falsePositiveWrites}) exceed cap (${thresholds.maxFalsePositiveWrites})`);
  }
  if (missedExceptions > thresholds.maxMissedExceptions) {
    blockingReasons.push(`Missed exceptions (${missedExceptions}) exceed cap (${thresholds.maxMissedExceptions})`);
  }
  if (maxFinancialDeltaUsd > thresholds.maxFinancialDeltaUsd) {
    blockingReasons.push(`Max financial delta ($${maxFinancialDeltaUsd.toFixed(2)}) exceeds cap ($${thresholds.maxFinancialDeltaUsd.toFixed(2)})`);
  }

  return {
    totalEvaluated,
    exactMatchCount,
    actionMatchRate,
    falsePositiveWrites,
    missedExceptions,
    maxFinancialDeltaUsd,
    readyForLevel3Promotion: blockingReasons.length === 0,
    blockingReasons,
  };
}

export function renderPromotionReport(workflowName: string, metrics: EvaluationMetrics): string {
  const status = metrics.readyForLevel3Promotion
    ? 'APPROVED FOR LEVEL 3 HUMAN-GATED PROMOTION'
    : 'HOLD IN SHADOW MODE (PROMOTION BLOCKED)';
  return [
    `# Shadow-Mode Promotion Report — ${workflowName}`,
    '',
    `- **Status:** ${status}`,
    `- **Samples Evaluated (N):** ${metrics.totalEvaluated}`,
    `- **Exact Action & Argument Matches:** ${metrics.exactMatchCount}/${metrics.totalEvaluated} (${(metrics.actionMatchRate * 100).toFixed(1)}%)`,
    `- **False-Positive Write Proposals:** ${metrics.falsePositiveWrites}`,
    `- **Missed Exceptions:** ${metrics.missedExceptions}`,
    `- **Max Financial Delta:** $${metrics.maxFinancialDeltaUsd.toFixed(2)}`,
    ...(metrics.blockingReasons.length > 0
      ? ['', '## Blocking Reasons', ...metrics.blockingReasons.map((r) => `- ${r}`)]
      : []),
  ].join('\n');
}
