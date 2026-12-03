import type { Machine } from "../../shared/machines.ts";
import { isBackgroundRole, isPrimaryRole, isThreadRole, isThreadSessionKind, paneProject, PROJECT_ROLE_TOKEN, ROLE_TOKEN, SESSION_KIND_TOKEN } from "../../shared/pane-tokens.ts";
import { nestHelpers, sidebarAgents, type SidebarAgent } from "../../shared/agent-roster.ts";
import type { AgentStatus } from "../../shared/protocol.ts";
import { activityOrder } from "./sidebarOrder.ts";
import { knownStatus } from "./status.ts";
import { sidebarPinKey, splitPinnedRows } from "./sidebarPins.ts";
import { agentGroup, nestRows } from "../../shared/attention.ts";

export { nestHelpers } from "../../shared/agent-roster.ts";

export { AGENT_GROUPS, agentGroup, groupAgentRows, type AgentGroup, type AgentGroupOptions } from "../../shared/attention.ts";

export interface AgentRow { machine: Machine; entry: SidebarAgent }

export interface AgentRosterOptions {
  byActivity: boolean;
  seqs(machineId: string): ReadonlyMap<string, number>;
  pinned: readonly string[];
}

/**
 * Agent rows as the list draws them: pinned first, then herdr's order or Activity. With agents on
 * more than one PC, Activity orders them across PCs by the hub's change times
 * (HerdrPane.changed_at), never by two PCs' own counters, which count from origins of their own;
 * rows with no time yet keep their PC's Activity order after the dated ones, and helpers stay
 * right under their agent.
 */
export function agentRoster(machines: readonly Machine[], options: AgentRosterOptions): { pinned: AgentRow[]; rest: AgentRow[] } {
  const rows = machines.flatMap((machine) => {
    const agents = sidebarAgents(machine.snapshot);
    return nestHelpers(options.byActivity ? activityOrder(agents, (entry) => entry.pane, options.seqs(machine.id)) : agents).map((entry): AgentRow => ({ machine, entry }));
  });
  const keyOf = ({ machine, entry }: AgentRow): string => sidebarPinKey(machine.id, entry.pane.pane_id);
  if (!options.byActivity || new Set(rows.map((row) => row.machine.id)).size < 2) return splitPinnedRows(rows, options.pinned, keyOf);
  const changedAt = new Map(rows.flatMap((row) => row.entry.pane.changed_at === undefined ? [] : [[keyOf(row), row.entry.pane.changed_at] as const]));
  const ordered = nestRows(activityOrder(rows, (row) => ({ pane_id: keyOf(row), agent_status: row.entry.pane.agent_status }), changedAt),
    keyOf, ({ machine, entry }) => entry.pane.parent_pane_id === undefined ? undefined : sidebarPinKey(machine.id, entry.pane.parent_pane_id));
  return splitPinnedRows(ordered, options.pinned, keyOf);
}

/**
 * Whether a launcher tagged the pane as a background agent: `herdr pane report-metadata <pane>
 * --token role=background` (any case, spaces around it ignored).
 */
export function isBackgroundAgent({ pane, agent }: SidebarAgent): boolean {
  return isBackgroundRole((pane.tokens ?? agent?.tokens)?.[ROLE_TOKEN]);
}

/**
 * Whether herdr-projects filed the pane as a thread: `hp_role=thread` (any case, spaces around it
 * ignored), a follow-up a coordinator or session pane started. A pane started without an
 * `hp_role` at all falls back to the coarser `dn_session` stamp herdr-projects also writes, whose
 * `thread` means the same thing; `manual` and no stamp at all are the person's own rows.
 */
export function isThreadAgent({ pane, agent }: SidebarAgent): boolean {
  const tokens = pane.tokens ?? agent?.tokens;
  if (isThreadRole(tokens?.[PROJECT_ROLE_TOKEN])) return true;
  return tokens?.[PROJECT_ROLE_TOKEN] == null && isThreadSessionKind(tokens?.[SESSION_KIND_TOKEN]);
}

