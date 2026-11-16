import type { Machine } from "../../shared/machines.ts";
import { isBackgroundRole, isPrimaryRole, isThreadRole, isThreadSessionKind, PROJECT_ROLE_TOKEN, ROLE_TOKEN, SESSION_KIND_TOKEN } from "../../shared/pane-tokens.ts";
import { nestHelpers, sidebarAgents, type SidebarAgent } from "../../shared/agent-roster.ts";
import type { AgentStatus } from "../../shared/protocol.ts";
import { activityOrder } from "./sidebarOrder.ts";
import { knownStatus } from "./status.ts";
import { sidebarPinKey, splitPinnedRows } from "./sidebarPins.ts";
import { nestRows } from "../../shared/attention.ts";

export { nestHelpers } from "../../shared/agent-roster.ts";

export { AGENT_GROUPS, agentGroup, groupAgentRows, type AgentGroup, type AgentGroupOptions } from "../../shared/attention.ts";

export interface AgentRow { machine: Machine; entry: SidebarAgent }

export interface AgentRosterOptions {
  byActivity: boolean;
  seqs(machineId: string): ReadonlyMap<string, number>;
  pinned: readonly string[];
}

export function agentRoster(machines: readonly Machine[], options: AgentRosterOptions): { pinned: AgentRow[]; rest: AgentRow[] } {
  const rows = machines.flatMap((machine) => {
    const agents = sidebarAgents(machine.snapshot);
    return nestHelpers(options.byActivity ? activityOrder(agents, (entry) => entry.pane, options.seqs(machine.id)) : agents).map((entry): AgentRow => ({ machine, entry }));
  });
  return splitPinnedRows(rows, options.pinned, ({ machine, entry }) => sidebarPinKey(machine.id, entry.pane.pane_id));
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
