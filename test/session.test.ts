import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { ApiError, BrowserSession } from "../web/session";
import { SESSION_IDLE_MS, SESSION_MAX_MS } from "../shared/session";

// Synthetic browser surfaces and a deterministic clock; no real cookies or data.
class Surface {
  hidden = false;
  listeners = new Map<string, Set<(event: Event) => void>>();
  addEventListener(name: string, listener: (event: Event) => void) {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set());
    this.listeners.get(name)!.add(listener);
  }
  removeEventListener(name: string, listener: (event: Event) => void) {
    this.listeners.get(name)?.delete(listener);
  }
  emit(name: string, trusted = true) {
    for (const listener of [...(this.listeners.get(name) ?? [])])
      listener({ isTrusted: trusted } as Event);
  }
}
const settle = () => setImmediate();
function harness() {
  let now = 1800000000000;
  let nextTimer = 0;
  const timers = new Map<
    number,
    { at: number; callback: () => void; interval?: number }
  >();
  const document = new Surface();
  const window = Object.assign(new Surface(), {
    setTimeout(callback: () => void, delay: number) {
      const id = ++nextTimer;
      timers.set(id, { at: now + delay, callback });
      return id;
    },
    clearTimeout(id: number) {
      timers.delete(id);
    },
    setInterval(callback: () => void, interval: number) {
      const id = ++nextTimer;
      timers.set(id, { at: now + interval, callback, interval });
      return id;
    },
    clearInterval(id: number) {
      timers.delete(id);
    },
  });
  const state = {
    lastActive: now,
    expiresAt: now + SESSION_MAX_MS,
    revoked: false,
    offline: false,
    serverOffset: 0,
  };
  const status = () => ({
    idleExpiresAt: Math.min(
      state.lastActive + SESSION_IDLE_MS,
      state.expiresAt,
    ),
    expiresAt: state.expiresAt,
    serverNow: now + state.serverOffset,
  });
  const payload = () => ({
    transactions: ["synthetic-private-transaction"],
    session: status(),
  });
  const calls: { path: string; method: string }[] = [];
  let intercept: ((path: string) => Promise<Response> | undefined) | undefined;
  const env = {
    now: () => now,
    window,
    document,
    fetch: async (path: string, options: RequestInit) => {
      calls.push({ path, method: options.method! });
      const intercepted = intercept?.(path);
      if (intercepted) return intercepted;
      if (state.offline) throw new TypeError("Network unavailable");
      if (path === "/api/auth/logout") {
        state.revoked = true;
        return Response.json({ ok: true });
      }
      const time = now + state.serverOffset;
      if (
        state.revoked ||
        time >= state.expiresAt ||
        time >= state.lastActive + SESSION_IDLE_MS
      )
        return Response.json(
          { error: "Session expired. Unlock with your passkey." },
          { status: 401 },
        );
      if (path === "/api/session/activity") {
        state.lastActive = time;
        return Response.json({ session: status() });
      }
      return Response.json(payload());
    },
  } as unknown as NonNullable<
    ConstructorParameters<typeof BrowserSession<{ transactions: string[] }>>[1]
  >;
  const data: { transactions: string[] }[] = [];
  const locks: string[] = [];
  const errors: Error[] = [];
  let checking = 0;
  let hidden = 0;
  const callbacks = {
    onData: (value: { transactions: string[] }) => data.push(value),
    onLock: (message: string) => locks.push(message),
    onError: (error: Error) => errors.push(error),
    onChecking: () => {
      checking++;
    },
    onHidden: () => {
      hidden++;
    },
  };
  const client = new BrowserSession(callbacks, env);
  return {
    client,
    state,
    data,
    locks,
    errors,
    document,
    window,
    timers,
    calls,
    callbacks,
    env,
    payload,
    get checking() {
      return checking;
    },
    get hidden() {
      return hidden;
    },
    get now() {
      return now;
    },
    intercept(handler: typeof intercept) {
      intercept = handler;
    },
    jump(ms: number) {
      now += ms;
    },
    async advance(ms: number) {
      const target = now + ms;
      for (;;) {
        const next = [...timers]
          .filter(([, timer]) => timer.at <= target)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        const [id, timer] = next;
        now = timer.at;
        if (timer.interval) timer.at += timer.interval;
        else timers.delete(id);
        timer.callback();
        await settle();
      }
      now = target;
      await settle();
    },
  };
}

test("backgrounding, reopening and a reload restore the existing session without activity", async (t) => {
  const h = harness();
  t.after(() => h.client.stop());
  await h.client.restore();
  assert.equal(h.data.length, 1);
  const originalLastActive = h.state.lastActive;
  h.document.hidden = true;
  h.document.emit("visibilitychange");
  assert.equal(h.hidden, 1);
  await h.advance(60000);
  assert.equal(h.calls.length, 1); // hidden pages do not poll
  h.document.hidden = false;
  h.document.emit("visibilitychange");
  await settle();
  assert.equal(h.data.length, 2);
  assert.equal(h.locks.length, 0);
  h.client.stop();
  const reloaded = new BrowserSession(h.callbacks, h.env);
  t.after(() => reloaded.stop());
  await reloaded.restore();
  assert.equal(h.data.length, 3);
  assert.equal(h.state.lastActive, originalLastActive);
  assert.ok(h.calls.every((call) => call.path === "/api/tracker"));
});

test("automatic polling does not prevent the 30-minute inactivity lock", async () => {
  const h = harness();
  await h.client.restore();
  await h.advance(SESSION_IDLE_MS - 1);
  assert.equal(h.locks.length, 0);
  await h.advance(1);
  assert.equal(h.locks.length, 1);
  assert.equal(h.timers.size, 0);
  assert.ok(h.calls.every((call) => call.path === "/api/tracker"));
});

