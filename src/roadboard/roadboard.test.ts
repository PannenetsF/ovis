import { describe, expect, test } from "bun:test";
import {
  DEFAULT_WS_URL,
  RoadboardClient,
  RoadboardRequestError,
  TOKEN_STORAGE_KEY,
  WS_URL_STORAGE_KEY,
  resolveRoadboardWsUrl,
  type StorageLike,
  type WebSocketLike,
} from "./client.ts";
import {
  RB_STATES,
  ancestorsOf,
  computeFilterVisibility,
  descendantsOf,
  hotkeyToMark,
  indexSnapshot,
  isFilterActive,
  markToWireChar,
  normalizeMark,
  rollupNode,
  stripDescHeading,
  type BoardSnapshot,
} from "./types.ts";
import { roadboardPayloads } from "./useRoadboard.ts";

function makeMemoryStorage(initial: Record<string, string> = {}): StorageLike & {
  dump(): Record<string, string>;
} {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key, value) {
      map.set(key, value);
    },
    removeItem(key) {
      map.delete(key);
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

class FakeWebSocket implements WebSocketLike {
  readyState = 0; // CONNECTING
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null = null;
  readonly sent: string[] = [];
  readonly url: string;
  closed = false;
  closeCode: number | undefined;

  constructor(url: string) {
    this.url = url;
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code = 1000, reason = ""): void {
    if (this.closed) return;
    this.closed = true;
    this.closeCode = code;
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  receive(frame: unknown): void {
    this.onmessage?.({ data: typeof frame === "string" ? frame : JSON.stringify(frame) });
  }

  fail(code = 1006, reason = "connection refused"): void {
    this.readyState = 3;
    this.onerror?.({});
    this.onclose?.({ code, reason });
  }
}

function flushMicrotasks(): Promise<void> {
  return Promise.resolve().then(() => Promise.resolve());
}

function makeSampleSnapshot(): BoardSnapshot {
  return {
    meta: {
      path: "/tmp/roadmap.md",
      vault_name: "Roadboard Test",
      mtime_ms: 1700000000000,
      size: 2048,
      details_dir: "/tmp/details",
    },
    defaults: {
      harness: "claude",
      cwd: "/tmp/work",
      default_timeout_minutes: 30,
    },
    projects: ["ovis", { slug: "herdr", summary: "Herdr project" }],
    machines: ["macbook", { id: 2, label: "boe-dev", target: "boe", enabled: true }],
    tree: {
      title: "Roadboard Test",
      chains: [
        {
          title: "Web Integration",
          detail_id: "c1",
          line: 4,
          children: [
            {
              id: "g1",
              kind: "Group",
              mark: null,
              text: "Client Layer",
              line: 5,
              children: [
                {
                  id: "r01",
                  kind: "Task",
                  text: "!!! Implement WS client",
                  mark: "Done",
                  line: 6,
                  children: [
                    {
                      id: "r02",
                      kind: "Task",
                      text: "Handle 4401 auth rejection",
                      mark: "Started",
                      line: 7,
                      children: [],
                    },
                    {
                      id: "r03",
                      kind: "Task",
                      text: "Drop deprecated polling",
                      mark: "Cancelled",
                      line: 8,
                      children: [],
                    },
                  ],
                },
                {
                  id: "r04",
                  kind: "Task",
                  text: "Add unit tests",
                  mark: "Ready",
                  line: 9,
                  children: [],
                },
              ],
            },
          ],
        },
        {
          title: "Daemon Protocol",
          line: 14,
          children: [
            {
              id: "r05",
              kind: "Task",
              text: "Verify hello frame",
              mark: "Blocked",
              line: 15,
              children: [],
            },
          ],
        },
      ],
    },
    node_summaries: {
      c1: {
        own_project: "ovis",
        has_detail: true,
        has_description: false,
      },
      r01: {
        own_machine: "boe-dev",
        own_cwd: "/srv/ovis",
        comment_count: 2,
        latest_run: {
          id: 11,
          node_id: "r01",
          stage: "implement",
          harness: "claude",
          status: "running",
          outcome: null,
          pane_id: "w1:p9",
          result_summary: "Writing client tests",
          started_at: "2026-11-25T10:00:00Z",
        },
        latest_handoff: {
          id: 3,
          node_id: "r01",
          project: "ovis",
          pane_id: "w1:p2",
          machine: "boe-dev",
          created_at: "2026-11-25T09:55:00Z",
        },
        has_detail: true,
        has_description: true,
      },
      r04: {
        own_project: "herdr",
        has_detail: true,
        has_description: false,
      },
    },
  };
}

describe("roadboard types and tree model", () => {
  test("normalizes all 7 marks, wire chars, and hotkeys", () => {
    expect(RB_STATES).toHaveLength(7);
    expect(normalizeMark("Open")).toBe("Open");
    expect(normalizeMark("Ready")).toBe("Ready");
    expect(normalizeMark("Started")).toBe("Started");
    expect(normalizeMark("Review")).toBe("Review");
    expect(normalizeMark("Blocked")).toBe("Blocked");
    expect(normalizeMark("Done")).toBe("Done");
    expect(normalizeMark("Cancelled")).toBe("Cancelled");
    expect(normalizeMark({ Unknown: "~" })).toBe("Open");
    expect(normalizeMark(null)).toBe("Open");
    expect(normalizeMark(undefined)).toBe("Open");

    expect(markToWireChar("Open")).toBe(" ");
    expect(markToWireChar("Ready")).toBe(">");
    expect(markToWireChar("Started")).toBe("/");
    expect(markToWireChar("Review")).toBe("?");
    expect(markToWireChar("Blocked")).toBe("!");
    expect(markToWireChar("Done")).toBe("x");
    expect(markToWireChar("Cancelled")).toBe("-");

    expect(hotkeyToMark("0")).toBe("Open");
    expect(hotkeyToMark("1")).toBe("Ready");
    expect(hotkeyToMark("2")).toBe("Started");
    expect(hotkeyToMark("3")).toBe("Review");
    expect(hotkeyToMark("4")).toBe("Blocked");
    expect(hotkeyToMark("5")).toBe("Done");
    expect(hotkeyToMark("6")).toBe("Cancelled");
    expect(hotkeyToMark("9")).toBeNull();
  });

  test("preserves strict Chain -> Group -> Task hierarchy without fusing single-group chains", () => {
    const indexed = indexSnapshot(makeSampleSnapshot());
    expect(indexed.root.children).toHaveLength(2);

    const chain1 = indexed.root.children[0]!;
    expect(chain1.kind).toBe("Chain");
    expect(chain1.text).toBe("Web Integration");
    expect(chain1.line).toBe(5); // 1-based line + 1

    // Single child group inside Chain must remain distinct
    expect(chain1.children).toHaveLength(1);
    const group1 = chain1.children[0]!;
    expect(group1.kind).toBe("Group");
    expect(group1.text).toBe("Client Layer");
    expect(group1.line).toBe(6);
    expect(group1.parentKey).toBe(chain1.key);

    const r01 = indexed.byId.get("r01")!;
    expect(r01.kind).toBe("Task");
    expect(r01.priority).toBe(true);
    expect(r01.parentKey).toBe(group1.key);
    expect(r01.effectiveProject).toBe("ovis");
    expect(r01.projectInheritedFrom).toBe("c1");
    expect(r01.commentCount).toBe(2);
    expect(r01.runCount).toBe(1);
    expect(r01.latestRunId).toBe(11);
    expect(r01.latestRunStatus).toBe("running");
    expect(r01.ownMachine).toBe("boe-dev");
    expect(r01.ownCwd).toBe("/srv/ovis");
    expect(r01.handoffPane).toBe("w1:p2");
    expect(r01.hasDescription).toBe(true);

    const r04 = indexed.byId.get("r04")!;
    expect(r04.ownProject).toBe("herdr");
    expect(r04.effectiveProject).toBe("herdr");
    expect(r04.projectInheritedFrom).toBeNull();

    expect(indexed.projects).toEqual(["herdr", "ovis"]);
    expect(indexed.machines).toEqual(["macbook", "boe-dev"]);
  });

  test("computes done/nonCancelled rollups excluding Cancelled tasks", () => {
    const indexed = indexSnapshot(makeSampleSnapshot());
    // Tasks: r01 (Done), r02 (Started), r03 (Cancelled), r04 (Ready), r05 (Blocked)
    expect(indexed.stats.total).toBe(5);
    expect(indexed.stats.done).toBe(1);
    expect(indexed.stats.cancelled).toBe(1);
    expect(indexed.stats.nonCancelled).toBe(4);
    expect(indexed.stats.active).toBe(3);

    const chain1 = indexed.root.children[0]!;
    const chainRollup = rollupNode(chain1);
    // Descendants of chain1: r01 (Done), r02 (Started), r03 (Cancelled), r04 (Ready)
    expect(chainRollup.total).toBe(4);
    expect(chainRollup.done).toBe(1);
    expect(chainRollup.cancelled).toBe(1);
    expect(chainRollup.nonCancelled).toBe(3);
    expect(chainRollup.started).toBe(1);

    const r01 = indexed.byId.get("r01")!;
    const r01Rollup = rollupNode(r01);
    // Descendants of r01: r02 (Started), r03 (Cancelled)
    expect(r01Rollup.total).toBe(2);
    expect(r01Rollup.done).toBe(0);
    expect(r01Rollup.cancelled).toBe(1);
    expect(r01Rollup.nonCancelled).toBe(1);
    expect(r01Rollup.started).toBe(1);

    const r02 = indexed.byId.get("r02")!;
    const ancestors = ancestorsOf(indexed, r02);
    expect(ancestors.map((n) => n.kind)).toEqual(["Chain", "Group", "Task"]);
    const descendants = descendantsOf(r01);
    expect(descendants.map((n) => n.id)).toEqual(["r02", "r03"]);
  });

  test("preserves ancestor context when filtering by status, chain, or project", () => {
    const indexed = indexSnapshot(makeSampleSnapshot());
    const criteria = {
      status: "Started" as const,
      chainIndex: null,
      project: null,
    };
    expect(isFilterActive(criteria)).toBe(true);

    const vis = computeFilterVisibility(indexed, criteria);
    const r02 = indexed.byId.get("r02")!;
    const r01 = indexed.byId.get("r01")!;
    const group1 = indexed.byKey.get(r01.parentKey!)!;
    const chain1 = indexed.byKey.get(group1.parentKey!)!;
    const r04 = indexed.byId.get("r04")!;
    const r05 = indexed.byId.get("r05")!;

    expect(vis.directMatches.has(r02.key)).toBe(true);
    expect(vis.visibleKeys.has(r02.key)).toBe(true);
    // Ancestors remain visible as context
    expect(vis.visibleKeys.has(r01.key)).toBe(true);
    expect(vis.visibleKeys.has(group1.key)).toBe(true);
    expect(vis.visibleKeys.has(chain1.key)).toBe(true);
    // Unrelated tasks are hidden
    expect(vis.visibleKeys.has(r04.key)).toBe(false);
    expect(vis.visibleKeys.has(r05.key)).toBe(false);
  });

  test("strips redundant leading Description heading", () => {
    expect(stripDescHeading("## Description\n\nBody text")).toBe("Body text");
    expect(stripDescHeading("# description\nBody")).toBe("Body");
    expect(stripDescHeading("## Notes\nKeep me")).toBe("## Notes\nKeep me");
  });

  test("includes ID-less tasks in allTasks, stats, and filter visibility without polluting byId", () => {
    const snap = makeSampleSnapshot();
    snap.tree.chains[1]!.children.push({
      id: null,
      kind: "Task",
      text: "Unnumbered draft task",
      mark: "Review",
      line: 20,
      children: [],
    });

    const indexed = indexSnapshot(snap);
    expect(indexed.stats.total).toBe(6);
    expect(indexed.stats.counts.Review).toBe(1);
    const idless = indexed.allTasks.find((t) => t.id === null);
    expect(idless).toBeDefined();
    expect(idless?.key).toBe("t:1:21");
    expect(indexed.byKey.get("t:1:21")).toBe(idless);
    expect(indexed.byId.has("t:1:21")).toBe(false);

    const vis = computeFilterVisibility(indexed, {
      status: "Review",
      chainIndex: null,
      project: null,
    });
    expect(vis.directMatches.has(idless!.key)).toBe(true);
    expect(vis.visibleKeys.has(idless!.key)).toBe(true);
    expect(vis.visibleKeys.has("c:1")).toBe(true);
  });

  test("builds wire payloads matching roadboard/src/protocol.rs", () => {
    expect(roadboardPayloads.setMark("r01", "Done", "Started")).toEqual({
      type: "set_mark",
      target: { id: "r01" },
      mark: "x",
      expected: "/",
    });
    expect(roadboardPayloads.renameTask("r01", "New title")).toEqual({
      type: "rename_task",
      id: "r01",
      text: "New title",
    });
    expect(roadboardPayloads.setDescription("r01", "Details")).toEqual({
      type: "set_description",
      id: "r01",
      text: "Details",
    });
    expect(roadboardPayloads.addTask("r01", "Subtask")).toEqual({
      type: "add_task",
      target_id: "r01",
      text: "Subtask",
      as_child: true,
    });
    expect(roadboardPayloads.addTask("r01", "Sibling", false)).toEqual({
      type: "add_task",
      target_id: "r01",
      text: "Sibling",
      as_child: false,
    });
    expect(roadboardPayloads.deleteTask("r01")).toEqual({
      type: "delete_task",
      id: "r01",
      hard: false,
    });
    expect(roadboardPayloads.comment("r01", "Looks good")).toEqual({
      type: "comment",
      node_id: "r01",
      run_id: null,
      body: "Looks good",
    });
    expect(roadboardPayloads.handoffToCoordinator("r01", "  Focus on CSP  ")).toEqual({
      type: "handoff_to_coordinator",
      id: "r01",
      project: null,
      note: "Focus on CSP",
    });
    expect(roadboardPayloads.dispatchTask("r01", "  Run tests  ")).toEqual({
      type: "dispatch",
      id: "r01",
      note: "Run tests",
    });
    expect(roadboardPayloads.bindCwd("r01", "/srv/ovis", "boe-dev")).toEqual({
      type: "bind_cwd",
      id: "r01",
      cwd: "/srv/ovis",
      machine: "boe-dev",
    });
    expect(roadboardPayloads.bindCwd("r01", "/tmp/ovis")).toEqual({
      type: "bind_cwd",
      id: "r01",
      cwd: "/tmp/ovis",
    });
    expect(roadboardPayloads.bindProject("r01", "ovis")).toEqual({
      type: "bind_project",
      id: "r01",
      project: "ovis",
    });
    expect(roadboardPayloads.bindMachine("r01", "boe-dev")).toEqual({
      type: "bind_machine",
      id: "r01",
      machine: "boe-dev",
    });
  });
});

describe("RoadboardClient wire protocol", () => {
  test("resolves default and overridden WS URLs", () => {
    const storage = makeMemoryStorage();
    expect(resolveRoadboardWsUrl(storage)).toBe(DEFAULT_WS_URL);
    storage.setItem(WS_URL_STORAGE_KEY, "ws://127.0.0.1:9999/ws");
    expect(resolveRoadboardWsUrl(storage)).toBe("ws://127.0.0.1:9999/ws");
    expect(resolveRoadboardWsUrl(storage, "ws://127.0.0.1:8888/ws")).toBe("ws://127.0.0.1:8888/ws");
  });

  test("silent probe reports unavailable when daemon is not reachable", async () => {
    const sockets: FakeWebSocket[] = [];
    const storage = makeMemoryStorage();
    const client = new RoadboardClient({
      storage,
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        queueMicrotask(() => ws.fail());
        return ws;
      },
    });

    const found = await client.probe();
    expect(found).toBe(false);
    expect(client.getState().available).toBe(false);
    expect(client.getState().status).toBe("unavailable");
    expect(sockets).toHaveLength(1);
    client.dispose();
  });

  test("probe detects local daemon requiring auth when no token is stored", async () => {
    const sockets: FakeWebSocket[] = [];
    const storage = makeMemoryStorage();
    const client = new RoadboardClient({
      storage,
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        queueMicrotask(() => {
          ws.open();
          ws.receive({
            id: null,
            ok: true,
            event: "hello",
            result: { server: "roadboard", version: "0.4.2", protocol: 1, auth_required: true },
          });
        });
        return ws;
      },
    });

    const found = await client.probe();
    expect(found).toBe(true);
    expect(client.getState().available).toBe(true);
    expect(client.getState().status).toBe("needs_auth");
    expect(client.getState().serverVersion).toBe("0.4.2");
    expect(storage.getItem(TOKEN_STORAGE_KEY)).toBeNull();
    client.dispose();
  });

  test("pairWithToken authenticates, persists token only after authenticated:true, and serves requests + events", async () => {
    const sockets: FakeWebSocket[] = [];
    const storage = makeMemoryStorage();
    const client = new RoadboardClient({
      storage,
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });

    const pairPromise = client.pairWithToken("secret-tok-123");
    expect(sockets).toHaveLength(1);
    const ws = sockets[0]!;

    // Token must NOT be persisted before authentication succeeds
    expect(storage.getItem(TOKEN_STORAGE_KEY)).toBeNull();

    ws.open();
    ws.receive({
      id: null,
      ok: true,
      event: "hello",
      result: { server: "roadboard", version: "0.5.0", protocol: 1, auth_required: true },
    });

    await flushMicrotasks();
    expect(ws.sent).toHaveLength(1);
    const authFrame = JSON.parse(ws.sent[0]!);
    expect(authFrame.auth).toEqual({ token: "secret-tok-123" });
    expect(typeof authFrame.req_id).toBe("number");
    expect(storage.getItem(TOKEN_STORAGE_KEY)).toBeNull();

    ws.receive({
      id: authFrame.req_id,
      ok: true,
      result: { authenticated: true },
    });

    await pairPromise;
    expect(client.getState().status).toBe("connected");
    expect(client.getState().available).toBe(true);
    expect(storage.getItem(TOKEN_STORAGE_KEY)).toBe("secret-tok-123");

    // Request / response correlation
    const snapPromise = client.request<{ hello: string }>({ type: "get_board_snapshot" });
    const reqFrame = JSON.parse(ws.sent[1]!);
    expect(reqFrame.request).toEqual({ type: "get_board_snapshot" });

    ws.receive({
      id: reqFrame.req_id,
      ok: true,
      result: { hello: "world" },
    });
    expect(await snapPromise).toEqual({ hello: "world" });

    // Error response rejects with RoadboardRequestError
    const errPromise = client.request({ type: "set_mark", id: "r99", mark: "x" });
    const errReqFrame = JSON.parse(ws.sent[2]!);
    ws.receive({
      id: errReqFrame.req_id,
      ok: false,
      error: { code: "CONFLICT", message: "Mark changed concurrently" },
    });
    await expect(errPromise).rejects.toBeInstanceOf(RoadboardRequestError);

    // Push events
    const seenEvents: string[] = [];
    const unsub = client.subscribeEvent((event) => seenEvents.push(event));
    ws.receive({ id: null, ok: true, event: "tree_changed" });
    ws.receive({ id: null, ok: true, event: "run_update" });
    expect(seenEvents).toEqual(["tree_changed", "run_update"]);
    unsub();

    // Disconnect & forget token
    client.disconnectAndForgetToken();
    expect(storage.getItem(TOKEN_STORAGE_KEY)).toBeNull();
    expect(client.getState().status).toBe("needs_auth");
    expect(client.getState().available).toBe(true);

    client.dispose();
  });

  test("rejects bad token on close 4401 without persisting token or entering reconnect loop", async () => {
    const sockets: FakeWebSocket[] = [];
    const storage = makeMemoryStorage({ [TOKEN_STORAGE_KEY]: "stale-token" });
    const client = new RoadboardClient({
      storage,
      reconnectDelaysMs: [10],
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });

    const pairPromise = client.pairWithToken("wrong-token");
    const ws = sockets[0]!;
    ws.open();
    ws.receive({
      id: null,
      ok: true,
      event: "hello",
      result: { server: "roadboard", version: "0.5.0", protocol: 1, auth_required: true },
    });
    await flushMicrotasks();

    ws.close(4401, "invalid token");
    await expect(pairPromise).rejects.toThrow(/token|auth/i);

    expect(storage.getItem(TOKEN_STORAGE_KEY)).toBeNull();
    expect(client.getState().status).toBe("needs_auth");
    expect(client.getState().authError).toBeTruthy();
    // Should not spawn additional reconnect sockets
    expect(sockets).toHaveLength(1);

    client.dispose();
  });

  test("re-reads localStorage wsUrl on subsequent probes when no constructor override was passed", async () => {
    const urls: string[] = [];
    const storage = makeMemoryStorage();
    const client = new RoadboardClient({
      storage,
      createWebSocket: (url) => {
        urls.push(url);
        const ws = new FakeWebSocket(url);
        queueMicrotask(() => ws.fail());
        return ws;
      },
    });

    await client.probe({ force: true });
    expect(urls).toEqual([DEFAULT_WS_URL]);

    storage.setItem(WS_URL_STORAGE_KEY, "ws://127.0.0.1:7420/ws");
    await client.probe({ force: true });
    expect(urls).toEqual([DEFAULT_WS_URL, "ws://127.0.0.1:7420/ws"]);
    expect(client.getState().wsUrl).toBe("ws://127.0.0.1:7420/ws");

    client.dispose();
  });

  test("cancels in-flight connect cleanly on disconnectAndForgetToken and pairWithToken", async () => {
    const sockets: FakeWebSocket[] = [];
    const storage = makeMemoryStorage();
    const client = new RoadboardClient({
      storage,
      probeTimeoutMs: 5000,
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });

    const probePromise = client.probe();
    expect(sockets).toHaveLength(1);

    // Cancelling via pairWithToken closes the first socket and resolves old probe false
    const pairPromise = client.pairWithToken("tok-new");
    expect(await probePromise).toBe(false);
    expect(sockets[0]!.closed).toBe(true);
    expect(sockets).toHaveLength(2);

    // Cancelling via disconnectAndForgetToken settles in-flight pairWithToken cleanly
    client.disconnectAndForgetToken();
    await expect(pairPromise).rejects.toBeInstanceOf(RoadboardRequestError);
    expect(sockets[1]!.closed).toBe(true);

    client.dispose();
  });

  test("caps consecutive !sawHello reconnect failures and transitions to unavailable", async () => {
    const sockets: FakeWebSocket[] = [];
    const storage = makeMemoryStorage({ [TOKEN_STORAGE_KEY]: "good-token" });
    let phase: "up" | "down" = "up";

    const client = new RoadboardClient({
      storage,
      reconnectDelaysMs: [5, 5, 5],
      maxUnreachableReconnects: 3,
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        if (phase === "up") {
          queueMicrotask(() => {
            ws.open();
            ws.receive({
              id: null,
              ok: true,
              event: "hello",
              result: { server: "roadboard", version: "0.5.0", protocol: 1, auth_required: true },
            });
          });
        } else {
          queueMicrotask(() => ws.fail());
        }
        return ws;
      },
    });

    const probePromise = client.probe();
    await flushMicrotasks();
    const firstWs = sockets[0]!;
    const authFrame = JSON.parse(firstWs.sent[0]!);
    firstWs.receive({ id: authFrame.req_id, ok: true, result: { authenticated: true } });
    expect(await probePromise).toBe(true);
    expect(client.getState().status).toBe("connected");

    // Daemon stops and socket drops
    phase = "down";
    firstWs.fail(1006, "daemon exited");
    expect(client.getState().status).toBe("reconnecting");

    const deadline = Date.now() + 1000;
    while (client.getState().status !== "unavailable") {
      if (Date.now() > deadline) throw new Error("Roadboard reconnects did not cap out");
      await Bun.sleep(5);
    }

    expect(sockets).toHaveLength(4); // 1 initial + 3 failed reconnects
    expect(client.getState().available).toBe(false);
    expect(client.getState().status).toBe("unavailable");

    client.dispose();
  });
});
