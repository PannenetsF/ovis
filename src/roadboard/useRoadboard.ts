import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import {
  RoadboardClient,
  RoadboardRequestError,
  resolveRoadboardWsUrl,
  type RoadboardClientOptions,
} from "./client.ts";
import {
  indexSnapshot,
  markToWireChar,
  type BoardSnapshot,
  type NodeBundle,
  type RbIndexedTree,
  type RbKnownMark,
  type RoadboardConnectionState,
} from "./types.ts";

const REPROBE_MIN_INTERVAL_MS = 10_000;
const LIVE_EVENT_DEBOUNCE_MS = 120;

export const roadboardPayloads = {
  setMark(id: string, mark: RbKnownMark, expected?: RbKnownMark | null): Record<string, unknown> {
    const payload: Record<string, unknown> = {
      type: "set_mark",
      target: { id },
      mark: markToWireChar(mark),
    };
    if (expected) {
      payload.expected = markToWireChar(expected);
    }
    return payload;
  },
  renameTask(id: string, title: string): Record<string, unknown> {
    return { type: "rename_task", id, text: title };
  },
  setDescription(id: string, description: string): Record<string, unknown> {
    return { type: "set_description", id, text: description };
  },
  addTask(parentId: string, title: string, asChild = true): Record<string, unknown> {
    return { type: "add_task", target_id: parentId, text: title, as_child: asChild };
  },
  addChain(title: string, firstTask?: string): Record<string, unknown> {
    const payload: Record<string, unknown> = { type: "add_chain", title };
    if (firstTask && firstTask.trim()) {
      payload.first_task = firstTask.trim();
    }
    return payload;
  },
  deleteTask(id: string, hard = false): Record<string, unknown> {
    return { type: "delete_task", id, hard };
  },
  bindProject(id: string, project: string | null): Record<string, unknown> {
    return { type: "bind_project", id, project: project ?? "" };
  },
  bindMachine(id: string, machine: string | null): Record<string, unknown> {
    return { type: "bind_machine", id, machine: machine ?? "" };
  },
  bindCwd(id: string, cwd: string | null, machine?: string | null): Record<string, unknown> {
    const payload: Record<string, unknown> = {
      type: "bind_cwd",
      id,
      cwd: cwd ?? "",
    };
    if (machine && machine.trim()) {
      payload.machine = machine.trim();
    }
    return payload;
  },
  comment(id: string, body: string): Record<string, unknown> {
    return { type: "comment", node_id: id, run_id: null, body };
  },
  handoffToCoordinator(id: string, note?: string): Record<string, unknown> {
    const payload: Record<string, unknown> = {
      type: "handoff_to_coordinator",
      id,
      project: null,
    };
    if (note && note.trim()) {
      payload.note = note.trim();
    }
    return payload;
  },
  dispatchTask(id: string, note?: string): Record<string, unknown> {
    const payload: Record<string, unknown> = { type: "dispatch", id };
    if (note && note.trim()) {
      payload.note = note.trim();
    }
    return payload;
  },
  focusCoordinator(id: string): Record<string, unknown> {
    return { type: "focus_coordinator", id };
  },
};

export interface UseRoadboardResult {
  connection: RoadboardConnectionState;
  available: boolean;
  connected: boolean;
  snapshot: BoardSnapshot | null;
  tree: RbIndexedTree | null;
  loadingSnapshot: boolean;
  snapshotError: string | null;
  bundles: Readonly<Record<string, NodeBundle>>;
  loadingBundleId: string | null;
  bundleErrors: Readonly<Record<string, string>>;
  pairWithToken: (rawToken: string) => Promise<void>;
  disconnectAndForgetToken: () => void;
  refreshSnapshot: () => Promise<BoardSnapshot | null>;
  loadNodeBundle: (nodeId: string, options?: { force?: boolean; probeBinding?: boolean }) => Promise<NodeBundle | null>;
  setActiveBundleId: (nodeId: string | null) => void;
  request: <T>(req: Record<string, unknown>) => Promise<T>;
  setMark: (id: string, mark: RbKnownMark, expected?: RbKnownMark | null) => Promise<void>;
  renameTask: (id: string, title: string) => Promise<void>;
  setDescription: (id: string, description: string) => Promise<void>;
  addTask: (parentId: string, title: string, asChild?: boolean) => Promise<unknown>;
  addChain: (title: string, firstTask?: string) => Promise<unknown>;
  deleteTask: (id: string, hard?: boolean) => Promise<void>;
  bindProject: (id: string, project: string | null) => Promise<void>;
  bindMachine: (id: string, machine: string | null) => Promise<void>;
  bindCwd: (id: string, cwd: string | null, machine?: string | null) => Promise<void>;
  comment: (id: string, body: string) => Promise<void>;
  handoffToCoordinator: (id: string, note?: string) => Promise<unknown>;
  dispatchTask: (id: string, note?: string) => Promise<unknown>;
  focusCoordinator: (id: string) => Promise<unknown>;
}

