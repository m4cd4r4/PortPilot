// Types for crash-core.mjs, so register.tsx type-checks against it.
import type { Config, Listeners, Runtime } from './guard-core.mjs'

export type Crash = {
  key: string
  id: string
  name: string
  port: number | null
  exitCode: number | null
  at: number | null
  errorTail: string | null
  command: string | null
  cwd: string | null
  /** The session that started the dead run (sessionCrashes only). */
  sessionId?: string
}

export const TAIL_CHARS: number
export function logFileName(appId: string): string
export function sessionCrashes(config: Config | null, runtime: Runtime | null, listeners: Listeners, sessionId: string, now?: number): Crash[]
export function crashHeadline(crash: Crash): string
export function lastLine(tail: string | null | undefined): string
export function tailLines(tail: string | null | undefined, n?: number): string[]
export function fixPrompt(crash: Crash, tail: string | null | undefined): string
export function appCrash(config: Config | null, runtime: Runtime | null, listeners: Listeners, appId: string, now?: number): Crash | null
export const NOTE_LINES: number
export function crashNote(crash: Pick<Crash, 'id'> & Partial<Crash>, tailText: string | null | undefined, opts?: { lines?: number }): string
export function createCrashTeller(): {
  take(sessionId: string | null | undefined, channel: 'tool' | 'prompt', crashes: Crash[]): Crash[]
  mark(sessionId: string | null | undefined, key: string): void
}
export const HEARTBEAT_MS: number
export function sessionFileName(sessionId: string): string
export function heartbeat(sessionId: string, cwd: string | null | undefined, now: number): string
export function pendingRequests(inboxText: string | null | undefined, cursor: number): { requests: { appId: string, at: number }[], cursor: number }
