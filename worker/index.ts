import { resolveDuplicate } from "./duplicates";
import {
  authRoute,
  body,
  digest,
  HttpError,
  json,
  randomSecret,
  requireSession,
  sameOrigin,
  type Env,
} from "./auth";
import { effective, ingest, transactions, validateEdits } from "./store";
import { COVERAGE_ROUTES, type Transaction } from "../shared/model";
import { validTimestamp } from "../shared/parser";
import { validateBudgetPlan } from "../shared/budgets";

async function handle(request: Request, env: Env): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (!path.startsWith("/api/")) return env.ASSETS.fetch(request);
  if (path.startsWith("/api/auth/") && request.method === "POST") {
    sameOrigin(request, env);
    const key = await digest(
      `auth/${request.headers.get("CF-Connecting-IP") ?? "local"}`,
    );
    const window = Math.floor(Date.now() / 60000);
    const limit = await env.DB.prepare(
      "INSERT INTO rate_limits(key,window,count) VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET window=excluded.window,count=CASE WHEN rate_limits.window=excluded.window THEN rate_limits.count+1 ELSE 1 END RETURNING count",
    )
      .bind(key, window)
      .first<{ count: number }>();
    if ((limit?.count ?? 0) > 30)
      throw new HttpError(
        429,
        "Too many authentication attempts. Try again in one minute.",
      );
    await env.DB.batch([
      env.DB.prepare("DELETE FROM challenges WHERE expires_at<?").bind(
        Date.now(),
      ),
      env.DB.prepare("DELETE FROM sessions WHERE expires_at<?").bind(
        Date.now(),
      ),
      env.DB.prepare("DELETE FROM rate_limits WHERE window<?").bind(window - 5),
    ]);
  }
  if (path === "/api/ingest" && request.method === "POST")
    return ingest(request, env);
  const authentication = await authRoute(request, env, path);
  if (authentication) return authentication;
  const { user, session } = await requireSession(request, env);
  if (!["GET", "HEAD"].includes(request.method)) sameOrigin(request, env);
  if (path === "/api/tracker" && request.method === "GET") {
    const [
      items,
      instruments,
      tokens,
      events,
      evidence,
      budgets,
      monthlyBudgets,
      sourceCount,
    ] = await Promise.all([
      transactions(env, user.id),
      env.DB.prepare(
        "SELECT id,label,provider,last4 FROM instruments WHERE owner_id=? ORDER BY label",
      )
        .bind(user.id)
        .all(),
      env.DB.prepare(
        "SELECT id,label,source,instrument_id,created_at,revoked_at,last_seen_at,last_message FROM tokens WHERE owner_id=? ORDER BY created_at DESC",
      )
        .bind(user.id)
        .all(),
      env.DB.prepare(
        "SELECT id,source,outcome,message,received_at,route,transaction_id FROM event_results WHERE owner_id=? ORDER BY received_at DESC LIMIT 100",
      )
        .bind(user.id)
        .all(),
      env.DB.prepare(
        "SELECT id,instrument_id,route,source,kind,reference,tested_at,notes FROM coverage_evidence WHERE owner_id=? ORDER BY created_at DESC",
      )
        .bind(user.id)
        .all(),
      env.DB.prepare(
        "SELECT month,category,amount_minor FROM budgets WHERE owner_id=?",
      )
        .bind(user.id)
        .all(),
      env.DB.prepare(
        "SELECT month,amount_minor FROM monthly_budgets WHERE owner_id=?",
      )
        .bind(user.id)
        .all(),
      env.DB.prepare(
        "SELECT count(*) AS count FROM (SELECT id FROM transactions WHERE owner_id=? LIMIT 5000)",
      )
        .bind(user.id)
        .first<{ count: number }>(),
    ]);
    return json({
      user,
      session,
      transactions: items,
      instruments: instruments.results,
      tokens: tokens.results,
      events: events.results,
      evidence: evidence.results,
      budgets: budgets.results,
      monthlyBudgets: monthlyBudgets.results,
      scope: "limited-mvp",
      completeCoverage: false,
      truncated: sourceCount?.count === 5000,
    });
  }
  if (path === "/api/duplicates" && request.method === "POST") {
    await resolveDuplicate(env, user.id, await body(request));
    return json({ ok: true });
  }
  if (path === "/api/instruments" && request.method === "POST") {
    const input = await body(request);
    if (
      typeof input.label !== "string" ||
      !input.label.trim() ||
      input.label.length > 80 ||
      !["dbs", "posb", "ocbc"].includes(String(input.provider)) ||
      (input.last4 &&
        (typeof input.last4 !== "string" || !/^\d{4}$/.test(input.last4)))
    )
      throw new HttpError(
        400,
        "Use an account alias, DBS/POSB/OCBC, and optional last four digits only.",
      );
    const id = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO instruments(id,owner_id,label,provider,last4) VALUES(?,?,?,?,?)",
    )
      .bind(
        id,
        user.id,
        input.label.trim(),
        input.provider,
        input.last4 || null,
      )
      .run();
    return json({ id }, 201);
  }
  if (path === "/api/tokens" && request.method === "POST") {
    const input = await body(request);
    if (
      !["apple_pay", "bank_email"].includes(String(input.source)) ||
      typeof input.label !== "string" ||
      !input.label.trim() ||
      input.label.length > 80
    )
      throw new HttpError(
        400,
        "Give this intake connection a label and source.",
      );
    if (input.source === "apple_pay" && !input.instrumentId)
      throw new HttpError(400, "Choose the Wallet card alias.");
    if (
      input.instrumentId &&
      !(await env.DB.prepare(
        "SELECT id FROM instruments WHERE id=? AND owner_id=?",
      )
        .bind(input.instrumentId, user.id)
        .first())
    )
      throw new HttpError(404, "Account alias not found.");
    const count = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM tokens WHERE owner_id=? AND revoked_at IS NULL",
    )
      .bind(user.id)
      .first<{ count: number }>();
    if ((count?.count ?? 0) >= 20)
      throw new HttpError(
        400,
        "Revoke an unused connection before adding another.",
      );
    const secret = randomSecret();
    const id = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO tokens(id,owner_id,hash,source,label,instrument_id,created_at) VALUES(?,?,?,?,?,?,?)",
    )
      .bind(
        id,
        user.id,
        await digest(secret),
        input.source,
        input.label.trim(),
        input.instrumentId || null,
        new Date().toISOString(),
      )
      .run();
    return json({ id, secret, endpoint: `${env.APP_ORIGIN}/api/ingest` }, 201);
  }
  const tokenMatch = path.match(/^\/api\/tokens\/([a-zA-Z0-9-]+)$/);
  if (tokenMatch && request.method === "DELETE") {
    await env.DB.prepare(
      "UPDATE tokens SET revoked_at=? WHERE id=? AND owner_id=?",
    )
      .bind(new Date().toISOString(), tokenMatch[1], user.id)
      .run();
    return json({ ok: true });
  }
  const transactionMatch = path.match(/^\/api\/transactions\/([a-f0-9]{64})$/);
  if (transactionMatch && request.method === "PATCH") {
    const input = await body(request);
    const edits = validateEdits(input);
    const stored = await env.DB.prepare(
      "SELECT original_json,overrides_json FROM transactions WHERE id=? AND owner_id=?",
    )
      .bind(transactionMatch[1], user.id)
      .first<{ original_json: string; overrides_json: string }>();
    if (!stored) throw new HttpError(404, "Transaction not found.");
    const updated = { ...effective(stored), ...edits } as Transaction;
    if (
      (updated.flow === "expense" && updated.direction !== "out") ||
      (["refund", "income"].includes(updated.flow) &&
        updated.direction !== "in")
    )
      throw new HttpError(
        400,
        "Transaction type does not match the source direction. Choose a transfer or the appropriate incoming/outgoing type.",
      );
    // JSON patch is evaluated in SQLite to preserve disjoint concurrent edits.
    const changes = [
      env.DB.prepare(
        "UPDATE transactions SET overrides_json=json_patch(overrides_json,?) WHERE id=? AND owner_id=?",
      ).bind(JSON.stringify(edits), transactionMatch[1], user.id),
    ];
    if (input.rememberCategory === true)
      changes.push(
        env.DB.prepare(
          "INSERT INTO category_rules(owner_id,merchant,category) VALUES(?,?,?) ON CONFLICT(owner_id,merchant) DO UPDATE SET category=excluded.category",
        ).bind(
          user.id,
          (
            JSON.parse(stored.original_json) as Transaction
          ).merchant.toLowerCase(),
          updated.category,
        ),
      );
    await env.DB.batch(changes);
    return json({ ok: true });
  }
  if (path === "/api/budgets" && request.method === "PUT") {
    const input = await body(request);
    let plan;
    try {
      plan = validateBudgetPlan(input);
    } catch (error) {
      throw new HttpError(400, (error as Error).message);
    }
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO monthly_budgets(owner_id,month,amount_minor) VALUES(?,?,?) ON CONFLICT(owner_id,month) DO UPDATE SET amount_minor=excluded.amount_minor",
      ).bind(user.id, plan.month, plan.totalMinor),
      env.DB.prepare("DELETE FROM budgets WHERE owner_id=? AND month=?").bind(
        user.id,
        plan.month,
      ),
      ...plan.categories.map((row) =>
        env.DB.prepare(
          "INSERT INTO budgets(owner_id,month,category,amount_minor) VALUES(?,?,?,?)",
        ).bind(user.id, plan.month, row.category, row.amountMinor),
      ),
    ]);
    return json({ ok: true });
  }
  if (path === "/api/coverage" && request.method === "POST") {
    const input = await body(request);
    if (
      input.confirmRealTest !== true ||
      typeof input.eventId !== "string" ||
      typeof input.reference !== "string" ||
      input.reference.trim().length < 8 ||
      input.reference.length > 200 ||
      typeof input.notes !== "string" ||
      input.notes.length > 1000 ||
      !validTimestamp(input.testedAt) ||
      Date.parse(input.testedAt) > Date.now()
    )
      throw new HttpError(
        400,
        "Provide an actual test event, evidence reference, date and real-test confirmation.",
      );
    const event = await env.DB.prepare(
      "SELECT e.*,t.original_json FROM event_results e JOIN transactions t ON t.id=e.transaction_id WHERE e.id=? AND e.owner_id=? AND e.outcome='parsed'",
    )
      .bind(input.eventId, user.id)
      .first<{ source: string; route: string; original_json: string }>();
    if (!event)
      throw new HttpError(
        400,
        "Choose a successfully parsed event belonging to you.",
      );
    const transaction = JSON.parse(event.original_json) as Transaction;
    if (!transaction.instrumentId)
      throw new HttpError(
        400,
        "The source must identify a configured account/card before route verification.",
      );
    if (
      COVERAGE_ROUTES.find(
        (r) => r.id === event.route && !("excluded" in r),
      ) === undefined
    )
      throw new HttpError(400, "This route is excluded from the MVP.");
    if (
      (event.source === "apple_pay" &&
        (input.kind !== "ios26_device" || input.iosMajor !== 26)) ||
      (event.source === "bank_email" && input.kind !== "redacted_real_email")
    )
      throw new HttpError(
        400,
        "Wallet requires an iOS 26 phone test; email requires a real redacted email example.",
      );
    const id = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO coverage_evidence(id,owner_id,instrument_id,route,source,kind,reference,tested_at,notes,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
    )
      .bind(
        id,
        user.id,
        transaction.instrumentId,
        event.route,
        event.source,
        input.kind,
        input.reference.trim(),
        input.testedAt,
        input.notes,
        new Date().toISOString(),
      )
      .run();
    return json({ id }, 201);
  }
  const evidenceMatch = path.match(/^\/api\/coverage\/([a-zA-Z0-9-]+)$/);
  if (evidenceMatch && request.method === "DELETE") {
    await env.DB.prepare(
      "DELETE FROM coverage_evidence WHERE id=? AND owner_id=?",
    )
      .bind(evidenceMatch[1], user.id)
      .run();
    return json({ ok: true });
  }
  const eventMatch = path.match(/^\/api\/events\/([a-f0-9]{64})$/);
  if (eventMatch && request.method === "GET") {
    const event = await env.DB.prepare(
      "SELECT id,evidence_json,outcome,message FROM event_results WHERE id=? AND owner_id=?",
    )
      .bind(eventMatch[1], user.id)
      .first();
    if (!event) throw new HttpError(404, "Event not found.");
    return json(event);
  }
  throw new HttpError(404, "Endpoint not found.");
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    let response;
    try {
      response = await handle(request, env);
    } catch (error) {
      response = json(
        {
          error:
            error instanceof HttpError
              ? error.message
              : "The request could not be completed. Retry shortly.",
        },
        error instanceof HttpError ? error.status : 500,
      );
    }
    const headers = new Headers(response.headers);
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Referrer-Policy", "no-referrer");
    headers.set("X-Frame-Options", "DENY");
    headers.set(
      "Permissions-Policy",
      "camera=(), microphone=(), geolocation=()",
    );
    headers.set(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    );
    if (response.status === 429 || response.status === 503)
      headers.set("Retry-After", response.status === 429 ? "60" : "2");
    return new Response(response.body, { status: response.status, headers });
  },
};
