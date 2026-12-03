import { describe, expect, it } from "bun:test";
import type { Machine, MachineState } from "../../shared/machines.ts";
import type { AgentStatus, HerdrPane, SessionSnapshot } from "../../shared/protocol.ts";
import fixture from "../../site/demo/fixtures/machines.json";
import { agentRoster, groupAgentRows, projectGroups, splitAgentRows, type AgentRow } from "./agentRoster.ts";
import { sidebarPinKey } from "./sidebarPins.ts";
import { stateSeqs } from "./sidebarOrder.ts";

const template = fixture.machines[0]!.snapshot as SessionSnapshot;
const templatePane = template.panes.find((pane) => pane.agent) ?? template.panes[0]!;
const workspace = template.workspaces[0]!;

function machine(id: string, state: MachineState, panes: [id: string, status: AgentStatus, parent?: string, tokens?: Record<string, string | null>][]): Machine {
  const snapshot: SessionSnapshot = {
    ...template,
    panes: panes.map(([pane_id, agent_status, parent, tokens]): HerdrPane => ({ ...templatePane, pane_id, agent_status, workspace_id: workspace.workspace_id, agent: "claude", background_wait: undefined, tokens: tokens ?? {}, ...(parent ? { parent_pane_id: parent } : {}) })),
    agents: panes.map(([pane_id, agent_status], index) => ({ ...template.agents[0]!, pane_id, agent_status, agent: "claude", state_change_seq: index + 1 })),
  };
  return { id, name: id, kind: id === "local" ? "local" : "ssh", enabled: true, state, error: null, snapshot };
}