/** Which part of the list a row stands in: the people's rows, their threads, the background agents, or off the list. */
export type AgentPart = "people" | "threads" | "background" | "hidden";

/**
 * The list's unpinned rows split into the agents a person drives, the threads herdr-projects filed
 * under them, and the background ones (workers, subagents), each in the order given. A row takes
 * the part its own tag names, or the part of the first tagged agent up its `parent_pane_id` chain,
 * looked up in `all` (the whole roster); `role=background` is read before `hp_role`. A blocked row
 * stays with the people's rows, so a question is never folded away.
 *
 * herdr-projects' strict primary rule (its pf.22) holds for `hidden`: a pane tagged with an
 * `hp_role` that is neither `coordinator`/`session` nor `thread` — `other`, `guest`, or anything a
 * later release adds — is not drawn at all, and neither is a helper hanging off one. A pane with no
 * `hp_role` at all is left alone: it was never hers to file, so it stays one a person drives.
 */
export function splitAgentRows(rows: readonly AgentRow[], status: (row: AgentRow) => AgentStatus | undefined, all: readonly AgentRow[] = rows): Record<AgentPart, AgentRow[]> {
  // a helper's agent is looked up among every row, pinned or filtered out ones too
  const byKey = new Map(all.map((row) => [sidebarPinKey(row.machine.id, row.entry.pane.pane_id), row]));
  const partOf = (row: AgentRow): AgentPart | null => {
    // up the helpers chain to the first tagged row; a loop ends the walk
    const passed = new Set<AgentRow>();
    for (let up: AgentRow | undefined = row; up && !passed.has(up); up = up.entry.pane.parent_pane_id === undefined ? undefined : byKey.get(sidebarPinKey(up.machine.id, up.entry.pane.parent_pane_id))) {
      if (isBackgroundAgent(up.entry)) return "background";
      if (isThreadAgent(up.entry)) return "threads";
      const role = (up.entry.pane.tokens ?? up.entry.agent?.tokens)?.[PROJECT_ROLE_TOKEN];
      if (role !== undefined && role !== null && !isPrimaryRole(role)) return "hidden";
      passed.add(up);
    }
    return null;
  };
  const parts: Record<AgentPart, AgentRow[]> = { people: [], threads: [], background: [], hidden: [] };
  for (const row of rows) {
    const part = partOf(row);
    parts[part !== null && knownStatus(status(row)) !== "blocked" ? part : "people"].push(row);
  }
  // each part is laid out anew: a helper whose agent went to another part stands as a root, not under another row
  const keyOf = ({ machine, entry }: AgentRow): string => sidebarPinKey(machine.id, entry.pane.pane_id);
  const nest = (part: AgentRow[]): AgentRow[] => nestRows(part, keyOf, ({ machine, entry }) => entry.pane.parent_pane_id === undefined ? undefined : sidebarPinKey(machine.id, entry.pane.parent_pane_id));
  return { people: nest(parts.people), threads: nest(parts.threads), background: nest(parts.background), hidden: nest(parts.hidden) };
}

/** Nested rows (an agent, then the helpers under it) cut into families: a row that names an earlier member of the family before it as its parent joins that family. */
export function agentFamilies(rows: readonly AgentRow[]): AgentRow[][] {
  const families: AgentRow[][] = [];
  let members = new Set<string>();
  for (const row of rows) {
    const parent = row.entry.pane.parent_pane_id;
    if (families.length > 0 && parent !== undefined && members.has(sidebarPinKey(row.machine.id, parent))) families.at(-1)!.push(row);
    else { families.push([row]); members = new Set(); }
    members.add(sidebarPinKey(row.machine.id, row.entry.pane.pane_id));
  }
  return families;
}

