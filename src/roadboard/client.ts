import type {
  RbAuthResult,
  RbHelloResult,
  RbServerFrame,
  RoadboardConnectionState,
  RoadboardConnectionStatus,
} from "./types.ts";

export const DEFAULT_WS_URL = "ws://127.0.0.1:7319/ws";
export const TOKEN_STORAGE_KEY = "ovis.roadboard.token";
export const WS_URL_STORAGE_KEY = "ovis.roadboard.wsUrl";

const PROBE_TIMEOUT_MS = 1800;
const REQUEST_TIMEOUT_MS = 15_000;
const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10_000] as const;
const MAX_UNREACHABLE_RECONNECTS = 3;

export interface WebSocketLike {
  readonly readyState: number;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface RoadboardClientOptions {
  wsUrl?: string;
  createWebSocket?: WebSocketFactory;
  storage?: StorageLike | null;
  probeTimeoutMs?: number;
  requestTimeoutMs?: number;
  reconnectDelaysMs?: readonly number[];
  maxUnreachableReconnects?: number;
}

export class RoadboardRequestError extends Error {
  readonly code: string | undefined;

  constructor(message: string, code?: string) {
    super(message);
    this.name = "RoadboardRequestError";
    this.code = code;
  }
}

export type RoadboardEventName = "tree_changed" | "run_update";

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const WS_OPEN = 1;

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

function defaultCreateWebSocket(url: string): WebSocketLike {
  return new WebSocket(url) as unknown as WebSocketLike;
}

function safeGetItem(storage: StorageLike | null, key: string): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function safeSetItem(storage: StorageLike | null, key: string, value: string): void {
  if (!storage) return;
  try {
    storage.setItem(key, value);
  } catch {
    // Ignore private-mode / quota storage failures
  }
}

function safeRemoveItem(storage: StorageLike | null, key: string): void {
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage failures
  }
}

export function resolveRoadboardWsUrl(storage: StorageLike | null = defaultStorage(), override?: string): string {
  if (override && override.trim()) return override.trim();
  const stored = safeGetItem(storage, WS_URL_STORAGE_KEY);
  if (stored && stored.trim()) return stored.trim();
  return DEFAULT_WS_URL;
}

export class RoadboardClient {
  private readonly wsUrlOverride?: string;
  private readonly createWebSocket: WebSocketFactory;
  private readonly storage: StorageLike | null;
  private readonly probeTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly reconnectDelaysMs: readonly number[];
  private readonly maxUnreachableReconnects: number;

  private state: RoadboardConnectionState;
  private socket: WebSocketLike | null = null;
  private authenticated = false;
  private nextReqId = 1;
  private pending = new Map<number, PendingRequest>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private consecutiveUnreachableFailures = 0;
  private disposed = false;
  private intentionalCloseSockets = new WeakSet<WebSocketLike>();
  private inFlightConnect: Promise<boolean> | null = null;
  private cancelInFlightConnect: (() => void) | null = null;
  private lastProbeAt = 0;

  private stateListeners = new Set<(state: RoadboardConnectionState) => void>();
  private eventListeners = new Set<(event: RoadboardEventName, frame: RbServerFrame) => void>();

  constructor(options: RoadboardClientOptions = {}) {
    this.wsUrlOverride = options.wsUrl;
    this.storage = options.storage !== undefined ? options.storage : defaultStorage();
    this.createWebSocket = options.createWebSocket ?? defaultCreateWebSocket;
    this.probeTimeoutMs = options.probeTimeoutMs ?? PROBE_TIMEOUT_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
    this.reconnectDelaysMs = options.reconnectDelaysMs ?? RECONNECT_DELAYS_MS;
    this.maxUnreachableReconnects = options.maxUnreachableReconnects ?? MAX_UNREACHABLE_RECONNECTS;
    this.state = {
      available: false,
      status: "probing",
      authError: null,
      serverVersion: null,
      wsUrl: resolveRoadboardWsUrl(this.storage, this.wsUrlOverride),
    };
  }

  getState(): RoadboardConnectionState {
    return this.state;
  }

  hasStoredToken(): boolean {
    const token = safeGetItem(this.storage, TOKEN_STORAGE_KEY);
    return Boolean(token && token.trim().length > 0);
  }

