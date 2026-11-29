export const SESSION_IDLE_MS = 30 * 60 * 1000;
export const SESSION_MAX_MS = 12 * 60 * 60 * 1000;

export interface SessionStatus {
  idleExpiresAt: number;
  expiresAt: number;
  serverNow: number;
}
