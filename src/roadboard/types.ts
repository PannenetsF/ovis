export type RbKnownMark =
  | "Open"
  | "Ready"
  | "Started"
  | "Review"
  | "Blocked"
  | "Done"
  | "Cancelled";

export type RbWireMark = RbKnownMark | { Unknown: string } | null;

export type RbMarkChar = " " | ">" | "/" | "?" | "!" | "x" | "-";

export interface RbStateMeta {
  key: RbKnownMark;
  char: RbMarkChar;
  label: string;
  hotkey: string;
  color: string;
}

export const RB_STATES: readonly RbStateMeta[] = [
  { key: "Open", char: " ", label: "Open", hotkey: "0", color: "var(--rb-st-open)" },
  { key: "Ready", char: ">", label: "Ready", hotkey: "1", color: "var(--rb-st-ready)" },
  { key: "Started", char: "/", label: "Started", hotkey: "2", color: "var(--rb-st-started)" },
  { key: "Review", char: "?", label: "Review", hotkey: "3", color: "var(--rb-st-review)" },
  { key: "Blocked", char: "!", label: "Blocked", hotkey: "4", color: "var(--rb-st-blocked)" },
  { key: "Done", char: "x", label: "Done", hotkey: "5", color: "var(--rb-st-done)" },
  { key: "Cancelled", char: "-", label: "Cancelled", hotkey: "6", color: "var(--rb-st-cancelled)" },
] as const;

export const RB_STATE_BY_KEY: Readonly<Record<RbKnownMark, RbStateMeta>> = {
  Open: RB_STATES[0]!,
  Ready: RB_STATES[1]!,
  Started: RB_STATES[2]!,
  Review: RB_STATES[3]!,
  Blocked: RB_STATES[4]!,
  Done: RB_STATES[5]!,
  Cancelled: RB_STATES[6]!,
};

export const RB_ACTIVE_MARKS: ReadonlySet<RbKnownMark> = new Set<RbKnownMark>([
  "Open",
  "Ready",
  "Started",
  "Review",
  "Blocked",
]);

export function normalizeMark(mark: RbWireMark | undefined): RbKnownMark {
  if (!mark || typeof mark !== "string") return "Open";
  if (Object.hasOwn(RB_STATE_BY_KEY, mark)) return mark as RbKnownMark;
  return "Open";
}

export function markToWireChar(mark: RbKnownMark): RbMarkChar {
  return RB_STATE_BY_KEY[mark].char;
}

export function hotkeyToMark(key: string): RbKnownMark | null {
  const found = RB_STATES.find((state) => state.hotkey === key);
  return found ? found.key : null;
}

/* ---------- Locked WebSocket Wire DTOs ---------- */

export interface RbHelloResult {
  server: string;
  version?: string;
  protocol?: number;
  auth_required?: boolean;
}

export interface RbAuthResult {
  authenticated: boolean;
}

export interface RbErrorPayload {
  code?: string;
  message: string;
}

export interface RbServerFrame<T = unknown> {
  id: number | null;
  ok: boolean;
  event?: string;
  result?: T;
  error?: RbErrorPayload;
}

export interface RbMeta {
  path?: string;
  mtime_ms?: number;
  size?: number;
  vault_name?: string;
  details_dir?: string;
  title?: string;
  file?: string;
}

export interface RbDefaults {
  harness?: string;
  cwd?: string;
  default_timeout_minutes?: number;
  timeout_minutes?: number;
  machine?: string;
  chains?: unknown[];
}

export interface RbMachineInfo {
  id?: number;
  label?: string;
  name?: string;
  target?: string;
  session?: string | null;
  enabled?: boolean;
  reachable?: boolean | null;
  remote_base?: string | null;
  host?: string;
  projects_root?: string;
  is_local?: boolean;
}

export interface RbProjectInfo {
  slug?: string;
  summary?: string | null;
  name?: string;
  path?: string;
  machine?: string;
  coordinator_pane_id?: string | null;
}

export interface RbNode {
  id: string | null;
  kind: "Task" | "Group";
  mark: RbWireMark;
  text: string;
  line: number;
  children: RbNode[];
}

export interface RbChain {
  title: string;
  note?: string | null;
  detail_id?: string | null;
  line: number;
  children: RbNode[];
}

