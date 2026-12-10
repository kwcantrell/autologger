// How a variant configures the documents module: its host (host.ts) and fetch settings. Call
// configureDocuments once at startup, before any op runs or any job uses the module.

import { DEFAULT_EXTRACT_LIMITS, type ExtractLimits } from './extract.ts';
import { DEFAULT_EXTRACT_MEMORY_MB, DEFAULT_EXTRACT_TIMEOUT_MS } from './extractRun.ts';
import type { DocumentsHost } from './host.ts';
import { DEFAULT_MAX_BYTES, DEFAULT_TIMEOUT_MS, DEFAULT_USER_AGENT, type Resolver } from './net.ts';

export interface DocumentsSettings {
  /** Sent on every request, and matched against robots.txt groups. */
  userAgent: string;
  maxBytes: number;
  timeoutMs: number;
  maxRedirects: number;
  /** Feed items turned into documents per poll. */
  maxItemsPerPoll: number;
  /** Extraction caps (input size, nesting, pages, output) and the worker thread's budget. */
  extractLimits: ExtractLimits;
  extractTimeoutMs: number;
  extractMemoryMb: number;
  /** Minimum gap between requests to the arXiv API, across all spaces and workers. */
  arxivApiIntervalMs: number;
  /** Tests only: a fake DNS resolver and address rule (the loopback fixture server). */
  resolver?: Resolver;
  allowAddress?: (address: string) => boolean;
}

export const DEFAULT_SETTINGS: DocumentsSettings = {
  userAgent: DEFAULT_USER_AGENT,
  maxBytes: DEFAULT_MAX_BYTES,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  maxRedirects: 5,
  maxItemsPerPoll: 50,
  extractLimits: DEFAULT_EXTRACT_LIMITS,
  extractTimeoutMs: DEFAULT_EXTRACT_TIMEOUT_MS,
  extractMemoryMb: DEFAULT_EXTRACT_MEMORY_MB,
  arxivApiIntervalMs: 3_000,
};

let current: DocumentsHost | null = null;
let settings: () => DocumentsSettings = () => DEFAULT_SETTINGS;

/** Wire the documents module to a variant. */
export function configureDocuments(
  host: DocumentsHost,
  getSettings?: () => Partial<DocumentsSettings>,
): void {
  current = host;
  if (getSettings) settings = () => ({ ...DEFAULT_SETTINGS, ...getSettings() });
}

/** The variant's host (throws when the module was not configured). */
export function documentsHost(): DocumentsHost {
  if (!current) throw new Error('documents module used before configureDocuments()');
  return current;
}

export const documentsSettings = (): DocumentsSettings => settings();