describe("agent roster", () => {
  it("keeps the pinned card first in pin order, then every PC's blocked agents, then each PC's own Activity order", () => {
    const machines = [machine("local", "connected", [["a", "done"], ["b", "blocked"], ["c", "working"]]), machine("remote", "connected", [["d", "idle"], ["e", "blocked"]])];
    const seqs = new Map<string, ReadonlyMap<string, number>>([["local", new Map([["a", 1], ["b", 2], ["c", 3]])], ["remote", new Map([["d", 9], ["e", 1]])]]);
    const split = agentRoster(machines, { byActivity: true, seqs: (id) => seqs.get(id) ?? new Map(), pinned: [sidebarPinKey("remote", "d"), sidebarPinKey("local", "c")] });
    const key = ({ machine, entry }: { machine: Machine; entry: { pane: HerdrPane } }) => `${machine.id}/${entry.pane.pane_id}`;
    expect(split.pinned.map(key)).toEqual(["remote/d", "local/c"]);
    expect(split.rest.map(key)).toEqual(["local/b", "remote/e", "local/a"]);
  });

  describe("Activity across PCs", () => {
    const key = ({ machine, entry }: AgentRow) => `${machine.id}/${entry.pane.pane_id}`;
    /** the hub's change times (HerdrPane.changed_at) of the named rows */
    const dated = (pc: Machine, times: Record<string, number>): Machine => ({ ...pc, snapshot: { ...pc.snapshot!, panes: pc.snapshot!.panes.map((pane) => pane.pane_id in times ? { ...pane, changed_at: times[pane.pane_id] } : pane) } });
    const order = (machines: Machine[], pinned: string[] = [], byActivity = true) => {
      const split = agentRoster(machines, { byActivity, seqs: (id) => stateSeqs(machines.find((pc) => pc.id === id)?.snapshot), pinned });
      return [...split.pinned, ...split.rest].map(key);
    };

    it("puts the agent the hub saw change last first, whichever PC it is on", () => {
      // the local PC's counters are far higher than the remote one's: only the hub's times are compared
      const local = machine("local", "connected", [["a", "done"], ["b", "idle"]]);
      local.snapshot!.agents.forEach((agent) => { agent.state_change_seq = 10_000; });
      const remote = machine("win", "connected", [["w", "working"]]);
      expect(order([dated(local, { a: 2_000, b: 1_000 }), dated(remote, { w: 3_000 })])).toEqual(["win/w", "local/a", "local/b"]);
      // a blocked agent still stands first, and pins keep their pin order
      const blocked = machine("local", "connected", [["a", "done"], ["b", "blocked"]]);
      expect(order([dated(blocked, { a: 2_000, b: 1_000 }), dated(remote, { w: 3_000 })], [sidebarPinKey("local", "a")])).toEqual(["local/a", "local/b", "win/w"]);
    });

    it("keeps each PC's own Activity order after the dated rows, and two PCs' same pane ID apart", () => {
      const local = machine("local", "connected", [["a", "idle"], ["b", "idle"]]);
      const remote = machine("win", "connected", [["a", "idle"]]);
      // b's counter is higher than a's on this PC: per-PC Activity puts it first
      expect(order([local, dated(remote, { a: 5 })])).toEqual(["win/a", "local/b", "local/a"]);
    });

    it("leaves one PC's agents in herdr's Activity order, whatever their change times", () => {
      // b's counter is the higher one, a's change time the later one
      const local = dated(machine("local", "connected", [["a", "idle"], ["b", "idle"]]), { a: 9, b: 1 });
      expect(order([local])).toEqual(["local/b", "local/a"]);
    });

    it("keeps each PC's rows together in the Workspaces order", () => {
      const local = dated(machine("local", "connected", [["a", "idle"]]), { a: 1 });
      const remote = dated(machine("win", "connected", [["w", "idle"]]), { w: 2 });
      expect(order([local, remote], [], false)).toEqual(["local/a", "win/w"]);
    });

    it("keeps a helper under its agent", () => {
      const local = dated(machine("local", "connected", [["a", "idle"], ["h", "working", "a"]]), { a: 1, h: 9 });
      const remote = dated(machine("win", "connected", [["w", "working"]]), { w: 5 });
      expect(order([local, remote])).toEqual(["local/a", "local/h", "win/w"]);
    });
  });

  it("draws each helper right under the agent that started it, after its earlier helpers, in either order", () => {
    const panes: [string, AgentStatus, string?][] = [["a", "working"], ["b", "idle"], ["c", "blocked", "a"], ["d", "working", "a"], ["e", "done", "c"], ["f", "blocked", "gone"]];
    const key = ({ entry }: { entry: { pane: HerdrPane } }) => entry.pane.pane_id;
    const seqs = new Map([["a", 1], ["b", 2], ["c", 3], ["d", 4], ["e", 5], ["f", 6]]);
    for (const byActivity of [false, true]) {
      const split = agentRoster([machine("local", "connected", panes)], { byActivity, seqs: () => seqs, pinned: [] });
      expect(split.rest.map(key)).toEqual(byActivity ? ["f", "a", "c", "e", "d", "b"] : ["a", "c", "e", "d", "b", "f"]);
    }
  });

  it("keeps rows that name each other as parents, and a row naming itself, in their own order", () => {
    const panes: [string, AgentStatus, string?][] = [["x", "idle", "y"], ["y", "idle", "x"], ["z", "idle", "z"]];
    const split = agentRoster([machine("local", "connected", panes)], { byActivity: false, seqs: () => new Map(), pinned: [] });
    expect(split.rest.map(({ entry }) => entry.pane.pane_id)).toEqual(["x", "y", "z"]);
  });

  describe("apart from background agents", () => {
    const background = { role: "background" };
    const parts = (machines: Machine[]) => {
      const { people, background: rest } = splitAgentRows(agentRoster(machines, { byActivity: false, seqs: () => new Map(), pinned: [] }).rest,
        ({ machine, entry }) => machine.state === "connected" ? entry.pane.agent_status : undefined);
      return { people: people.map(({ machine, entry }) => `${machine.id}/${entry.pane.pane_id}`), background: rest.map(({ machine, entry }) => `${machine.id}/${entry.pane.pane_id}`) };
    };

    it("moves panes tagged role=background, and the helpers they started, to the background part in their order", () => {
      const machines = [
        machine("local", "connected", [["a", "idle"], ["w1", "working", undefined, background], ["h", "working", "w1"], ["b", "working"], ["w2", "done", undefined, { role: " Background " }]]),
        machine("away", "disconnected", [["w3", "idle", undefined, background], ["c", "idle", undefined, { role: "lead" }]]),
      ];
      expect(parts(machines)).toEqual({ people: ["local/a", "local/b", "away/c"], background: ["local/w1", "local/h", "local/w2", "away/w3"] });
    });

    it("keeps a blocked background agent with the people's rows, so its question is never folded away", () => {
      const machines = [machine("local", "connected", [["a", "idle"], ["w1", "working", undefined, background], ["h", "blocked", "w1"], ["w2", "blocked", undefined, background]])];
      expect(parts(machines)).toEqual({ people: ["local/a", "local/h", "local/w2"], background: ["local/w1"] });
    });
    it("looks up a helper's agent among every row, so a helper of a pinned or filtered-out background agent stays background", () => {
      const all = agentRoster([machine("local", "connected", [["w1", "working", undefined, background], ["h", "working", "w1"], ["a", "idle"]])], { byActivity: false, seqs: () => new Map(), pinned: [sidebarPinKey("local", "w1")] });
      const { people, background: rest } = splitAgentRows(all.rest, ({ entry }) => entry.pane.agent_status, [...all.pinned, ...all.rest]);
      expect({ people: people.map(({ entry }) => entry.pane.pane_id), background: rest.map(({ entry }) => entry.pane.pane_id) }).toEqual({ people: ["a"], background: ["h"] });
    });

    it("lays out the background part anew, a helper whose agent stayed with the people standing as a root", () => {
      const machines = [machine("local", "connected", [["a", "working", undefined, background], ["b", "blocked", "a"], ["c", "working", "b"], ["d", "working", "a"]])];
      expect(parts(machines)).toEqual({ people: ["local/b"], background: ["local/a", "local/d", "local/c"] });
    });

    it("lays out the people's rows anew too, a blocked helper of a background helper standing as a root", () => {
      const machines = [machine("local", "connected", [["a", "idle"], ["b", "working", "a", background], ["c", "blocked", "b"], ["d", "working", "a"]])];
      expect(parts(machines)).toEqual({ people: ["local/a", "local/d", "local/c"], background: ["local/b"] });
    });
  });

  describe("apart from herdr-projects' threads", () => {
    const thread = { hp_role: "thread" };
    const parts = (machines: Machine[]) => {
      const split = splitAgentRows(agentRoster(machines, { byActivity: false, seqs: () => new Map(), pinned: [] }).rest,
        ({ machine, entry }) => machine.state === "connected" ? entry.pane.agent_status : undefined);
      const keys = (rows: AgentRow[]) => rows.map(({ machine, entry }) => `${machine.id}/${entry.pane.pane_id}`);
      return { people: keys(split.people), threads: keys(split.threads), background: keys(split.background), hidden: keys(split.hidden) };
    };

    it("moves hp_role=thread panes, and the helpers they started, to the threads part in their order", () => {
      // hp_role is matched in any case, with the spaces around it ignored, as role=background is
      const machines = [machine("local", "connected", [["a", "idle"], ["t1", "working", undefined, thread], ["h", "working", "t1"], ["b", "working"], ["t2", "done", undefined, { hp_role: " Thread " }]])];
      expect(parts(machines)).toEqual({ people: ["local/a", "local/b"], threads: ["local/t1", "local/h", "local/t2"], background: [], hidden: [] });
    });

    it("keeps a thread that needs the reader with the people's rows, as a background one is kept", () => {
      const machines = [machine("local", "connected", [["a", "idle"], ["t1", "blocked", undefined, thread], ["t2", "working", undefined, thread]])];
      expect(parts(machines)).toEqual({ people: ["local/a", "local/t1"], threads: ["local/t2"], background: [], hidden: [] });
    });

    it("reads role=background before hp_role, so a pane tagged both stands with the background agents", () => {
      const machines = [machine("local", "connected", [["a", "idle"], ["x", "working", undefined, { role: "background", hp_role: "thread" }]])];
      expect(parts(machines)).toEqual({ people: ["local/a"], threads: [], background: ["local/x"], hidden: [] });
    });

    it("takes a row whose own tokens name no role from the first tagged agent above it", () => {
      // a coordinator-tagged pane's helper is a person's row; a thread's helper is a thread
      const machines = [machine("local", "connected", [["c", "idle", undefined, { hp_role: "coordinator" }], ["h1", "working", "c"], ["t", "working", undefined, thread], ["h2", "working", "t"]])];
      expect(parts(machines)).toEqual({ people: ["local/c", "local/h1"], threads: ["local/t", "local/h2"], background: [], hidden: [] });
    });

    it("falls back to dn_session=thread for a pane started without any hp_role", () => {
      // a hand-driven herdr carries only the coarse stamp: thread is a follow-up, manual a person's own pane
      const machines = [machine("local", "connected", [["a", "idle", undefined, { dn_session: "manual" }], ["t1", "working", undefined, { dn_session: "thread" }], ["h", "working", "t1"], ["u", "done", undefined, { dn_session: null }], ["t2", "working", undefined, { dn_session: " Thread " }]])];
      expect(parts(machines)).toEqual({ people: ["local/a", "local/u"], threads: ["local/t1", "local/h", "local/t2"], background: [], hidden: [] });
    });

    it("lets hp_role decide, never dn_session, when both are stamped", () => {
      const machines = [machine("local", "connected", [["c", "idle", undefined, { hp_role: "coordinator", dn_session: "thread" }], ["t", "working", undefined, { hp_role: "thread", dn_session: "manual" }]])];
      expect(parts(machines)).toEqual({ people: ["local/c"], threads: ["local/t"], background: [], hidden: [] });
    });
  });

  describe("under herdr-projects' strict primary rule", () => {
    const thread = { hp_role: "thread" };
    const parts = (machines: Machine[]) => {
      const split = splitAgentRows(agentRoster(machines, { byActivity: false, seqs: () => new Map(), pinned: [] }).rest,
        ({ machine, entry }) => machine.state === "connected" ? entry.pane.agent_status : undefined);
      const keys = (rows: AgentRow[]) => rows.map(({ machine, entry }) => `${machine.id}/${entry.pane.pane_id}`);
      return { people: keys(split.people), threads: keys(split.threads), background: keys(split.background), hidden: keys(split.hidden) };
    };

    it("keeps coordinator and session, and hides every other role herdr-projects names", () => {
      const machines = [machine("local", "connected", [
        ["c", "idle", undefined, { hp_role: "coordinator" }],
        ["s", "working", undefined, { hp_role: " Session " }],
        ["o", "working", undefined, { hp_role: "other" }],
        ["g", "idle", undefined, { hp_role: "guest" }],
        ["n", "working", undefined, { hp_role: "something-new" }],
      ])];
      expect(parts(machines)).toEqual({ people: ["local/c", "local/s"], threads: [], background: [], hidden: ["local/o", "local/g", "local/n"] });
    });

    it("hides a helper of a pane that is itself hidden", () => {
      const machines = [machine("local", "connected", [["c", "idle", undefined, { hp_role: "coordinator" }], ["o", "working", undefined, { hp_role: "other" }], ["h", "working", "o"]])];
      expect(parts(machines)).toEqual({ people: ["local/c"], threads: [], background: [], hidden: ["local/o", "local/h"] });
    });

    it("leaves an untagged pane alone, since it was never herdr-projects' to file", () => {
      const machines = [machine("local", "connected", [["a", "idle"], ["b", "working"], ["o", "idle", undefined, { hp_role: "other" }]])];
      expect(parts(machines)).toEqual({ people: ["local/a", "local/b"], threads: [], background: [], hidden: ["local/o"] });
    });

    it("keeps a hidden pane that needs the reader with the people's rows, as the other parts do", () => {
      const machines = [machine("local", "connected", [["a", "idle", undefined, { hp_role: "coordinator" }], ["o", "blocked", undefined, { hp_role: "other" }]])];
      expect(parts(machines)).toEqual({ people: ["local/a", "local/o"], threads: [], background: [], hidden: [] });
    });

    it("reads role=background and hp_role=thread before hiding, so neither is dropped", () => {
      const machines = [machine("local", "connected", [["a", "idle", undefined, { hp_role: "coordinator" }], ["t", "working", undefined, thread], ["w", "working", undefined, { role: "background" }]])];
      expect(parts(machines)).toEqual({ people: ["local/a"], threads: ["local/t"], background: ["local/w"], hidden: [] });
    });
  });

  describe("in groups by state", () => {
    const key = ({ machine, entry }: AgentRow) => `${machine.id}/${entry.pane.pane_id}`;
    const grouped = (machines: Machine[], sort: "wait" | "recent" | "name", seqs: Record<string, Record<string, number>>, names: Record<string, string> = {}) =>
      groupAgentRows(agentRoster(machines, { byActivity: false, seqs: () => new Map(), pinned: [] }).rest, {
        sort,
        status: ({ machine, entry }) => machine.state === "connected" ? entry.pane.agent_status : undefined,
        name: ({ entry }) => names[entry.pane.pane_id] ?? entry.pane.pane_id,
        seqs: (id) => new Map(Object.entries(seqs[id] ?? {})),
      }).map(({ group, rows }) => [group, rows.map(key)]);

    it("lists needs-you, working, done, then idle, each PC's longest wait first; BG works, unknown and an away PC rest", () => {
      const machines = [
        machine("local", "connected", [["a", "blocked"], ["b", "working"], ["c", "blocked"], ["d", "done"], ["e", "idle"], ["f", "waiting" as AgentStatus], ["g", "mystery" as AgentStatus]]),
        machine("remote", "connected", [["h", "blocked"]]),
        machine("away", "disconnected", [["i", "blocked"]]),
      ];
      const seqs = { local: { a: 5, b: 1, c: 2, d: 3, e: 4, f: 6, g: 7 }, remote: { h: 1 } };
      expect(grouped(machines, "wait", seqs)).toEqual([
        ["blocked", ["local/c", "local/a", "remote/h"]],
        ["working", ["local/b", "local/f"]],
        ["done", ["local/d"]],
        ["idle", ["local/e", "local/g", "away/i"]],
      ]);
      expect(grouped(machines, "recent", seqs)[0]).toEqual(["blocked", ["local/a", "local/c", "remote/h"]]);
    });

    it("orders by name across PCs, numbers as numbers", () => {
      const machines = [machine("local", "connected", [["a", "idle"], ["b", "idle"]]), machine("remote", "connected", [["c", "idle"]])];
      expect(grouped(machines, "name", {}, { a: "task 10", b: "Beta", c: "task 9" })).toEqual([["idle", ["local/b", "remote/c", "local/a"]]]);
    });

    it("keeps a helper under its agent, in the group of the one of them that needs the reader most", () => {
      const machines = [machine("local", "connected", [["a", "working"], ["b", "blocked", "a"], ["c", "done"], ["d", "idle", "c"]])];
      expect(grouped(machines, "wait", { local: { a: 1, b: 2, c: 3, d: 4 } })).toEqual([
        ["blocked", ["local/a", "local/b"]],
        ["done", ["local/c", "local/d"]],
      ]);
    });
  });
});