export interface RbTree {
  title: string;
  chains: RbChain[];
}

export interface RbNodeSummary {
  id?: string;
  own_project?: string | null;
  own_machine?: string | null;
  own_cwd?: string | null;
  comment_count?: number;
  run_count?: number;
  latest_run?: RunDto | null;
  latest_handoff?: CoordinatorHandoffDto | null;
  has_detail?: boolean;
  has_description?: boolean;
  // Backwards-compat fields
  project?: string | null;
  effective_project?: string | null;
  machine?: string | null;
  cwd?: string | null;
  latest_run_id?: number | null;
  latest_run_status?: string | null;
  handoff_pane_id?: string | null;
}

export interface BoardSnapshot {
  meta: RbMeta;
  defaults: RbDefaults;
  machines: (string | RbMachineInfo)[];
  projects: (string | RbProjectInfo)[];
  projects_root?: string | null;
  tree: RbTree;
  node_summaries: Record<string, RbNodeSummary>;
}

export interface RbDetailFrontmatter {
  id?: string;
  project?: string | null;
  machine?: string | null;
  cwd?: string | null;
  [key: string]: unknown;
}

export interface RbNodeDetail {
  path?: string | null;
  abs_path?: string | null;
  exists?: boolean;
  content?: string | null;
  frontmatter?: RbDetailFrontmatter | null;
  description?: string | null;
  body?: string | null;
}

export interface CommentDto {
  id: number;
  node_id: string;
  run_id: number | null;
  author: string;
  body: string;
  created_at: string;
}

export interface RunDto {
  id: number;
  node_id: string;
  stage?: string;
  harness?: string;
  cwd?: string | null;
  pane_id?: string | null;
  pane_label?: string | null;
  status: string;
  started_at?: string | null;
  ended_at?: string | null;
  outcome?: string | null;
  result_summary?: string | null;
  machine?: string | null;
}

export interface CoordinatorHandoffDto {
  id?: number;
  node_id: string;
  project?: string | null;
  machine?: string | null;
  pane_id?: string | null;
  status?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  socket?: string | null;
  session_id?: string | null;
}

export interface ResolvedBinding {
  cwd?: string | null;
  cwd_exists?: boolean | null;
  harness?: string | null;
  timeout_minutes?: number | null;
  machine?: string | null;
  machine_reachable?: boolean | null;
  bound_workspace?: string | null;
  open_workspaces?: string[];
  focused_workspace?: string | null;
  project?: string | null;
  sources?: {
    cwd?: string;
    harness?: string;
    timeout_minutes?: string;
    workspace?: string;
    machine?: string;
    project?: string;
  } | null;
  has_description?: boolean;
  needs_binding?: boolean;
  // Backwards-compat fields
  project_source?: string | null;
  machine_source?: string | null;
  cwd_source?: string | null;
  coordinator_pane_id?: string | null;
  coordinator_running?: boolean | null;
  effective_project?: string | null;
  effective_machine?: string | null;
  effective_cwd?: string | null;
}

export interface NodeBundle {
  id: string;
  detail: RbNodeDetail | null;
  comments: CommentDto[];
  runs: RunDto[];
  handoffs: CoordinatorHandoffDto[];
  binding: ResolvedBinding | null;
}

export type RoadboardConnectionStatus =
  | "probing"
  | "unavailable"
  | "needs_auth"
  | "connecting"
  | "connected"
  | "reconnecting";

export interface RoadboardConnectionState {
  available: boolean;
  status: RoadboardConnectionStatus;
  authError: string | null;
  serverVersion: string | null;
  wsUrl: string;
}

/* ---------- Normalized Client Tree Index ---------- */

export type RbIndexedKind = "Root" | "Chain" | "Group" | "Task";

export interface RbIndexedNode {
  key: string;
  id: string | null;
  kind: RbIndexedKind;
  text: string;
  note: string;
  detailId: string | null;
  mark: RbKnownMark | null;
  rawMark: RbWireMark;
  line: number; // 1-based line number
  parentKey: string | null;
  chainIndex: number;
  priority: boolean;
  ownProject: string | null;
  effectiveProject: string | null;
  projectInheritedFrom: string | null;
  ownMachine: string | null;
  ownCwd: string | null;
  handoffPane: string | null;
  commentCount: number;
  runCount: number;
  latestRunId: number | null;
  latestRunStatus: string | null;
  hasDescription: boolean;
  children: RbIndexedNode[];
}