  subscribeState(listener: (state: RoadboardConnectionState) => void): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  subscribeEvent(listener: (event: RoadboardEventName, frame: RbServerFrame) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  private setState(patch: Partial<RoadboardConnectionState>): void {
    const next: RoadboardConnectionState = { ...this.state, ...patch };
    if (
      next.available === this.state.available &&
      next.status === this.state.status &&
      next.authError === this.state.authError &&
      next.serverVersion === this.state.serverVersion &&
      next.wsUrl === this.state.wsUrl
    ) {
      return;
    }
    this.state = next;
    for (const listener of this.stateListeners) {
      listener(next);
    }
  }

  private emitEvent(event: RoadboardEventName, frame: RbServerFrame): void {
    for (const listener of this.eventListeners) {
      listener(event, frame);
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private abortInFlightConnect(): void {
    const cancel = this.cancelInFlightConnect;
    this.cancelInFlightConnect = null;
    this.inFlightConnect = null;
    if (cancel) {
      cancel();
    }
  }

  private rejectAllPending(message: string): void {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new RoadboardRequestError(message, "disconnected"));
    }
    this.pending.clear();
  }

  private closeSocketQuietly(sock: WebSocketLike | null): void {
    if (!sock) return;
    this.intentionalCloseSockets.add(sock);
    sock.onopen = null;
    sock.onmessage = null;
    sock.onerror = null;
    sock.onclose = null;
    try {
      sock.close(1000, "client close");
    } catch {
      // Ignore close errors
    }
    if (this.socket === sock) {
      this.socket = null;
      this.authenticated = false;
    }
  }

  /**
   * Silently probes the local Roadboard WS daemon.
   * Never throws or logs errors. If a stored token exists, authenticates immediately on the same socket.
   */
  async probe(options: { force?: boolean; minIntervalMs?: number } = {}): Promise<boolean> {
    if (this.disposed) return false;
    if (this.authenticated && this.socket?.readyState === WS_OPEN) return true;
    if (this.inFlightConnect) return this.inFlightConnect;

    const now = Date.now();
    const minInterval = options.minIntervalMs ?? 0;
    if (!options.force && minInterval > 0 && now - this.lastProbeAt < minInterval) {
      return this.state.available;
    }
    this.lastProbeAt = now;
    this.clearReconnectTimer();

    const storedToken = safeGetItem(this.storage, TOKEN_STORAGE_KEY)?.trim() || null;
    const nextStatus: RoadboardConnectionStatus = this.state.available
      ? storedToken
        ? "connecting"
        : "needs_auth"
      : "probing";
    this.setState({ status: nextStatus });

    const run = this.connectInternal({
      token: storedToken,
      persistOnSuccess: false,
      isPairing: false,
    });
    this.inFlightConnect = run;
    try {
      await run;
      return this.state.available;
    } finally {
      if (this.inFlightConnect === run) {
        this.inFlightConnect = null;
      }
    }
  }

  /**
   * Pairs using a user-supplied token from `roadboard web-token`.
   * Saves the token to localStorage ONLY after receiving `authenticated: true`.
   */
  async pairWithToken(rawToken: string): Promise<void> {
    if (this.disposed) throw new RoadboardRequestError("Client is disposed", "disposed");
    const token = rawToken.trim();
    if (!token) {
      const message = "Enter the token printed by roadboard web-token.";
      this.setState({ status: "needs_auth", authError: message });
      throw new RoadboardRequestError(message, "empty_token");
    }

    this.clearReconnectTimer();
    this.abortInFlightConnect();
    this.closeSocketQuietly(this.socket);
    this.rejectAllPending("Reconnecting with new token");
    this.consecutiveUnreachableFailures = 0;
    this.setState({ status: "connecting", authError: null });

    const run = this.connectInternal({
      token,
      persistOnSuccess: true,
      isPairing: true,
    });
    this.inFlightConnect = run;
    let ok = false;
    try {
      ok = await run;
    } finally {
      if (this.inFlightConnect === run) {
        this.inFlightConnect = null;
      }
    }

    if (!ok) {
      throw new RoadboardRequestError(
        this.state.authError ?? "Could not authenticate with Roadboard.",
        "auth_failed",
      );
    }
  }

  /**
   * Clears the stored token, closes the active socket, and transitions cleanly to `needs_auth`.
   */
  disconnectAndForgetToken(): void {
    this.clearReconnectTimer();
    this.abortInFlightConnect();
    safeRemoveItem(this.storage, TOKEN_STORAGE_KEY);
    this.closeSocketQuietly(this.socket);
    this.rejectAllPending("Disconnected from Roadboard");
    this.reconnectAttempt = 0;
    this.consecutiveUnreachableFailures = 0;
    this.setState({
      status: this.state.available ? "needs_auth" : "unavailable",
      authError: null,
    });
  }

  /**
   * Sends a typed request payload wrapped in `{"req_id": N, "request": req}` and waits for matching response.
   */
  request<T>(req: Record<string, unknown>): Promise<T> {
    if (this.disposed) {
      return Promise.reject(new RoadboardRequestError("Roadboard client is closed", "disposed"));
    }
    const sock = this.socket;
    if (!sock || !this.authenticated || sock.readyState !== WS_OPEN) {
      return Promise.reject(new RoadboardRequestError("Not connected to Roadboard", "not_connected"));
    }

    const reqId = this.nextReqId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new RoadboardRequestError("Roadboard request timed out", "timeout"));
      }, this.requestTimeoutMs);

      this.pending.set(reqId, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });

      try {
        sock.send(JSON.stringify({ req_id: reqId, request: req }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(reqId);
        reject(
          new RoadboardRequestError(
            error instanceof Error ? error.message : "Failed to send request",
            "send_failed",
          ),
        );
      }
    });
  }

  dispose(): void {
    this.disposed = true;
    this.clearReconnectTimer();
    this.abortInFlightConnect();
    this.closeSocketQuietly(this.socket);
    this.rejectAllPending("Roadboard client disposed");
    this.stateListeners.clear();
    this.eventListeners.clear();
  }

  private scheduleReconnect(): void {
    if (this.disposed) return;
    if (!this.hasStoredToken()) return;
    if (this.reconnectTimer !== null) return;

    const index = Math.min(this.reconnectAttempt, this.reconnectDelaysMs.length - 1);
    const delay = this.reconnectDelaysMs[index] ?? 10_000;
    this.reconnectAttempt += 1;

    this.setState({ status: "reconnecting" });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.disposed || !this.hasStoredToken()) return;
      void this.probe({ force: true });
    }, delay);
  }

  private handleUnreachableBeforeHello(params: {
    token: string | null;
    isPairing: boolean;
  }): void {
    if (params.isPairing) {
      this.setState({
        status: this.state.available ? "needs_auth" : "unavailable",
        authError: "Could not reach local Roadboard daemon.",
      });
      return;
    }
    if (this.state.available && params.token) {
      this.consecutiveUnreachableFailures += 1;
      if (this.consecutiveUnreachableFailures < this.maxUnreachableReconnects) {
        this.scheduleReconnect();
      } else {
        this.clearReconnectTimer();
        this.reconnectAttempt = 0;
        this.consecutiveUnreachableFailures = 0;
        this.setState({ available: false, status: "unavailable" });
      }
    } else {
      this.setState({ available: false, status: "unavailable" });
    }
  }

  private connectInternal(params: {
    token: string | null;
    persistOnSuccess: boolean;
    isPairing: boolean;
  }): Promise<boolean> {
    this.abortInFlightConnect();

    const wsUrl = resolveRoadboardWsUrl(this.storage, this.wsUrlOverride);
    if (wsUrl !== this.state.wsUrl) {
      this.setState({ wsUrl });
    }

    this.closeSocketQuietly(this.socket);

    return new Promise<boolean>((resolve) => {
      let settled = false;
      let sawHello = false;
      let authReqId: number | null = null;
      let sock: WebSocketLike | null = null;

      const cancel = (): void => {
        if (sock) {
          this.closeSocketQuietly(sock);
        }
        finish(false);
      };

      const finish = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(handshakeTimer);
        if (this.cancelInFlightConnect === cancel) {
          this.cancelInFlightConnect = null;
        }
        resolve(ok);
      };

      const handshakeTimer = setTimeout(() => {
        if (settled) return;
        this.closeSocketQuietly(sock);
        if (!sawHello) {
          this.handleUnreachableBeforeHello(params);
        } else {
          this.setState({
            status: "needs_auth",
            authError: "Authentication timed out. Run roadboard web-token and try again.",
          });
        }
        finish(false);
      }, this.probeTimeoutMs);

      this.cancelInFlightConnect = cancel;

      try {
        sock = this.createWebSocket(wsUrl);
      } catch {
        clearTimeout(handshakeTimer);
        if (params.isPairing) {
          this.setState({
            status: this.state.available ? "needs_auth" : "unavailable",
            authError: "Could not open WebSocket to local Roadboard daemon.",
          });
        } else {
          this.handleUnreachableBeforeHello(params);
        }
        finish(false);
        return;
      }

      const activeSock = sock;
      this.socket = activeSock;
      this.authenticated = false;

      activeSock.onerror = () => {
        // Silent: browser WS fires error right before close; handle cleanly in onclose
      };

      activeSock.onclose = (event) => {
        if (this.intentionalCloseSockets.has(activeSock)) {
          return;
        }
        if (this.socket === activeSock) {
          this.socket = null;
        }
        const wasAuthenticated = this.authenticated;
        this.authenticated = false;
        this.rejectAllPending("Roadboard connection closed");

        const code = event?.code ?? 0;

        if (!settled) {
          if (code === 4401) {
            safeRemoveItem(this.storage, TOKEN_STORAGE_KEY);
            this.setState({
              available: true,
              status: "needs_auth",
              authError: "Invalid or expired token. Run roadboard web-token to generate a fresh token.",
            });
            finish(false);
            return;
          }

          if (!sawHello) {
            this.handleUnreachableBeforeHello(params);
          } else if (params.token) {
            if (params.isPairing) {
              this.setState({
                status: "needs_auth",
                authError: "Connection closed before authentication completed.",
              });
            } else {
              this.scheduleReconnect();
            }
          }
          finish(false);
          return;
        }

        // Socket closed after being connected
        if (code === 4401) {
          safeRemoveItem(this.storage, TOKEN_STORAGE_KEY);
          this.setState({
            status: "needs_auth",
            authError: "Session rejected by Roadboard (4401). Please pair again.",
          });
          return;
        }

        if (wasAuthenticated && !this.disposed && this.hasStoredToken()) {
          this.scheduleReconnect();
        }
      };

      activeSock.onmessage = (event) => {
        if (typeof event.data !== "string") return;
        let frame: RbServerFrame;
        try {
          frame = JSON.parse(event.data) as RbServerFrame;
        } catch {
          return;
        }

        // 1. Server greeting frame
        if (!sawHello && frame.event === "hello" && frame.ok) {
          const hello = frame.result as RbHelloResult | undefined;
          if (!hello || hello.server !== "roadboard") {
            this.closeSocketQuietly(activeSock);
            this.setState({ available: false, status: "unavailable" });
            finish(false);
            return;
          }
          sawHello = true;
          this.consecutiveUnreachableFailures = 0;
          this.setState({
            available: true,
            serverVersion: hello.version ?? null,
          });

          if (hello.auth_required === false) {
            this.authenticated = true;
            this.reconnectAttempt = 0;
            this.setState({
              available: true,
              status: "connected",
              authError: null,
            });
            finish(true);
            return;
          }

          if (!params.token) {
            // Daemon detected, no token yet: cleanly close probe socket and enter needs_auth
            this.closeSocketQuietly(activeSock);
            this.setState({
              available: true,
              status: "needs_auth",
              authError: null,
            });
            finish(false);
            return;
          }

          authReqId = this.nextReqId++;
          try {
            activeSock.send(JSON.stringify({ req_id: authReqId, auth: { token: params.token } }));
          } catch {
            this.closeSocketQuietly(activeSock);
            this.setState({
              status: "needs_auth",
              authError: "Failed to send authentication frame.",
            });
            finish(false);
          }
          return;
        }

        // 2. Auth response frame
        if (authReqId !== null && frame.id === authReqId) {
          authReqId = null;
          const result = frame.result as RbAuthResult | undefined;
          if (frame.ok && result?.authenticated === true) {
            this.authenticated = true;
            this.reconnectAttempt = 0;
            if (params.persistOnSuccess && params.token) {
              safeSetItem(this.storage, TOKEN_STORAGE_KEY, params.token);
            }
            this.setState({
              available: true,
              status: "connected",
              authError: null,
            });
            finish(true);
            return;
          }

          const message = frame.error?.message || "Invalid token. Run roadboard web-token and paste the new token.";
          safeRemoveItem(this.storage, TOKEN_STORAGE_KEY);
          this.closeSocketQuietly(activeSock);
          this.setState({
            available: true,
            status: "needs_auth",
            authError: message,
          });
          finish(false);
          return;
        }

        // 3. Server push events
        if (frame.id === null && (frame.event === "tree_changed" || frame.event === "run_update")) {
          this.emitEvent(frame.event, frame);
          return;
        }

        // 4. Correlated request responses
        if (typeof frame.id === "number") {
          const entry = this.pending.get(frame.id);
          if (!entry) return;
          this.pending.delete(frame.id);
          clearTimeout(entry.timer);
          if (frame.ok) {
            entry.resolve(frame.result);
          } else {
            entry.reject(
              new RoadboardRequestError(
                frame.error?.message || "Roadboard request failed",
                frame.error?.code,
              ),
            );
          }
        }
      };
    });
  }
}