describe("grouped under herdr-projects' projects", () => {
  const projectsOf = (machines: Machine[]) => {
    const rows = agentRoster(machines, { byActivity: false, seqs: () => new Map(), pinned: [] }).rest;
    return projectGroups(rows).map(({ project, rows: projectRows }) => [project, projectRows.map(({ machine, entry }) => `${machine.id}/${entry.pane.pane_id}`)] as const);
  };

  it("groups rows by hp_project in first-seen order, each keeping its own order", () => {
    const machines = [machine("local", "connected", [
      ["a", "idle", undefined, { hp_project: "nix-hm" }],
      ["b", "idle", undefined, { hp_project: "lagrange-system" }],
      ["c", "idle", undefined, { hp_project: "nix-hm" }],
    ])];
    expect(projectsOf(machines)).toEqual([
      ["nix-hm", ["local/a", "local/c"]],
      ["lagrange-system", ["local/b"]],
    ]);
  });

  it("uses the dn_group project when hp_project is absent, and null for panes neither names", () => {
    const machines = [machine("local", "connected", [
      ["a", "idle", undefined, { dn_group: "machine-m1-nix-hm!1!wY:p1" }],
      ["b", "idle", undefined, {}],
      ["c", "idle", undefined, { hp_project: "lagrange-system", dn_group: "machine-m1-other!2!x" }],
    ])];
    expect(projectsOf(machines)).toEqual([
      ["nix-hm", ["local/a"]],
      [null, ["local/b"]],
      ["lagrange-system", ["local/c"]],
    ]);
  });

  const statusOf = ({ entry }: AgentRow): AgentStatus => entry.pane.agent_status;

  it("orders projects by urgency with a status reader: blocked, then working, then resting, ties first-seen", () => {
    const machines = [machine("local", "connected", [
      ["a", "idle", undefined, { hp_project: "resting-first" }],
      ["b", "working", undefined, { hp_project: "wip" }],
      ["c", "blocked", undefined, { hp_project: "needs-you" }],
      ["d", "idle", undefined, { hp_project: "resting-first" }],
      ["e", "done", undefined, { hp_project: "resting-second" }],
    ])];
    const rows = agentRoster(machines, { byActivity: false, seqs: () => new Map(), pinned: [] }).rest;
    expect(projectGroups(rows, statusOf).map(({ project }) => project)).toEqual(["needs-you", "wip", "resting-first", "resting-second"]);
  });

  it("promotes a whole project on its most urgent row and keeps first-seen within the same urgency", () => {
    const machines = [machine("local", "connected", [
      ["a", "idle", undefined, { hp_project: "alpha" }],
      ["b", "idle", undefined, { hp_project: "beta" }],
      ["c", "blocked", undefined, { hp_project: "beta" }],
    ])];
    const rows = agentRoster(machines, { byActivity: false, seqs: () => new Map(), pinned: [] }).rest;
    expect(projectGroups(rows, statusOf).map(({ project }) => project)).toEqual(["beta", "alpha"]);
  });

  it("keeps same-slug projects on different PCs in separate groups and reads each PC's human project name", () => {
    const boe = machine("local", "connected", [["a", "idle", undefined, { hp_project: "lagrange-system", group: "[boe] Lagrange System" }]]);
    boe.name = "n36-002-128";
    const ec2 = machine("ec2", "connected", [["b", "idle", undefined, { hp_project: "lagrange-system", hp_role: "coordinator" }]]);
    ec2.name = "ec2-herdr-tunnel";
    ec2.snapshot!.agents[0] = { ...ec2.snapshot!.agents[0]!, display_agent: "[ec2] Lagrange System​" };
    const mac = machine("mac", "connected", [["c", "idle", undefined, { hp_project: "lagrange-system", hp_role: "session" }]]);
    mac.snapshot!.workspaces = mac.snapshot!.workspaces.map((ws, at) => at === 0 ? { ...ws, label: "Lagrange System⠀" } : ws);
    const rows = agentRoster([boe, ec2, mac], { byActivity: false, seqs: () => new Map(), pinned: [] }).rest;
    expect(projectGroups(rows).map(({ key, machineId, project, label, rows: groupRows }) => ({
      key,
      machineId,
      project,
      label,
      panes: groupRows.map(({ machine: host, entry }) => `${host.id}/${entry.pane.pane_id}`),
    }))).toEqual([
      { key: "lagrange-system", machineId: "local", project: "lagrange-system", label: "[boe] Lagrange System", panes: ["local/a"] },
      { key: "ec2:lagrange-system", machineId: "ec2", project: "lagrange-system", label: "[ec2] Lagrange System", panes: ["ec2/b"] },
      { key: "mac:lagrange-system", machineId: "mac", project: "lagrange-system", label: "Lagrange System", panes: ["mac/c"] },
    ]);
  });

  it("prefixes colliding project labels across PCs with each PC's name, and leaves the shared no-project bucket together", () => {
    const first = machine("local", "connected", [
      ["a", "idle", undefined, { hp_project: "nix-hm" }],
      ["b", "idle", undefined, {}],
    ]);
    first.name = "boe";
    const second = machine("mac", "connected", [
      ["c", "idle", undefined, { hp_project: "nix-hm" }],
      ["d", "idle", undefined, {}],
    ]);
    second.name = "macbook";
    const rows = agentRoster([first, second], { byActivity: false, seqs: () => new Map(), pinned: [] }).rest;
    expect(projectGroups(rows).map(({ key, label, rows: groupRows }) => [key, label, groupRows.length] as const)).toEqual([
      ["nix-hm", "[boe] nix-hm", 1],
      ["", null, 2],
      ["mac:nix-hm", "[macbook] nix-hm", 1],
    ]);
  });
});