test("real visible input renews inactivity while the absolute deadline remains fixed", async () => {
  const h = harness();
  h.state.expiresAt = h.now + 60000; // short absolute lifetime exercises the same ceiling
  await h.client.restore();
  await h.advance(30000);
  h.document.emit("keydown");
  await settle();
  assert.equal(h.state.lastActive, h.now);
  await h.advance(25000);
  h.document.emit("scroll");
  await settle();
  await h.advance(4999);
  assert.equal(h.locks.length, 0);
  await h.advance(1);
  assert.equal(h.locks.length, 1);
  assert.equal(h.timers.size, 0);
});

test("input extends a session past its original idle deadline, then expires after inactivity", async () => {
  const h = harness();
  await h.client.restore();
  await h.advance(20 * 60000);
  h.document.emit("pointerdown");
  await settle();
  await h.advance(20 * 60000);
  assert.equal(h.locks.length, 0);
  await h.advance(10 * 60000);
  assert.equal(h.locks.length, 1);
});

test("synthetic and hidden input do not renew activity; rapid real input is coalesced", async (t) => {
  const h = harness();
  t.after(() => h.client.stop());
  await h.client.restore();
  h.document.emit("scroll", false);
  h.document.hidden = true;
  h.document.emit("pointerdown");
  await settle();
  assert.equal(
    h.calls.filter((call) => call.path === "/api/session/activity").length,
    0,
  );
  h.document.hidden = false;
  h.document.emit("keydown");
  await settle();
  for (let i = 0; i < 10; i++) h.document.emit("scroll");
  await h.advance(15000);
  assert.equal(
    h.calls.filter((call) => call.path === "/api/session/activity").length,
    2,
  );
  h.document.emit("pointerdown");
  h.document.hidden = true;
  h.document.emit("visibilitychange");
  await h.advance(15000);
  assert.equal(
    h.calls.filter((call) => call.path === "/api/session/activity").length,
    2,
  );
});

test("returning after mobile suspension checks expiry and clears the private view immediately", async () => {
  const h = harness();
  await h.client.restore();
  h.document.hidden = true;
  h.document.emit("visibilitychange");
  h.jump(SESSION_IDLE_MS + 1); // frozen JavaScript: no timers ran while suspended
  h.document.hidden = false;
  h.window.emit("pageshow");
  assert.equal(h.checking, 1);
  await settle();
  assert.equal(h.locks.length, 1);
  assert.equal(h.data.length, 1);
  assert.equal(h.timers.size, 0);
});

test("real activity in another tab is respected without polling renewing it", async () => {
  const h = harness();
  await h.client.restore();
  h.document.hidden = true;
  h.document.emit("visibilitychange");
  await h.advance(20 * 60000);
  h.state.lastActive = h.now; // the other tab records a user interaction
  await h.advance(10 * 60000);
  assert.equal(h.locks.length, 0);
  await h.advance(20 * 60000);
  assert.equal(h.locks.length, 1);
  assert.equal(
    h.calls.filter((call) => call.path === "/api/session/activity").length,
    0,
  );
});

test("logout prevents a late tracker response from restoring private state", async () => {
  const h = harness();
  await h.client.restore();
  let resolve!: (response: Response) => void;
  const response = new Promise<Response>((done) => {
    resolve = done;
  });
  h.intercept((path) => (path === "/api/tracker" ? response : undefined));
  const pending = h.client.refresh();
  const rejected = assert.rejects(pending);
  await h.client.request("/auth/logout", "POST", {});
  h.client.stop();
  resolve(Response.json(h.payload()));
  await rejected;
  assert.equal(h.data.length, 1);
  assert.equal(h.timers.size, 0);
  assert.equal(h.state.revoked, true);
});

test("late activity responses cannot restart timers after leaving the private tracker", async () => {
  const h = harness();
  await h.client.restore();
  let resolve!: (response: Response) => void;
  h.intercept((path) =>
    path === "/api/session/activity"
      ? new Promise((done) => {
          resolve = done;
        })
      : undefined,
  );
  h.document.emit("pointerdown");
  h.client.stop();
  resolve(Response.json({ session: h.payload().session }));
  await settle();
  assert.equal(h.timers.size, 0);
  assert.equal(h.errors.length, 0);
});

test("a 401 from any private request locks the tracker and stops polling", async () => {
  const h = harness();
  await h.client.restore();
  h.state.revoked = true;
  await assert.rejects(
    h.client.request("/budgets", "PUT", {}),
    (error) => error instanceof ApiError && error.status === 401,
  );
  assert.equal(h.locks.length, 1);
  assert.equal(h.timers.size, 0);
});

test("network failures cannot leave private data visible beyond its known deadline", async () => {
  const h = harness();
  await h.client.restore();
  h.state.offline = true;
  await h.advance(SESSION_IDLE_MS);
  assert.equal(h.locks.length, 1);
  assert.equal(h.checking, 1);
  assert.equal(h.timers.size, 0);
});

test("server-relative deadlines work when the phone clock differs from the server", async () => {
  const h = harness();
  const offset = 7 * 3600000;
  h.state.serverOffset = offset;
  h.state.lastActive += offset;
  h.state.expiresAt += offset;
  await h.client.restore();
  await h.advance(SESSION_IDLE_MS - 1);
  assert.equal(h.locks.length, 0);
  await h.advance(1);
  assert.equal(h.locks.length, 1);
});
