export const FILE_INFECTED: string;
export const SCANNER_UNAVAILABLE: string;
export const SCAN_TOO_LARGE: string;
export const NOT_SET: string;
export const BAD_SOCKET: string;
export const TCP_REFUSAL: string;
export const DOWN: string;
export const UP: string;

export type ClamdEndpoint = { kind: "socket"; path: string } | { kind: "bad"; reason: string } | null;

export type ScanRow = { result: "clean" | "infected" | "unavailable"; detail: string };

export function clamdEndpoint(env: NodeJS.ProcessEnv): ClamdEndpoint;
export function probeClamd(env?: NodeJS.ProcessEnv, timeoutMs?: number): Promise<{ ok: boolean; detail: string }>;
export function scanBuffer(bytes: Uint8Array, env?: NodeJS.ProcessEnv, timeoutMs?: number): Promise<ScanRow>;
export function scanFile(filePath: string, env?: NodeJS.ProcessEnv, timeoutMs?: number): Promise<ScanRow>;
export function scanIterable(source: AsyncIterable<Uint8Array>, env?: NodeJS.ProcessEnv, timeoutMs?: number): Promise<ScanRow>;
export function timeoutFor(bytes: number): number;
