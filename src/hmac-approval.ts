import { createHmac, timingSafeEqual } from 'node:crypto';
import type { ApprovalToken } from './types.js';

export interface VerificationResult {
  valid: boolean;
  reason?: string;
}

export interface HmacVerifierConfig {
  slackSigningSecret?: string;
  teamsSigningSecretBase64?: string;
  maxAgeSeconds?: number;
}

const GENERIC_APPROVER_IDS = new Set([
  'admin',
  'administrator',
  'system',
  'finance-team',
  'ops-team',
  'secops-team',
  'approvers',
  'bot',
]);

/**
 * Enforces named individual approvers (`usr_*`) rather than shared aliases,
 * verifies Slack v0 or Teams HMAC-SHA256 signatures, and blocks replay reuse.
 */
export class NamedHmacApprovalVerifier {
  private readonly usedKeys = new Set<string>();
  private readonly maxAgeSec: number;

  constructor(private readonly config: HmacVerifierConfig) {
    this.maxAgeSec = config.maxAgeSeconds ?? 300;
  }

  verify(
    token: ApprovalToken | undefined,
    expected: { agentId: string; toolName: string; inputSha256: string; idempotencyKey?: string },
    nowSec = Math.floor(Date.now() / 1000),
  ): VerificationResult {
    if (!token) {
      return { valid: false, reason: 'Missing required human approval token' };
    }
    if (!token.approverId || !/^usr_[a-zA-Z0-9_-]{3,}$/.test(token.approverId) || GENERIC_APPROVER_IDS.has(token.approverId.toLowerCase())) {
      return { valid: false, reason: 'Approver must be a named individual ID matching usr_*' };
    }
    if (!expected.idempotencyKey || token.idempotencyKey !== expected.idempotencyKey) {
      return { valid: false, reason: 'Approval idempotencyKey mismatch or missing' };
    }
    if (this.usedKeys.has(token.idempotencyKey)) {
      return { valid: false, reason: `Replay blocked: idempotencyKey "${token.idempotencyKey}" already consumed` };
    }
    if (Math.abs(nowSec - token.timestampSec) > this.maxAgeSec) {
      return { valid: false, reason: 'Approval token expired' };
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(token.rawBody) as Record<string, unknown>;
    } catch {
      return { valid: false, reason: 'Malformed JSON in approval rawBody' };
    }
    if (
      payload.agentId !== expected.agentId ||
      payload.toolName !== expected.toolName ||
      payload.inputSha256 !== expected.inputSha256 ||
      payload.idempotencyKey !== expected.idempotencyKey ||
      payload.approverId !== token.approverId
    ) {
      return { valid: false, reason: 'Approval payload binding mismatch' };
    }

    if (token.channel === 'slack') {
      if (!this.config.slackSigningSecret) {
        return { valid: false, reason: 'Slack signing secret not configured' };
      }
      const sigBase = `v0:${token.timestampSec}:${token.rawBody}`;
      const expectedSig = `v0=${createHmac('sha256', this.config.slackSigningSecret).update(sigBase).digest('hex')}`;
      if (!constantTimeEquals(token.signature, expectedSig)) {
        return { valid: false, reason: 'Invalid Slack HMAC-SHA256 signature' };
      }
    } else if (token.channel === 'teams') {
      if (!this.config.teamsSigningSecretBase64) {
        return { valid: false, reason: 'Teams signing secret not configured' };
      }
      const keyBuf = Buffer.from(this.config.teamsSigningSecretBase64, 'base64');
      const expectedSig = `HMAC ${createHmac('sha256', keyBuf).update(token.rawBody, 'utf8').digest('base64')}`;
      if (!constantTimeEquals(token.signature, expectedSig)) {
        return { valid: false, reason: 'Invalid Teams HMAC-SHA256 signature' };
      }
    } else {
      return { valid: false, reason: 'Unsupported approval channel' };
    }

    this.usedKeys.add(token.idempotencyKey);
    return { valid: true };
  }
}

export function signSlackApproval(
  secret: string,
  payload: { agentId: string; toolName: string; inputSha256: string; idempotencyKey: string; approverId: string },
  timestampSec = Math.floor(Date.now() / 1000),
): ApprovalToken {
  const rawBody = JSON.stringify(payload);
  const signature = `v0=${createHmac('sha256', secret).update(`v0:${timestampSec}:${rawBody}`).digest('hex')}`;
  return {
    channel: 'slack',
    approverId: payload.approverId,
    timestampSec,
    idempotencyKey: payload.idempotencyKey,
    signature,
    rawBody,
  };
}

export function signTeamsApproval(
  secretBase64: string,
  payload: { agentId: string; toolName: string; inputSha256: string; idempotencyKey: string; approverId: string },
  timestampSec = Math.floor(Date.now() / 1000),
): ApprovalToken {
  const rawBody = JSON.stringify(payload);
  const keyBuf = Buffer.from(secretBase64, 'base64');
  const signature = `HMAC ${createHmac('sha256', keyBuf).update(rawBody, 'utf8').digest('base64')}`;
  return {
    channel: 'teams',
    approverId: payload.approverId,
    timestampSec,
    idempotencyKey: payload.idempotencyKey,
    signature,
    rawBody,
  };
}

function constantTimeEquals(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, 'utf8');
  const bBuf = Buffer.from(b, 'utf8');
  return aBuf.length === bBuf.length && timingSafeEqual(aBuf, bBuf);
}
