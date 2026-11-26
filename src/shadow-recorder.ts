import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ShadowProposal } from './types.js';

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

function computeEntryHash(proposalWithoutHash: Omit<ShadowProposal, 'entryHash'>): string {
  return sha256Hex(canonicalJson(proposalWithoutHash));
}

export function verifyShadowChain(entries: readonly ShadowProposal[]): { valid: boolean; brokenAtSeq?: number } {
  let expectedPrev = 'GENESIS';
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry.seq !== i + 1 || entry.prevHash !== expectedPrev) {
      return { valid: false, brokenAtSeq: entry.seq };
    }
    const { entryHash, ...rest } = entry;
    if (computeEntryHash(rest) !== entryHash) {
      return { valid: false, brokenAtSeq: entry.seq };
    }
    expectedPrev = entryHash;
  }
  return { valid: true };
}

/**
 * Append-only SHA-256 hash-chained recorder storing shadow proposals in memory
 * and optionally mirroring to a local JSONL audit file.
 */
export class ShadowRecorder {
  private readonly entries: ShadowProposal[] = [];
  private readonly jsonlPath?: string;

  constructor(options?: { jsonlPath?: string }) {
    this.jsonlPath = options?.jsonlPath;
    if (this.jsonlPath) {
      fs.mkdirSync(path.dirname(path.resolve(this.jsonlPath)), { recursive: true });
    }
  }

  append(record: Omit<ShadowProposal, 'seq' | 'prevHash' | 'entryHash'>): ShadowProposal {
    const seq = this.entries.length + 1;
    const prevHash = this.entries.length > 0 ? this.entries[this.entries.length - 1].entryHash : 'GENESIS';
    const base: Omit<ShadowProposal, 'entryHash'> = {
      ...record,
      seq,
      prevHash,
    };
    const entry: ShadowProposal = {
      ...base,
      entryHash: computeEntryHash(base),
    };
    this.entries.push(entry);
    if (this.jsonlPath) {
      fs.appendFileSync(this.jsonlPath, `${JSON.stringify(entry)}\n`, 'utf8');
    }
    return entry;
  }

  list(): ShadowProposal[] {
    return [...this.entries];
  }

  getShadowProposals(): ShadowProposal[] {
    return this.entries.filter((e) => e.decision === 'SHADOW_LOGGED');
  }
}
