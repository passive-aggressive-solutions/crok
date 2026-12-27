export const FILE_INFECTED: string;
export const SCANNER_UNAVAILABLE: string;
export const SCAN_TIMED_OUT: string;
export const SCANNER_TRY_AGAIN: string;
export const NOT_SET: string;
export const UP: string;
export const DOWN: string;
export const PLAIN_HTTP: string;
export const CA_UNREADABLE: string;

export type ScanRow = { result: "clean" | "infected" | "unavailable"; detail: string; code?: string };

export function scannerHeaders(env: NodeJS.ProcessEnv, scannerUrl: string): Record<string, string>;
export function postMultipartBytes(opts: {
  url: string;
  headers: Record<string, string>;
  ca?: string;
  filename: string;
  bytes: Uint8Array;
  deadlineMs?: number;
}): Promise<{ status: number; body: string }>;
export function postMultipartFile(opts: {
  url: string;
  headers: Record<string, string>;
  ca?: string;
  filename: string;
  filePath: string;
  deadlineMs?: number;
}): Promise<{ status: number; body: string }>;
export function probeScanner(env?: NodeJS.ProcessEnv, timeoutMs?: number): Promise<{ ok: boolean; detail: string }>;
export function gatewayFileDeadline(bytes: number, env?: NodeJS.ProcessEnv): number;
export function scanClientFailure(err: unknown): { result: "unavailable"; detail: string; code?: string };
export function scanGatewayBytes(
  bytes: Uint8Array,
  filename: string,
  env?: NodeJS.ProcessEnv,
  deadlineMs?: number,
): Promise<{ result: "clean" | "infected" | "unavailable"; detail: string; code?: string }>;
export function scanGatewayFile(
  filePath: string,
  env?: NodeJS.ProcessEnv,
  deadlineMs?: number,
): Promise<{ result: "clean" | "infected" | "unavailable"; detail: string }>;
export function scanGatewaySpool(
  source: AsyncIterable<Uint8Array>,
  filename?: string,
  env?: NodeJS.ProcessEnv,
  deadlineMs?: number,
): Promise<{ result: "clean" | "infected" | "unavailable"; detail: string }>;
export function scanGatewayStream(
  source: AsyncIterable<Uint8Array>,
  filename: string,
  byteLength: number,
  env?: NodeJS.ProcessEnv,
  deadlineMs?: number,
): Promise<{ result: "clean" | "infected" | "unavailable"; detail: string }>;
