import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
  type AuthenticatorTransport,
} from "@simplewebauthn/server";
import {
  SESSION_IDLE_MS,
  SESSION_MAX_MS,
  type SessionStatus,
} from "../shared/session";
export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  APP_ORIGIN: string;
}
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export const json = (
  value: unknown,
  status = 200,
  headers: Record<string, string> = {},
) =>
  new Response(JSON.stringify(value), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...headers,
    },
  });
export const randomSecret = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
export async function digest(value: string): Promise<string> {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
    ),
    (n) => n.toString(16).padStart(2, "0"),
  ).join("");
}
export function cookie(request: Request, name: string): string | undefined {
  return request.headers
    .get("Cookie")
    ?.split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}
function setCookie(env: Env, name: string, value: string, maxAge: number) {
  return `${name}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${env.APP_ORIGIN.startsWith("https:") ? "; Secure" : ""}`;
}
export async function body(request: Request): Promise<Record<string, unknown>> {
  if (!request.headers.get("Content-Type")?.includes("application/json"))
    throw new HttpError(415, "JSON content type required.");
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, "JSON body required.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 20000) {
      await reader.cancel();
      throw new HttpError(413, "Request is too large.");
    }
    chunks.push(value);
  }
  try {
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const c of chunks) {
      bytes.set(c, offset);
      offset += c.length;
    }
    const value = JSON.parse(new TextDecoder().decode(bytes));
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error();
    return value;
  } catch {
    throw new HttpError(400, "Invalid JSON object.");
  }
}
export interface User {
  id: string;
  label: string;
}
function sessionStatus(
  row: { expires_at: number; last_active_at: number },
  now: number,
): SessionStatus {
  return {
    idleExpiresAt: Math.min(
      row.last_active_at + SESSION_IDLE_MS,
      row.expires_at,
    ),
    expiresAt: row.expires_at,
    serverNow: now,
  };
}
export async function requireSession(
  request: Request,
  env: Env,
): Promise<{ user: User; session: SessionStatus }> {
  const secret = cookie(request, "expense_session");
  if (!secret) throw new HttpError(401, "Unlock with your passkey.");
  const now = Date.now();
  const row = await env.DB.prepare(
    "SELECT u.id,u.label,s.expires_at,s.last_active_at FROM sessions s JOIN users u ON u.id=s.owner_id WHERE s.hash=? AND s.expires_at>? AND s.last_active_at>?",
  )
    .bind(await digest(secret), now, now - SESSION_IDLE_MS)
    .first<User & { expires_at: number; last_active_at: number }>();
  if (!row)
    throw new HttpError(401, "Session expired. Unlock with your passkey.");
  return {
    user: { id: row.id, label: row.label },
    session: sessionStatus(row, now),
  };
}
async function recordActivity(
  request: Request,
  env: Env,
): Promise<SessionStatus> {
  sameOrigin(request, env);
  const secret = cookie(request, "expense_session");
  if (!secret) throw new HttpError(401, "Unlock with your passkey.");
  const now = Date.now();
  // Check and extend atomically: a late activity request cannot revive an
  // expired session or move its absolute expiry. Only this endpoint renews idle time.
  const row = await env.DB.prepare(
    "UPDATE sessions SET last_active_at=MAX(last_active_at,?) WHERE hash=? AND expires_at>? AND last_active_at>? RETURNING expires_at,last_active_at",
  )
    .bind(now, await digest(secret), now, now - SESSION_IDLE_MS)
    .first<{ expires_at: number; last_active_at: number }>();
  if (!row)
    throw new HttpError(401, "Session expired. Unlock with your passkey.");
  return sessionStatus(row, now);
}
export function sameOrigin(request: Request, env: Env) {
  if (request.headers.get("Origin") !== env.APP_ORIGIN)
    throw new HttpError(403, "Same-origin request required.");
}
async function makeChallenge(
  env: Env,
  kind: string,
  challenge: string,
  ownerId: string | null,
  inviteHash: string | null,
) {
  const id = randomSecret();
  await env.DB.prepare(
    "INSERT INTO challenges(id,owner_id,kind,challenge,expires_at,invite_hash) VALUES(?,?,?,?,?,?)",
  )
    .bind(id, ownerId, kind, challenge, Date.now() + 300000, inviteHash)
    .run();
  return id;
}
async function takeChallenge(request: Request, env: Env, kind: string) {
  const id = cookie(request, "expense_challenge");
  if (!id) throw new HttpError(400, "Start passkey verification again.");
  const challenge = await env.DB.prepare(
    "DELETE FROM challenges WHERE id=? AND kind=? AND expires_at>? RETURNING *",
  )
    .bind(id, kind, Date.now())
    .first<{
      owner_id: string;
      challenge: string;
      invite_hash: string | null;
    }>();
  if (!challenge)
    throw new HttpError(400, "Passkey challenge expired or already used.");
  return challenge;
}
export async function newSession(env: Env, ownerId: string) {
  const secret = randomSecret();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO sessions(hash,owner_id,expires_at,last_active_at) VALUES(?,?,?,?)",
  )
    .bind(await digest(secret), ownerId, now + SESSION_MAX_MS, now)
    .run();
  return setCookie(env, "expense_session", secret, 12 * 3600);
}
const fromBase64 = (s: string) =>
  Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