export interface RbRollup {
  total: number;
  done: number;
  active: number;
  cancelled: number;
  nonCancelled: number;
  started: number;
  blocked: number;
  review: number;
}

export interface RbGlobalStats {
  total: number;
  active: number;
  done: number;
  cancelled: number;
  nonCancelled: number;
  counts: Record<RbKnownMark, number>;
}

export interface RbIndexedTree {
  root: RbIndexedNode;
  byKey: Map<string, RbIndexedNode>;
  byId: Map<string, RbIndexedNode>;
  byDetailId: Map<string, RbIndexedNode>;
  allTasks: RbIndexedNode[];
  projects: string[];
  machines: string[];
  stats: RbGlobalStats;
}

export function extractMachineNames(machines: readonly (string | RbMachineInfo)[] | undefined): string[] {
  if (!machines) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of machines) {
    const name = typeof item === "string" ? item : (item?.label ?? item?.name);
    if (name && !seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

export function extractProjectNames(projects: readonly (string | RbProjectInfo)[] | undefined): string[] {
  if (!projects) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of projects) {
    const name = typeof item === "string" ? item : (item?.slug ?? item?.name);
    if (name && !seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

/**
 * Normalizes a BoardSnapshot into a deterministic indexed tree.
 * Strict Chain (`##`) vs Group (`-`) separation is always preserved — even a chain
 * with a single group child keeps its Chain node and its Group node distinct.
 */
export function indexSnapshot(snapshot: BoardSnapshot): RbIndexedTree {
  const byKey = new Map<string, RbIndexedNode>();
  const byId = new Map<string, RbIndexedNode>();
  const byDetailId = new Map<string, RbIndexedNode>();
  const allTasks: RbIndexedNode[] = [];
  const summaries = snapshot.node_summaries ?? {};

  const root: RbIndexedNode = {
    key: "root",
    id: null,
    kind: "Root",
    text: snapshot.tree?.title || snapshot.meta?.title || snapshot.meta?.vault_name || "Roadmap",
    note: "",
    detailId: null,
    mark: null,
    rawMark: null,
    line: 1,
    parentKey: null,
    chainIndex: -1,
    priority: false,
    ownProject: null,
    effectiveProject: null,
    projectInheritedFrom: null,
    ownMachine: null,
    ownCwd: null,
    handoffPane: null,
    commentCount: 0,
    runCount: 0,
    latestRunId: null,
    latestRunStatus: null,
    hasDescription: false,
    children: [],
  };
  byKey.set(root.key, root);

  const chains = snapshot.tree?.chains ?? [];
  chains.forEach((chain, chainIndex) => {
    const chainSummary = chain.detail_id ? summaries[chain.detail_id] : undefined;
    const chainOwnProject = chainSummary?.own_project ?? chainSummary?.project ?? null;
    const chainNode: RbIndexedNode = {
      key: `c:${chainIndex}`,
      id: null,
      kind: "Chain",
      text: chain.title || `Chain ${chainIndex + 1}`,
      note: chain.note ?? "",
      detailId: chain.detail_id ?? null,
      mark: null,
      rawMark: null,
      line: (chain.line ?? 0) + 1,
      parentKey: root.key,
      chainIndex,
      priority: false,
      ownProject: chainOwnProject,
      effectiveProject: chainOwnProject ?? chainSummary?.effective_project ?? null,
      projectInheritedFrom: null,
      ownMachine: chainSummary?.own_machine ?? chainSummary?.machine ?? null,
      ownCwd: chainSummary?.own_cwd ?? chainSummary?.cwd ?? null,
      handoffPane: chainSummary?.latest_handoff?.pane_id ?? chainSummary?.handoff_pane_id ?? null,
      commentCount: chainSummary?.comment_count ?? 0,
      runCount: chainSummary?.run_count ?? (chainSummary?.latest_run ? 1 : 0),
      latestRunId: chainSummary?.latest_run?.id ?? chainSummary?.latest_run_id ?? null,
      latestRunStatus: chainSummary?.latest_run?.status ?? chainSummary?.latest_run_status ?? null,
      hasDescription: Boolean(chainSummary?.has_description),
      children: [],
    };
    byKey.set(chainNode.key, chainNode);
    if (chainNode.detailId) byDetailId.set(chainNode.detailId, chainNode);
    root.children.push(chainNode);

    const attach = (
      rawNodes: readonly RbNode[] | undefined,
      parent: RbIndexedNode,
      inheritedProject: string | null,
      inheritedFrom: string | null,
    ): void => {
      for (const raw of rawNodes ?? []) {
        const isTask = raw.kind === "Task";
        const line1 = (raw.line ?? 0) + 1;
        const nodeId = raw.id || null;
        const key = isTask
          ? (nodeId ?? `t:${chainIndex}:${line1}`)
          : nodeId
            ? `g:${nodeId}`
            : `g:${chainIndex}:${line1}`;
        const summary = nodeId ? summaries[nodeId] : undefined;
        const ownProject = summary?.own_project ?? summary?.project ?? null;
        const effectiveProject = ownProject ?? summary?.effective_project ?? inheritedProject ?? null;
        const projectInheritedFrom = !ownProject && inheritedProject ? inheritedFrom : null;
        const mark = isTask ? normalizeMark(raw.mark) : null;

        const indexed: RbIndexedNode = {
          key,
          id: nodeId,
          kind: isTask ? "Task" : "Group",
          text: raw.text ?? "",
          note: "",
          detailId: null,
          mark,
          rawMark: isTask ? raw.mark : null,
          line: line1,
          parentKey: parent.key,
          chainIndex,
          priority: isTask && /^!!!\s*/.test(raw.text ?? ""),
          ownProject,
          effectiveProject,
          projectInheritedFrom,
          ownMachine: summary?.own_machine ?? summary?.machine ?? null,
          ownCwd: summary?.own_cwd ?? summary?.cwd ?? null,
          handoffPane: summary?.latest_handoff?.pane_id ?? summary?.handoff_pane_id ?? null,
          commentCount: summary?.comment_count ?? 0,
          runCount: summary?.run_count ?? (summary?.latest_run ? 1 : 0),
          latestRunId: summary?.latest_run?.id ?? summary?.latest_run_id ?? null,
          latestRunStatus: summary?.latest_run?.status ?? summary?.latest_run_status ?? null,
          hasDescription: Boolean(summary?.has_description),
          children: [],
        };

        byKey.set(indexed.key, indexed);
        if (nodeId) {
          byId.set(nodeId, indexed);
        }
        if (isTask) {
          allTasks.push(indexed);
        }
        parent.children.push(indexed);

        const nextProj = ownProject ?? inheritedProject;
        const nextFrom = ownProject ? (nodeId ?? indexed.key) : inheritedFrom;
        attach(raw.children, indexed, nextProj, nextFrom);
      }
    };

    attach(
      chain.children,
      chainNode,
      chainNode.effectiveProject,
      chainNode.detailId ?? chainNode.text,
    );
  });

  const counts: Record<RbKnownMark, number> = {
    Open: 0,
    Ready: 0,
    Started: 0,
    Review: 0,
    Blocked: 0,
    Done: 0,
    Cancelled: 0,
  };
  let done = 0;
  let active = 0;
  let cancelled = 0;
  for (const task of allTasks) {
    const m = task.mark ?? "Open";
    counts[m] += 1;
    if (m === "Done") done += 1;
    else if (m === "Cancelled") cancelled += 1;
    else active += 1;
  }

  const projectSet = new Set<string>(extractProjectNames(snapshot.projects));
  for (const task of allTasks) {
    if (task.effectiveProject) projectSet.add(task.effectiveProject);
  }

  return {
    root,
    byKey,
    byId,
    byDetailId,
    allTasks,
    projects: [...projectSet].sort((a, b) => a.localeCompare(b)),
    machines: extractMachineNames(snapshot.machines),
    stats: {
      total: allTasks.length,
      active,
      done,
      cancelled,
      nonCancelled: done + active,
      counts,
    },
  };
}

export function getIndexedNode(tree: RbIndexedTree | null, keyOrId: string | null): RbIndexedNode | null {
  if (!tree || !keyOrId) return null;
  return tree.byKey.get(keyOrId) ?? tree.byId.get(keyOrId) ?? tree.byDetailId.get(keyOrId) ?? null;
}

export function ancestorsOf(tree: RbIndexedTree, node: RbIndexedNode | null): RbIndexedNode[] {
  const result: RbIndexedNode[] = [];
  let currentKey = node?.parentKey ?? null;
  while (currentKey) {
    const parent = tree.byKey.get(currentKey);
    if (!parent || parent.kind === "Root") break;
    result.unshift(parent);
    currentKey = parent.parentKey;
  }
  return result;
}

export function descendantsOf(node: RbIndexedNode | null): RbIndexedNode[] {
  const result: RbIndexedNode[] = [];
  const walk = (n: RbIndexedNode): void => {
    for (const child of n.children) {
      result.push(child);
      walk(child);
    }
  };
  if (node) walk(node);
  return result;
}

/** Subtree rollup strictly excluding Cancelled from nonCancelled denominator */
export function rollupNode(node: RbIndexedNode): RbRollup {
  let total = 0;
  let done = 0;
  let active = 0;
  let cancelled = 0;
  let started = 0;
  let blocked = 0;
  let review = 0;

  const walk = (current: RbIndexedNode): void => {
    for (const child of current.children) {
      if (child.kind === "Task") {
        total += 1;
        if (child.mark === "Done") {
          done += 1;
        } else if (child.mark === "Cancelled") {
          cancelled += 1;
        } else {
          active += 1;
          if (child.mark === "Started") started += 1;
          else if (child.mark === "Blocked") blocked += 1;
          else if (child.mark === "Review") review += 1;
        }
      }
      walk(child);
    }
  };
  walk(node);

  return {
    total,
    done,
    active,
    cancelled,
    nonCancelled: done + active,
    started,
    blocked,
    review,
  };
}

export interface RbFilterCriteria {
  status: "all" | "active" | RbKnownMark;
  chainIndex: number | null;
  project: string | null;
}

export function taskMatchesCriteria(task: RbIndexedNode, filter: RbFilterCriteria): boolean {
  if (task.kind !== "Task") return false;
  if (filter.chainIndex !== null && task.chainIndex !== filter.chainIndex) return false;
  if (filter.project !== null && task.effectiveProject !== filter.project) return false;
  if (filter.status === "all") return true;
  if (filter.status === "active") return task.mark !== null && RB_ACTIVE_MARKS.has(task.mark);
  return task.mark === filter.status;
}

export function isFilterActive(filter: RbFilterCriteria): boolean {
  return filter.status !== "all" || filter.chainIndex !== null || filter.project !== null;
}

export interface RbFilterVisibility {
  directMatches: Set<string>;
  visibleKeys: Set<string>;
}

/**
 * Computes ancestor-preserving visibility for a filter:
 * - `directMatches`: task keys matching the filter criteria directly.
 * - `visibleKeys`: direct matches plus all their ancestors (and chains/groups when no filter is active).
 */
export function computeFilterVisibility(
  tree: RbIndexedTree,
  filter: RbFilterCriteria,
): RbFilterVisibility {
  const directMatches = new Set<string>();
  const visibleKeys = new Set<string>();
  const active = isFilterActive(filter);

  if (!active) {
    for (const key of tree.byKey.keys()) {
      visibleKeys.add(key);
    }
    return { directMatches, visibleKeys };
  }

  for (const task of tree.allTasks) {
    if (taskMatchesCriteria(task, filter)) {
      directMatches.add(task.key);
      visibleKeys.add(task.key);
      visibleKeys.add("root");
      for (const ancestor of ancestorsOf(tree, task)) {
        visibleKeys.add(ancestor.key);
      }
    }
  }

  // When filtering by chain only (status=all, project=null), show empty groups inside that chain too
  if (filter.chainIndex !== null && filter.status === "all" && filter.project === null) {
    const chain = tree.byKey.get(`c:${filter.chainIndex}`);
    if (chain) {
      visibleKeys.add("root");
      visibleKeys.add(chain.key);
      for (const desc of descendantsOf(chain)) {
        visibleKeys.add(desc.key);
      }
    }
  }

  return { directMatches, visibleKeys };
}

export function stripDescHeading(markdown: string | null | undefined): string {
  return String(markdown ?? "").replace(/^#{1,2}\s+Description\s*\r?\n+/i, "").trim();
}