export function useRoadboard(options?: RoadboardClientOptions): UseRoadboardResult {
  const clientRef = useRef<RoadboardClient | null>(null);
  const optionsRef = useRef<RoadboardClientOptions | undefined>(options);
  optionsRef.current = options;

  const [connection, setConnection] = useState<RoadboardConnectionState>(() => ({
    available: false,
    status: "probing",
    authError: null,
    serverVersion: null,
    wsUrl: resolveRoadboardWsUrl(options?.storage, options?.wsUrl),
  }));
  const [snapshot, setSnapshot] = useState<BoardSnapshot | null>(null);
  const [loadingSnapshot, setLoadingSnapshot] = useState(false);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const [bundles, setBundles] = useState<Record<string, NodeBundle>>({});
  const [loadingBundleId, setLoadingBundleId] = useState<string | null>(null);
  const [bundleErrors, setBundleErrors] = useState<Record<string, string>>({});

  const bundlesRef = useRef<Record<string, NodeBundle>>(bundles);
  bundlesRef.current = bundles;
  const activeBundleIdRef = useRef<string | null>(null);
  const snapshotInFlightRef = useRef<Promise<BoardSnapshot | null> | null>(null);
  const eventDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const tree = useMemo(() => (snapshot ? indexSnapshot(snapshot) : null), [snapshot]);

  const request = useCallback(<T,>(req: Record<string, unknown>): Promise<T> => {
    const client = clientRef.current;
    if (!client) {
      return Promise.reject(new RoadboardRequestError("Not connected to Roadboard", "not_connected"));
    }
    return client.request<T>(req);
  }, []);

  const refreshSnapshot = useCallback(async (): Promise<BoardSnapshot | null> => {
    const client = clientRef.current;
    if (!client || client.getState().status !== "connected") return null;
    if (snapshotInFlightRef.current) return snapshotInFlightRef.current;

    setLoadingSnapshot(true);
    setSnapshotError(null);
    const task = client
      .request<BoardSnapshot>({ type: "get_board_snapshot" })
      .then((next) => {
        setSnapshot(next);
        setSnapshotError(null);
        return next;
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "Failed to load Roadboard snapshot";
        setSnapshotError(message);
        return null;
      })
      .finally(() => {
        setLoadingSnapshot(false);
        if (snapshotInFlightRef.current === task) {
          snapshotInFlightRef.current = null;
        }
      });

    snapshotInFlightRef.current = task;
    return task;
  }, []);

  const loadNodeBundle = useCallback(
    async (
      nodeId: string,
      opts: { force?: boolean; probeBinding?: boolean } = {},
    ): Promise<NodeBundle | null> => {
      const client = clientRef.current;
      if (!nodeId || !client || client.getState().status !== "connected") return null;
      if (!opts.force && bundlesRef.current[nodeId]) {
        return bundlesRef.current[nodeId] ?? null;
      }

      setLoadingBundleId(nodeId);
      try {
        const bundle = await client.request<NodeBundle>({
          type: "get_node_bundle",
          id: nodeId,
          probe_binding: Boolean(opts.probeBinding),
        });
        setBundles((prev) => ({ ...prev, [nodeId]: bundle }));
        setBundleErrors((prev) => {
          if (!(nodeId in prev)) return prev;
          const next = { ...prev };
          delete next[nodeId];
          return next;
        });
        return bundle;
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : "Failed to load node details";
        setBundleErrors((prev) => ({ ...prev, [nodeId]: message }));
        return null;
      } finally {
        setLoadingBundleId((prev) => (prev === nodeId ? null : prev));
      }
    },
    [],
  );

  const setActiveBundleId = useCallback((nodeId: string | null) => {
    activeBundleIdRef.current = nodeId;
  }, []);

  const invalidateAllBundlesAndRefreshActive = useCallback(() => {
    setBundles({});
    const activeId = activeBundleIdRef.current;
    if (activeId) {
      void loadNodeBundle(activeId, { force: true });
    }
  }, [loadNodeBundle]);

  // Create RoadboardClient inside useEffect so React StrictMode double-invocation gets a fresh instance
  useEffect(() => {
    const client = new RoadboardClient(optionsRef.current);
    clientRef.current = client;
    setConnection(client.getState());

    const unsubState = client.subscribeState((next) => {
      setConnection(next);
      if (next.status === "needs_auth") {
        setSnapshot(null);
        setBundles({});
      }
    });

    const unsubEvent = client.subscribeEvent(() => {
      if (eventDebounceRef.current !== null) {
        clearTimeout(eventDebounceRef.current);
      }
      eventDebounceRef.current = setTimeout(() => {
        eventDebounceRef.current = null;
        void refreshSnapshot();
        invalidateAllBundlesAndRefreshActive();
      }, LIVE_EVENT_DEBOUNCE_MS);
    });

    void client.probe();

    const reprobe = (): void => {
      const current = client.getState();
      if (!current.available || current.status === "unavailable") {
        void client.probe({ minIntervalMs: REPROBE_MIN_INTERVAL_MS });
      }
    };

    window.addEventListener("focus", reprobe);
    window.addEventListener("online", reprobe);

    return () => {
      unsubState();
      unsubEvent();
      window.removeEventListener("focus", reprobe);
      window.removeEventListener("online", reprobe);
      if (eventDebounceRef.current !== null) {
        clearTimeout(eventDebounceRef.current);
        eventDebounceRef.current = null;
      }
      snapshotInFlightRef.current = null;
      client.dispose();
      if (clientRef.current === client) {
        clientRef.current = null;
      }
    };
  }, [invalidateAllBundlesAndRefreshActive, refreshSnapshot]);

  // Fetch initial snapshot when connection becomes authenticated
  useEffect(() => {
    if (connection.status === "connected") {
      void refreshSnapshot();
      const activeId = activeBundleIdRef.current;
      if (activeId) {
        void loadNodeBundle(activeId, { force: true });
      }
    }
  }, [connection.status, loadNodeBundle, refreshSnapshot]);

  const pairWithToken = useCallback(async (rawToken: string): Promise<void> => {
    const client = clientRef.current;
    if (!client) {
      throw new RoadboardRequestError("Roadboard client is not ready", "not_connected");
    }
    await client.pairWithToken(rawToken);
  }, []);

  const disconnectAndForgetToken = useCallback((): void => {
    clientRef.current?.disconnectAndForgetToken();
    setSnapshot(null);
    setBundles({});
    setSnapshotError(null);
  }, []);

  const afterMutation = useCallback(
    async (nodeId?: string): Promise<void> => {
      await refreshSnapshot();
      if (nodeId) {
        await loadNodeBundle(nodeId, { force: true });
      } else if (activeBundleIdRef.current) {
        await loadNodeBundle(activeBundleIdRef.current, { force: true });
      }
    },
    [loadNodeBundle, refreshSnapshot],
  );

  const setMark = useCallback(
    async (id: string, mark: RbKnownMark, expected?: RbKnownMark | null): Promise<void> => {
      await request(roadboardPayloads.setMark(id, mark, expected));
      await afterMutation(id);
    },
    [afterMutation, request],
  );

  const renameTask = useCallback(
    async (id: string, title: string): Promise<void> => {
      await request(roadboardPayloads.renameTask(id, title));
      await afterMutation(id);
    },
    [afterMutation, request],
  );

  const setDescription = useCallback(
    async (id: string, description: string): Promise<void> => {
      await request(roadboardPayloads.setDescription(id, description));
      await afterMutation(id);
    },
    [afterMutation, request],
  );

  const addTask = useCallback(
    async (parentId: string, title: string, asChild = true): Promise<unknown> => {
      const res = await request(roadboardPayloads.addTask(parentId, title, asChild));
      await afterMutation();
      return res;
    },
    [afterMutation, request],
  );

  const addChain = useCallback(
    async (title: string, firstTask?: string): Promise<unknown> => {
      const res = await request(roadboardPayloads.addChain(title, firstTask));
      await afterMutation();
      return res;
    },
    [afterMutation, request],
  );

  const deleteTask = useCallback(
    async (id: string, hard = false): Promise<void> => {
      await request(roadboardPayloads.deleteTask(id, hard));
      setBundles((prev) => {
        if (!(id in prev)) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
      await afterMutation();
    },
    [afterMutation, request],
  );

  const bindProject = useCallback(
    async (id: string, project: string | null): Promise<void> => {
      await request(roadboardPayloads.bindProject(id, project));
      await afterMutation(id);
    },
    [afterMutation, request],
  );

  const bindMachine = useCallback(
    async (id: string, machine: string | null): Promise<void> => {
      await request(roadboardPayloads.bindMachine(id, machine));
      await afterMutation(id);
    },
    [afterMutation, request],
  );

  const bindCwd = useCallback(
    async (id: string, cwd: string | null, machine?: string | null): Promise<void> => {
      await request(roadboardPayloads.bindCwd(id, cwd, machine));
      await afterMutation(id);
    },
    [afterMutation, request],
  );

  const comment = useCallback(
    async (id: string, body: string): Promise<void> => {
      await request(roadboardPayloads.comment(id, body));
      await afterMutation(id);
    },
    [afterMutation, request],
  );

  const handoffToCoordinator = useCallback(
    async (id: string, note?: string): Promise<unknown> => {
      const res = await request(roadboardPayloads.handoffToCoordinator(id, note));
      await afterMutation(id);
      return res;
    },
    [afterMutation, request],
  );

  const dispatchTask = useCallback(
    async (id: string, note?: string): Promise<unknown> => {
      const res = await request(roadboardPayloads.dispatchTask(id, note));
      await afterMutation(id);
      return res;
    },
    [afterMutation, request],
  );

  const focusCoordinator = useCallback(
    async (id: string): Promise<unknown> => {
      return request(roadboardPayloads.focusCoordinator(id));
    },
    [request],
  );

  return {
    connection,
    available: connection.available,
    connected: connection.status === "connected",
    snapshot,
    tree,
    loadingSnapshot,
    snapshotError,
    bundles,
    loadingBundleId,
    bundleErrors,
    pairWithToken,
    disconnectAndForgetToken,
    refreshSnapshot,
    loadNodeBundle,
    setActiveBundleId,
    request,
    setMark,
    renameTask,
    setDescription,
    addTask,
    addChain,
    deleteTask,
    bindProject,
    bindMachine,
    bindCwd,
    comment,
    handoffToCoordinator,
    dispatchTask,
    focusCoordinator,
  };
}

export interface UseRoadboardWorkspaceParams {
  inboxOn: boolean;
  machinesRef: RefObject<readonly { id: string; snapshot?: { panes: readonly { pane_id: string }[] } | null }[]>;
  selectTarget: (machineId: string, paneId: string) => void;
}

export interface UseRoadboardWorkspaceResult {
  roadboard: UseRoadboardResult;
  open: boolean;
  shown: boolean;
  setOpen: Dispatch<SetStateAction<boolean>>;
  close: () => void;
  toggle: () => void;
  focusOvisPane: (paneId: string) => boolean;
}

export function useRoadboardWorkspace({
  inboxOn,
  machinesRef,
  selectTarget,
}: UseRoadboardWorkspaceParams): UseRoadboardWorkspaceResult {
  const roadboard = useRoadboard();
  const [open, setOpen] = useState(false);
  const shown = open && !inboxOn;
  const close = useCallback(() => setOpen(false), []);
  const toggle = useCallback(() => setOpen((prev) => !prev), []);
  const selectTargetRef = useRef(selectTarget);
  selectTargetRef.current = selectTarget;
  usePhoneSheetBack(close, shown);

  const focusOvisPane = useCallback(
    (paneId: string): boolean => {
      const list = machinesRef.current ?? [];
      const ordered = [
        ...list.filter((machine) => machine.id === "local"),
        ...list.filter((machine) => machine.id !== "local"),
      ];
      const hit = ordered.find((machine) =>
        machine.snapshot?.panes.some((pane) => pane.pane_id === paneId),
      );
      if (!hit) return false;
      setOpen(false);
      selectTargetRef.current(hit.id, paneId);
      return true;
    },
    [machinesRef],
  );

  return { roadboard, open, shown, setOpen, close, toggle, focusOvisPane };
}