export async function authRoute(
  request: Request,
  env: Env,
  path: string,
): Promise<Response | null> {
  const rpID = new URL(env.APP_ORIGIN).hostname;
  if (path === "/api/session/activity" && request.method === "POST")
    return json({ session: await recordActivity(request, env) });
  if (path === "/api/auth/me" && request.method === "GET")
    return json(await requireSession(request, env));
  if (!path.startsWith("/api/auth/") || request.method !== "POST") return null;
  sameOrigin(request, env);
  if (path === "/api/auth/logout") {
    const session = cookie(request, "expense_session");
    if (session)
      await env.DB.prepare("DELETE FROM sessions WHERE hash=?")
        .bind(await digest(session))
        .run();
    return json({ ok: true }, 200, {
      "Set-Cookie": setCookie(env, "expense_session", "", 0),
    });
  }
  const input = await body(request);
  if (path === "/api/auth/register/options") {
    if (typeof input.invite !== "string" || input.invite.length !== 64)
      throw new HttpError(400, "Use your one-time invitation.");
    const inviteHash = await digest(input.invite);
    const invite = await env.DB.prepare(
      "SELECT u.id,u.label FROM invites i JOIN users u ON u.id=i.owner_id WHERE i.hash=? AND i.used_at IS NULL AND i.expires_at>?",
    )
      .bind(inviteHash, Date.now())
      .first<User>();
    if (!invite)
      throw new HttpError(403, "Invitation expired or already used.");
    const options = await generateRegistrationOptions({
      rpName: "Together · Expenses",
      rpID,
      userName: invite.id,
      userDisplayName: invite.label,
      userID: new TextEncoder().encode(invite.id),
      attestationType: "none",
      authenticatorSelection: {
        residentKey: "required",
        userVerification: "required",
      },
    });
    const id = await makeChallenge(
      env,
      "register",
      options.challenge,
      invite.id,
      inviteHash,
    );
    return json(options, 200, {
      "Set-Cookie": setCookie(env, "expense_challenge", id, 300),
    });
  }
  if (path === "/api/auth/register/verify") {
    const challenge = await takeChallenge(request, env, "register");
    let result;
    try {
      result = await verifyRegistrationResponse({
        response: input.response as never,
        expectedChallenge: challenge.challenge,
        expectedOrigin: env.APP_ORIGIN,
        expectedRPID: rpID,
        requireUserVerification: true,
      });
    } catch {
      throw new HttpError(400, "Passkey registration could not be verified.");
    }
    if (!result.verified || !result.registrationInfo)
      throw new HttpError(400, "Passkey registration failed.");
    const credential = result.registrationInfo.credential;
    // Consume the invitation and conditionally insert the key in one atomic batch.
    const changes = await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO passkeys(id,owner_id,public_key,counter,transports) SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM invites WHERE hash=? AND used_at IS NULL AND expires_at>?)",
      ).bind(
        credential.id,
        challenge.owner_id,
        toBase64(credential.publicKey),
        credential.counter,
        JSON.stringify(credential.transports ?? []),
        challenge.invite_hash,
        Date.now(),
      ),
      env.DB.prepare(
        "UPDATE invites SET used_at=? WHERE hash=? AND used_at IS NULL",
      ).bind(Date.now(), challenge.invite_hash),
    ]);
    if (changes[0].meta.changes !== 1)
      throw new HttpError(403, "Invitation already used.");
    return json({ ok: true }, 200, {
      "Set-Cookie": await newSession(env, challenge.owner_id),
    });
  }
  if (path === "/api/auth/login/options") {
    const options = await generateAuthenticationOptions({
      rpID,
      userVerification: "required",
    });
    const id = await makeChallenge(env, "login", options.challenge, null, null);
    return json(options, 200, {
      "Set-Cookie": setCookie(env, "expense_challenge", id, 300),
    });
  }
  if (path === "/api/auth/login/verify") {
    const challenge = await takeChallenge(request, env, "login");
    const response = input.response as { id?: string };
    if (!response || typeof response.id !== "string")
      throw new HttpError(400, "Invalid passkey response.");
    const key = await env.DB.prepare("SELECT * FROM passkeys WHERE id=?")
      .bind(response.id)
      .first<{
        id: string;
        owner_id: string;
        public_key: string;
        counter: number;
        transports: string;
      }>();
    if (!key) throw new HttpError(403, "Unknown passkey.");
    let result;
    try {
      result = await verifyAuthenticationResponse({
        response: response as never,
        expectedChallenge: challenge.challenge,
        expectedOrigin: env.APP_ORIGIN,
        expectedRPID: rpID,
        requireUserVerification: true,
        credential: {
          id: key.id,
          publicKey: fromBase64(key.public_key),
          counter: key.counter,
          transports: JSON.parse(key.transports) as AuthenticatorTransport[],
        },
      });
    } catch {
      throw new HttpError(400, "Passkey verification failed.");
    }
    if (!result.verified)
      throw new HttpError(403, "Passkey verification failed.");
    await env.DB.prepare("UPDATE passkeys SET counter=? WHERE id=?")
      .bind(result.authenticationInfo.newCounter, key.id)
      .run();
    return json({ ok: true }, 200, {
      "Set-Cookie": await newSession(env, key.owner_id),
    });
  }
  return null;
}
