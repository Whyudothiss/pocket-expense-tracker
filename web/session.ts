import type { SessionStatus } from "../shared/session";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
class SessionChanged extends Error {}

interface SessionEnvironment {
  now: () => number;
  fetch: typeof fetch;
  window: Pick<
    Window,
    | "setTimeout"
    | "clearTimeout"
    | "setInterval"
    | "clearInterval"
    | "addEventListener"
    | "removeEventListener"
  >;
  document: Pick<
    Document,
    "hidden" | "addEventListener" | "removeEventListener"
  >;
}
interface Callbacks<T> {
  onData: (data: T) => void;
  onLock: (message: string) => void;
  onError: (error: Error) => void;
  onHidden: () => void;
  onChecking: () => void;
}

// Owns the browser session lifecycle so late responses cannot restore private
// state after logout, expiry, switching to the sample tracker, or unmounting.
export class BrowserSession<T> {
  private generation = 0;
  private active = false;
  private deadline = 0;
  private serverNow = 0;
  private expiryTimer?: number;
  private pollTimer?: number;
  private activityTimer?: number;
  private nextActivityAt = 0;
  private refreshing: Promise<void> | null = null;
  private readonly interactionEvents = ["pointerdown", "keydown", "scroll"];

  constructor(
    private callbacks: Callbacks<T>,
    private env: SessionEnvironment = {
      now: Date.now,
      fetch: (...args) => fetch(...args),
      window,
      document,
    },
  ) {}

  async request<R = { ok: boolean }>(
    path: string,
    method = "GET",
    data?: unknown,
  ): Promise<R> {
    const generation = this.generation;
    const response = await this.env.fetch(`/api${path}`, {
      method,
      credentials: "same-origin",
      signal: AbortSignal.timeout(15000),
      headers: data === undefined ? {} : { "Content-Type": "application/json" },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    const value = (await response.json()) as R & { error?: string };
    if (generation !== this.generation) throw new SessionChanged();
    if (!response.ok) {
      const error = new ApiError(
        response.status,
        value.error || "Could not complete the request.",
      );
      if (response.status === 401) this.lock(error.message);
      throw error;
    }
    return value;
  }

  async restore() {
    this.stop();
    const generation = this.generation;
    this.active = true;
    try {
      await this.refresh();
      if (!this.active || generation !== this.generation) return;
      this.env.document.addEventListener("visibilitychange", this.visibility);
      this.env.window.addEventListener("pageshow", this.resume);
      for (const event of this.interactionEvents)
        this.env.document.addEventListener(event, this.interact, {
          passive: true,
          capture: true,
        });
      this.pollTimer = this.env.window.setInterval(() => {
        if (!this.env.document.hidden) this.background(this.refresh());
      }, 15000);
    } catch (error) {
      if (generation === this.generation && !(error instanceof SessionChanged))
        this.stop();
      throw error;
    }
  }

  refresh(): Promise<void> {
    if (!this.active) return Promise.resolve();
    if (this.refreshing) return this.refreshing;
    const generation = this.generation;
    const startedAt = this.env.now();
    const operation = this.request<T & { session: SessionStatus }>("/tracker")
      .then((data) => {
        if (!this.active || generation !== this.generation) return;
        this.accept(data.session, startedAt);
        if (this.env.now() < this.deadline) this.callbacks.onData(data);
        else this.callbacks.onChecking();
      })
      .finally(() => {
        if (this.refreshing === operation) this.refreshing = null;
      });
    this.refreshing = operation;
    return operation;
  }

  stop() {
    this.generation++;
    this.active = false;
    this.refreshing = null;
    this.serverNow = 0;
    this.nextActivityAt = 0;
    this.env.window.clearTimeout(this.expiryTimer);
    this.env.window.clearTimeout(this.activityTimer);
    this.env.window.clearInterval(this.pollTimer);
    this.expiryTimer = this.activityTimer = this.pollTimer = undefined;
    this.env.document.removeEventListener("visibilitychange", this.visibility);
    this.env.window.removeEventListener("pageshow", this.resume);
    for (const event of this.interactionEvents)
      this.env.document.removeEventListener(event, this.interact, true);
  }

  private lock(message = "Session expired. Unlock with your passkey.") {
    this.stop();
    this.callbacks.onLock(message);
  }

  private accept(session: SessionStatus, startedAt: number) {
    if (session.serverNow < this.serverNow) return;
    // Use the server's remaining lifetime, avoiding dependence on phone clock accuracy.
    const remaining =
      Math.min(session.idleExpiresAt, session.expiresAt) - session.serverNow;
    const deadline = startedAt + Math.max(0, remaining);
    this.deadline =
      session.serverNow === this.serverNow
        ? Math.max(this.deadline, deadline)
        : deadline;
    this.serverNow = session.serverNow;
    this.env.window.clearTimeout(this.expiryTimer);
    this.expiryTimer = this.env.window.setTimeout(
      () => {
        // Another tab may have recorded real activity; check without extending it.
        this.callbacks.onChecking();
        this.background(this.refresh(), true);
      },
      Math.max(0, this.deadline - this.env.now()),
    );
  }

  private background(operation: Promise<unknown>, checkingExpiry = false) {
    const generation = this.generation;
    void operation.catch((error) => {
      if (generation !== this.generation || error instanceof SessionChanged)
        return;
      if (checkingExpiry || this.env.now() >= this.deadline) this.lock();
      else this.callbacks.onError(error as Error);
    });
  }

  private resume = () => {
    if (this.active && !this.env.document.hidden) {
      const expired = this.env.now() >= this.deadline;
      if (expired) this.callbacks.onChecking();
      this.background(this.refresh(), expired);
    }
  };

  private visibility = () => {
    if (this.env.document.hidden) {
      this.env.window.clearTimeout(this.activityTimer);
      this.activityTimer = undefined;
      this.callbacks.onHidden();
    } else this.resume();
  };

  private interact = (event: Event) => {
    if (!event.isTrusted || this.env.document.hidden || !this.active) return;
    if (this.env.now() >= this.nextActivityAt) this.sendActivity();
    else if (this.activityTimer === undefined) {
      // Coalesce rapid input, including a trailing update for the last interaction.
      this.activityTimer = this.env.window.setTimeout(() => {
        this.activityTimer = undefined;
        if (this.active && !this.env.document.hidden) this.sendActivity();
      }, this.nextActivityAt - this.env.now());
    }
  };

  private sendActivity() {
    this.env.window.clearTimeout(this.activityTimer);
    this.activityTimer = undefined;
    this.nextActivityAt = this.env.now() + 15000;
    const generation = this.generation;
    const startedAt = this.env.now();
    this.background(
      this.request<{ session: SessionStatus }>(
        "/session/activity",
        "POST",
        {},
      ).then(({ session }) => {
        if (this.active && generation === this.generation)
          this.accept(session, startedAt);
      }),
    );
  }
}