/**
 * A project the Agents list groups rows under, scoped to its PC (`machineId`). `project === null`
 * holds the rows no token files under any project (`key === ""`).
 */
export interface AgentProjectGroup {
  /** unique fold/DOM key: `""` for no-project, `project` on `"local"`, `${machineId}:${project}` on a remote PC */
  key: string;
  /** the PC this project lives on (`""` for the shared no-project bucket) */
  machineId: string;
  /** the project slug from `hp_project` / `dn_group`, or null when neither names one */
  project: string | null;
  /** the human project name reported on that PC, else the slug, or null for no-project */
  label: string | null;
  rows: AgentRow[];
}

const INVISIBLE_PROJECT_MARKS = /[​-‏⠀﻿]/gu;
const THREADS_WORKSPACE_SUFFIX = " · threads";

function cleanProjectText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(INVISIBLE_PROJECT_MARKS, "").trim();
  return cleaned || null;
}

function slugifyWords(text: string): string {
  return text.toLowerCase().match(/[a-z0-9]+/g)?.join("-") ?? "";
}

export function projectGroupKey(machineId: string, project: string | null): string {
  return project === null ? "" : machineId === "local" ? project : `${machineId}:${project}`;
}

/**
 * Resolve the human-readable project name (`PROJECT.md` `name`, e.g. `[boe] Lagrange System` or
 * `Nix Hm`) for `(machine, project)` from what the PC's snapshot already carries:
 * 1. `herdr-radar`'s `group` / `group_stale` token on any pane in `(machine, project)`
 * 2. `herdr-projects`'s `display_agent` stamp on a `coordinator` pane of `(machine, project)`
 * 3. `herdr-projects`'s workspace label (`<Name>⠀`, `<Name> · threads`, or a primary workspace
 *    whose slugified words match `project`)
 * 4. the raw `project` slug when none of the above is present.
 */
function resolveProjectLabel(machine: Machine, project: string, groupRows: readonly AgentRow[]): string {
  const snapshot = machine.snapshot;
  const agentByPane = new Map(snapshot?.agents.map((agent) => [agent.pane_id, agent]) ?? []);
  const workspaceById = new Map(snapshot?.workspaces.map((ws) => [ws.workspace_id, ws]) ?? []);
  const candidates = snapshot
    ? snapshot.panes.flatMap((pane) => {
      const agent = agentByPane.get(pane.pane_id);
      const tokens = pane.tokens ?? agent?.tokens;
      return paneProject(tokens) === project ? [{ pane, agent, tokens, workspace: workspaceById.get(pane.workspace_id) }] : [];
    })
    : [];
  const items = candidates.length > 0
    ? candidates
    : groupRows.map(({ entry }) => ({ pane: entry.pane, agent: entry.agent ?? undefined, tokens: entry.pane.tokens ?? entry.agent?.tokens, workspace: entry.workspace }));

  for (const { tokens } of items) {
    const header = cleanProjectText(tokens?.["group"]) ?? cleanProjectText(tokens?.["group_stale"]);
    if (header !== null) return header;
  }
  for (const { pane, agent, tokens } of items) {
    const role = typeof tokens?.[PROJECT_ROLE_TOKEN] === "string" ? tokens[PROJECT_ROLE_TOKEN].trim().toLowerCase() : "";
    if (role !== "coordinator") continue;
    const display = cleanProjectText(agent?.display_agent ?? pane.display_agent);
    const kind = (pane.agent ?? agent?.agent ?? "").trim().toLowerCase();
    if (display !== null && display.toLowerCase() !== kind) return display;
  }
  const targetSlug = project.toLowerCase();
  for (const { workspace, tokens } of items) {
    if (!workspace) continue;
    const raw = workspace.label;
    if (raw.endsWith("⠀")) {
      const named = cleanProjectText(raw);
      if (named !== null) return named;
    }
    if (raw.endsWith(THREADS_WORKSPACE_SUFFIX)) {
      const named = cleanProjectText(raw.slice(0, -THREADS_WORKSPACE_SUFFIX.length));
      if (named !== null) return named;
    }
    if (workspace.worktree?.is_linked_worktree !== true && isPrimaryRole(tokens?.[PROJECT_ROLE_TOKEN])) {
      const cleaned = cleanProjectText(raw);
      if (cleaned !== null) {
        const wsSlug = slugifyWords(cleaned);
        if (wsSlug === targetSlug || wsSlug.endsWith(`-${targetSlug}`)) return cleaned;
      }
    }
  }
  return project;
}

