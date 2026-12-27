export const REQUIRED_UPDATER_PLATFORMS: readonly string[];

export interface LatestJsonAssetInput {
  name: string;
  browser_download_url: string;
  url?: string;
}

export interface LatestJsonPlatformEntry {
  signature: string;
  url: string;
}

export interface LatestJsonManifest {
  version: string;
  notes: string;
  pub_date: string;
  platforms: Record<string, LatestJsonPlatformEntry>;
}

export interface MinisignVerificationResult {
  valid: true;
  algorithm: 'ED' | 'Ed';
  keyIdHex: string;
  trustedComment: string;
}

export function extractUpdaterNotesFromMarkdown(markdown: string): string;

export function verifyMinisignSignature(input: {
  signatureText: string;
  expectedPubkeyBase64: string;
  expectedVersion?: string;
}): MinisignVerificationResult;

export function buildLatestJsonManifest(input: {
  version: string;
  tag?: string;
  notes?: string;
  pubDate?: string;
  assets: LatestJsonAssetInput[];
  signaturesByName: Record<string, string> | Map<string, string>;
  repo?: string;
  expectedPubkey?: string;
}): LatestJsonManifest;