/** How urgently a project needs the reader: a blocked row beats a working one, anything else rests. */
export type ProjectUrgency = "blocked" | "working" | "resting";

const URGENCY_RANK: Record<ProjectUrgency, number> = { blocked: 0, working: 1, resting: 2 };

/** The most urgent state any of a project's rows is in: blocked, working, or resting (done/idle). */
export function projectUrgency(rows: readonly AgentRow[], status: (row: AgentRow) => AgentStatus | undefined): ProjectUrgency {
  let urgency: ProjectUrgency = "resting";
  for (const row of rows) {
    const group = agentGroup(status(row));
    const next: ProjectUrgency = group === "blocked" ? "blocked" : group === "working" ? "working" : "resting";
    if (URGENCY_RANK[next] < URGENCY_RANK[urgency]) urgency = next;
  }
  return urgency;
}

/**
 * The rows in their per-machine project groups: `(machine.id, project)` where `hp_project` or
 * `dn_group` names a project, else the shared null group. Same-slug projects on different PCs stay
 * separate groups with each PC's own project display name (and `[machine.name]` disambiguation when
 * two PCs report the exact same name).
 *
 * With a `status` reader the groups order by urgency, the old board's needs → working → recent: a
 * project holding a blocked row comes first, then one with work in flight, then the resting ones,
 * ties kept in each project's first-seen order. Without one the groups stay first-seen.
 */
export function projectGroups(
  rows: readonly AgentRow[],
  status?: (row: AgentRow) => AgentStatus | undefined,
): AgentProjectGroup[] {
  const groups: AgentProjectGroup[] = [];
  const index = new Map<string, number>();
  for (const row of rows) {
    const project = paneProject(row.entry.pane.tokens ?? row.entry.agent?.tokens);
    const machineId = project === null ? "" : row.machine.id;
    const bucketKey = project === null ? "" : `${machineId}\0${project}`;
    let at = index.get(bucketKey);
    if (at === undefined) {
      at = groups.length;
      index.set(bucketKey, at);
      groups.push({ key: projectGroupKey(machineId, project), machineId, project, label: null, rows: [] });
    }
    groups[at]!.rows.push(row);
  }
  for (const group of groups) {
    if (group.project !== null && group.rows.length > 0) {
      group.label = resolveProjectLabel(group.rows[0]!.machine, group.project, group.rows);
    }
  }
  const machinesByLabel = new Map<string, Set<string>>();
  for (const group of groups) {
    if (group.label === null) continue;
    const seen = machinesByLabel.get(group.label) ?? new Set<string>();
    seen.add(group.machineId);
    machinesByLabel.set(group.label, seen);
  }
  for (const group of groups) {
    if (group.label !== null && (machinesByLabel.get(group.label)?.size ?? 0) > 1) {
      const host = cleanProjectText(group.rows[0]?.machine.name) ?? group.machineId;
      group.label = `[${host}] ${group.label}`;
    }
  }
  if (status === undefined) return groups;
  const firstSeen = new Map(groups.map((group, at) => [group, at]));
  return groups
    .map((group) => ({ group, rank: URGENCY_RANK[projectUrgency(group.rows, status)] }))
    .sort((a, b) => a.rank - b.rank || firstSeen.get(a.group)! - firstSeen.get(b.group)!)
    .map(({ group }) => group);
}
