import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Check,
  Edit3,
  ExternalLink as ExternalLinkIcon,
  FolderGit2,
  MessageSquare,
  Play,
  Plus,
  Send,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { ExternalLink } from "../lib/externalLink.ts";
import { StatusMark } from "./RoadboardMarks.tsx";
import {
  ancestorsOf,
  RB_STATES,
  rollupNode,
  stripDescHeading,
  type NodeBundle,
  type RbIndexedNode,
  type RbIndexedTree,
  type RbKnownMark,
} from "./types.ts";

export interface RoadboardInspectorProps {
  tree: RbIndexedTree;
  node: RbIndexedNode | null;
  bundle: NodeBundle | null;
  loadingBundle: boolean;
  bundleError: string | null;
  onSelect: (key: string | null, options?: { panTo?: boolean }) => void;
  onClose: () => void;
  onSetMark: (id: string, mark: RbKnownMark, expected: RbKnownMark | null) => Promise<void>;
  onRenameTask: (id: string, title: string) => Promise<void>;
  onSetDescription: (id: string, description: string) => Promise<void>;
  onAddTask: (parentId: string, title: string) => Promise<void>;
  onDeleteTask: (id: string) => Promise<void>;
  onBindProject: (id: string, project: string | null) => Promise<void>;
  onBindMachine: (id: string, machine: string | null) => Promise<void>;
  onBindCwd: (id: string, cwd: string | null, machine?: string | null) => Promise<void>;
  onComment: (id: string, body: string) => Promise<void>;
  onHandoff: (id: string, note?: string) => Promise<void>;
  onDispatch: (id: string, note?: string) => Promise<void>;
  onFocusPane: (paneId: string, nodeId: string) => Promise<void>;
  onNotify: (message: string) => void;
}

/* ---------- Safe React Markdown Renderer (Zero innerHTML, Zero Lookbehind) ---------- */

function renderInlineMarkdown(
  text: string,
  tree: RbIndexedTree,
  onJumpRef: (nodeKey: string) => void,
  keyPrefix: string,
): ReactNode[] {
  const tokens: ReactNode[] = [];
  // Matches: `code`, [label](https://...), https://..., **bold**, [[r12]], or bare r12
  const pattern =
    /(`[^`]+`)|(\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))|(https?:\/\/[^\s<>()]+)|(\*\*[^*]+\*\*)|(\[\[(r\d+)\]\])|(\br\d+\b)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let seq = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index));
    }
    const k = `${keyPrefix}-${seq++}`;
    if (match[1]) {
      tokens.push(
        <code key={k} className="rb-md-code">
          {match[1].slice(1, -1)}
        </code>,
      );
    } else if (match[2] && match[3] && match[4]) {
      tokens.push(
        <ExternalLink key={k} kind="link" href={match[4]} className="rb-md-link">
          {match[3]}
        </ExternalLink>,
      );
    } else if (match[5]) {
      const url = match[5].replace(/[.,;:!?]+$/, "");
      const trailing = match[5].slice(url.length);
      tokens.push(
        <Fragment key={k}>
          <ExternalLink kind="link" href={url} className="rb-md-link">
            {url}
          </ExternalLink>
          {trailing}
        </Fragment>,
      );
    } else if (match[6]) {
      tokens.push(<strong key={k}>{match[6].slice(2, -2)}</strong>);
    } else if (match[8] || match[9]) {
      const refId = (match[8] ?? match[9])!;
      const target = tree.byId.get(refId) ?? tree.byDetailId.get(refId);
      if (target) {
        tokens.push(
          <button
            key={k}
            type="button"
            className="rb-ref-link rb-mono"
            title={target.text}
            onClick={() => onJumpRef(target.key)}
          >
            {refId}
          </button>,
        );
      } else {
        tokens.push(match[0]);
      }
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    tokens.push(text.slice(lastIndex));
  }
  return tokens;
}

function MarkdownBlock({
  source,
  tree,
  onJumpRef,
}: {
  source: string;
  tree: RbIndexedTree;
  onJumpRef: (nodeKey: string) => void;
}) {
  const blocks = useMemo(() => {
    const lines = source.replace(/\r\n/g, "\n").split("\n");
    const out: ReactNode[] = [];
    let idx = 0;

    while (idx < lines.length) {
      const line = lines[idx] ?? "";
      const trimmed = line.trim();

      if (!trimmed) {
        idx += 1;
        continue;
      }

      // Fenced code block
      if (trimmed.startsWith("```")) {
        const start = idx;
        idx += 1;
        const codeLines: string[] = [];
        while (idx < lines.length && !(lines[idx] ?? "").trim().startsWith("```")) {
          codeLines.push(lines[idx] ?? "");
          idx += 1;
        }
        if (idx < lines.length) idx += 1;
        out.push(
          <pre key={`pre-${start}`} className="rb-md-pre rb-mono">
            <code>{codeLines.join("\n")}</code>
          </pre>,
        );
        continue;
      }

      // Heading
      const heading = /^(#{1,4})\s+(.+)$/.exec(trimmed);
      if (heading) {
        const level = heading[1]!.length;
        const body = renderInlineMarkdown(heading[2]!, tree, onJumpRef, `h-${idx}`);
        out.push(
          <div key={`h-${idx}`} className={`rb-md-h rb-md-h${level}`}>
            {body}
          </div>,
        );
        idx += 1;
        continue;
      }

      // GFM Table
      if (
        trimmed.includes("|") &&
        idx + 1 < lines.length &&
        /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[idx + 1] ?? "")
      ) {
        const start = idx;
        const parseRow = (row: string): string[] =>
          row
            .trim()
            .replace(/^\|/, "")
            .replace(/\|$/, "")
            .split("|")
            .map((cell) => cell.trim());
        const headers = parseRow(line);
        idx += 2;
        const rows: string[][] = [];
        while (idx < lines.length && (lines[idx] ?? "").includes("|") && (lines[idx] ?? "").trim()) {
          rows.push(parseRow(lines[idx] ?? ""));
          idx += 1;
        }
        out.push(
          <div key={`tbl-${start}`} className="rb-md-table-wrap">
            <table className="rb-md-table">
              <thead>
                <tr>
                  {headers.map((cell, ci) => (
                    <th key={ci}>{renderInlineMarkdown(cell, tree, onJumpRef, `th-${start}-${ci}`)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, ri) => (
                  <tr key={ri}>
                    {headers.map((_, ci) => (
                      <td key={ci}>
                        {renderInlineMarkdown(row[ci] ?? "", tree, onJumpRef, `td-${start}-${ri}-${ci}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>,
        );
        continue;
      }

      // Unordered list
      if (/^[-*+]\s+/.test(trimmed)) {
        const start = idx;
        const items: string[] = [];
        while (idx < lines.length && /^\s*[-*+]\s+/.test(lines[idx] ?? "")) {
          items.push((lines[idx] ?? "").replace(/^\s*[-*+]\s+/, ""));
          idx += 1;
        }
        out.push(
          <ul key={`ul-${start}`} className="rb-md-list">
            {items.map((item, li) => (
              <li key={li}>{renderInlineMarkdown(item, tree, onJumpRef, `li-${start}-${li}`)}</li>
            ))}
          </ul>,
        );
        continue;
      }

      // Ordered list
      if (/^\d+\.\s+/.test(trimmed)) {
        const start = idx;
        const items: string[] = [];
        while (idx < lines.length && /^\s*\d+\.\s+/.test(lines[idx] ?? "")) {
          items.push((lines[idx] ?? "").replace(/^\s*\d+\.\s+/, ""));
          idx += 1;
        }
        out.push(
          <ol key={`ol-${start}`} className="rb-md-list">
            {items.map((item, li) => (
              <li key={li}>{renderInlineMarkdown(item, tree, onJumpRef, `oli-${start}-${li}`)}</li>
            ))}
          </ol>,
        );
        continue;
      }

      // Paragraph
      const start = idx;
      const paraLines: string[] = [];
      while (
        idx < lines.length &&
        (lines[idx] ?? "").trim() &&
        !/^(#{1,4}\s+|```|[-*+]\s+|\d+\.\s+)/.test((lines[idx] ?? "").trim())
      ) {
        paraLines.push((lines[idx] ?? "").trim());
        idx += 1;
      }
      out.push(
        <p key={`p-${start}`} className="rb-md-p">
          {renderInlineMarkdown(paraLines.join(" "), tree, onJumpRef, `p-${start}`)}
        </p>,
      );
    }

    return out;
  }, [source, tree, onJumpRef]);

  return <div className="rb-md">{blocks}</div>;
}

/* ---------- Inspector Component ---------- */

export function RoadboardInspector({
  tree,
  node,
  bundle,
  loadingBundle,
  bundleError,
  onSelect,
  onClose,
  onSetMark,
  onRenameTask,
  onSetDescription,
  onAddTask,
  onDeleteTask,
  onBindProject,
  onBindMachine,
  onBindCwd,
  onComment,
  onHandoff,
  onDispatch,
  onFocusPane,
  onNotify,
}: RoadboardInspectorProps) {
  const [titleDraft, setTitleDraft] = useState("");
  const [editingTitle, setEditingTitle] = useState(false);
  const [editingDesc, setEditingDesc] = useState(false);
  const [descDraft, setDescDraft] = useState("");
  const [cwdDraft, setCwdDraft] = useState("");
  const [subtaskOpen, setSubtaskOpen] = useState(false);
  const [subtaskTitle, setSubtaskTitle] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [dispatchNote, setDispatchNote] = useState("");
  const [commentDraft, setCommentDraft] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const nodeId = node?.id ?? node?.detailId ?? null;
  const rawDescription = stripDescHeading(bundle?.detail?.description ?? bundle?.detail?.body ?? "");

  // Reset inline edit states when switching nodes
  useEffect(() => {
    setTitleDraft(node?.text ?? "");
    setEditingTitle(false);
    setEditingDesc(false);
    setSubtaskOpen(false);
    setSubtaskTitle("");
    setConfirmDelete(false);
    setDispatchNote("");
    setCommentDraft("");
  }, [node?.key, node?.text]);

  useEffect(() => {
    setDescDraft(rawDescription);
  }, [node?.key, rawDescription]);

  const frontmatterCwd =
    bundle?.detail?.frontmatter?.cwd ?? node?.ownCwd ?? "";

  useEffect(() => {
    setCwdDraft(frontmatterCwd ?? "");
  }, [node?.key, frontmatterCwd]);

  if (!node) return null;

  const ancestors = ancestorsOf(tree, node);
  const rollup = node.kind !== "Task" ? rollupNode(node) : null;

  const resolvedProject =
    bundle?.binding?.effective_project ??
    bundle?.binding?.project ??
    bundle?.detail?.frontmatter?.project ??
    node.effectiveProject ??
    null;
  const ownProject = bundle?.detail?.frontmatter?.project ?? node.ownProject ?? "";
  const ownMachine = bundle?.detail?.frontmatter?.machine ?? node.ownMachine ?? "";
  const resolvedMachine =
    bundle?.binding?.effective_machine ?? bundle?.binding?.machine ?? (ownMachine || null);
  const resolvedCwd =
    bundle?.binding?.effective_cwd ?? bundle?.binding?.cwd ?? (frontmatterCwd || null);

  const coordinatorPane =
    bundle?.binding?.coordinator_pane_id ??
    bundle?.handoffs.find((handoff) => handoff.pane_id)?.pane_id ??
    node.handoffPane ??
    null;

  const runAction = async (tag: string, fn: () => Promise<void>) => {
    if (busyAction) return;
    setBusyAction(tag);
    try {
      await fn();
    } catch (error: unknown) {
      onNotify(error instanceof Error ? error.message : "Action failed");
    } finally {
      setBusyAction(null);
    }
  };

  const commitTitle = () => {
    setEditingTitle(false);
    const trimmed = titleDraft.trim();
    if (!node.id || !trimmed || trimmed === node.text) {
      setTitleDraft(node.text);
      return;
    }
    void runAction("rename", async () => {
      await onRenameTask(node.id!, trimmed);
      onNotify(`Renamed ${node.id}`);
    });
  };

  const saveDescription = () => {
    const trimmed = descDraft.trim();
    if (!nodeId || !trimmed) return;
    void runAction("desc", async () => {
      await onSetDescription(nodeId, trimmed);
      setEditingDesc(false);
      onNotify(`Saved description for ${nodeId}`);
    });
  };

  const submitSubtask = () => {
    const trimmed = subtaskTitle.trim();
    if (!nodeId || !trimmed) return;
    void runAction("subtask", async () => {
      await onAddTask(nodeId, trimmed);
      setSubtaskTitle("");
      setSubtaskOpen(false);
      onNotify(`Added subtask "${trimmed}"`);
    });
  };

  const submitComment = () => {
    const trimmed = commentDraft.trim();
    if (!nodeId || !trimmed) return;
    void runAction("comment", async () => {
      await onComment(nodeId, trimmed);
      setCommentDraft("");
    });
  };

  const projectOptions = Array.from(
    new Set([...tree.projects, ...(ownProject ? [ownProject] : [])]),
  ).sort((a, b) => a.localeCompare(b));
  const machineOptions = Array.from(
    new Set([...tree.machines, ...(ownMachine ? [ownMachine] : [])]),
  ).sort((a, b) => a.localeCompare(b));

  return (
    <aside className="rb-inspector" aria-label="Node inspector">
      <div className="rb-insp-head">
        <div className="rb-insp-crumbs">
          {ancestors.map((anc, index) => (
            <Fragment key={anc.key}>
              {index > 0 && <span className="rb-crumb-sep">/</span>}
              <button
                type="button"
                className="rb-crumb-btn"
                onClick={() => onSelect(anc.key, { panTo: true })}
              >
                {anc.text}
              </button>
            </Fragment>
          ))}
          {ancestors.length === 0 && <span className="rb-crumb-root">{node.kind}</span>}
        </div>
        <div className="rb-insp-head-right">
          {nodeId && <span className="rb-insp-id rb-mono">{nodeId}</span>}
          <span className="rb-insp-line rb-mono">L{node.line}</span>
          <button
            type="button"
            className="rb-btn-icon"
            aria-label="Close inspector"
            onClick={onClose}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="rb-insp-body">
        {/* Title */}
        <div className="rb-insp-title-wrap">
          {node.kind === "Task" && node.id && editingTitle ? (
            <input
              type="text"
              className="rb-input rb-insp-title-input"
              value={titleDraft}
              autoFocus
              onChange={(event) => setTitleDraft(event.target.value)}
              onBlur={commitTitle}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitTitle();
                } else if (event.key === "Escape") {
                  event.stopPropagation();
                  setTitleDraft(node.text);
                  setEditingTitle(false);
                }
              }}
            />
          ) : (
            <h2
              className={`rb-insp-title${node.kind === "Task" && node.id ? " is-editable" : ""}`}
              title={node.kind === "Task" ? "Click to rename" : undefined}
              onClick={() => {
                if (node.kind === "Task" && node.id) {
                  setTitleDraft(node.text);
                  setEditingTitle(true);
                }
              }}
            >
              {node.text}
            </h2>
          )}
          {node.kind === "Chain" && node.note && <p className="rb-insp-note">{node.note}</p>}
        </div>

        {/* Task 7-state Selector & Quick Actions */}
        {node.kind === "Task" && node.id && node.mark && (
          <section className="rb-insp-sec">
            <div className="rb-insp-sec-head">
              <span>Status</span>
              <span className="rb-insp-hint">Keys 0–6</span>
            </div>
            <div className="rb-state-grid" role="group" aria-label="Task status">
              {RB_STATES.map((state) => {
                const active = node.mark === state.key;
                return (
                  <button
                    key={state.key}
                    type="button"
                    className={`rb-state-pill${active ? " is-active" : ""}`}
                    aria-pressed={active}
                    disabled={busyAction !== null}
                    onClick={() =>
                      void runAction("mark", async () => {
                        await onSetMark(node.id!, state.key, node.mark);
                        onNotify(`${node.id} → ${state.label}`);
                      })
                    }
                  >
                    <StatusMark mark={state.key} size={14} />
                    <span>{state.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="rb-insp-actions-row">
              <button
                type="button"
                className="rb-btn-subtle"
                onClick={() => setSubtaskOpen((prev) => !prev)}
              >
                <Plus size={13} aria-hidden="true" />
                <span>Add subtask</span>
              </button>
              {!confirmDelete ? (
                <button
                  type="button"
                  className="rb-btn-danger-ghost"
                  onClick={() => setConfirmDelete(true)}
                >
                  <Trash2 size={13} aria-hidden="true" />
                  <span>Delete</span>
                </button>
              ) : (
                <div className="rb-confirm-inline">
                  <span>Delete {node.id}?</span>
                  <button
                    type="button"
                    className="rb-btn-danger"
                    disabled={busyAction !== null}
                    onClick={() =>
                      void runAction("delete", async () => {
                        await onDeleteTask(node.id!);
                        onNotify(`Deleted ${node.id}`);
                        onClose();
                      })
                    }
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    className="rb-btn-ghost"
                    onClick={() => setConfirmDelete(false)}
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>

            {subtaskOpen && (
              <form
                className="rb-subtask-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  submitSubtask();
                }}
              >
                <input
                  type="text"
                  className="rb-input"
                  placeholder="Subtask title…"
                  autoFocus
                  value={subtaskTitle}
                  onChange={(event) => setSubtaskTitle(event.target.value)}
                />
                <button
                  type="submit"
                  className="rb-btn-primary"
                  disabled={busyAction !== null || !subtaskTitle.trim()}
                >
                  Add
                </button>
              </form>
            )}
          </section>
        )}

        {/* Rollup & Children for Chains / Groups */}
        {rollup && (
          <section className="rb-insp-sec">
            <div className="rb-insp-sec-head">
              <span>Progress</span>
              <span className="rb-mono">
                {rollup.done}/{rollup.nonCancelled}
              </span>
            </div>
            <div className="rb-rollup-bar">
              <div
                className="rb-rollup-fill"
                style={{
                  width: `${rollup.nonCancelled > 0 ? Math.round((rollup.done / rollup.nonCancelled) * 100) : 0}%`,
                }}
              />
            </div>
            <div className="rb-rollup-meta">
              <span>{rollup.active} active</span>
              <span>{rollup.done} done</span>
              {rollup.blocked > 0 && <span className="is-blocked">{rollup.blocked} blocked</span>}
              {rollup.cancelled > 0 && <span>{rollup.cancelled} cancelled</span>}
            </div>

            {nodeId && (
              <div className="rb-insp-actions-row">
                <button
                  type="button"
                  className="rb-btn-subtle"
                  onClick={() => setSubtaskOpen((prev) => !prev)}
                >
                  <Plus size={13} aria-hidden="true" />
                  <span>Add task here</span>
                </button>
              </div>
            )}

            {subtaskOpen && nodeId && (
              <form
                className="rb-subtask-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  submitSubtask();
                }}
              >
                <input
                  type="text"
                  className="rb-input"
                  placeholder="New task title…"
                  autoFocus
                  value={subtaskTitle}
                  onChange={(event) => setSubtaskTitle(event.target.value)}
                />
                <button
                  type="submit"
                  className="rb-btn-primary"
                  disabled={busyAction !== null || !subtaskTitle.trim()}
                >
                  Add
                </button>
              </form>
            )}

            {node.children.length > 0 && (
              <div className="rb-child-list">
                {node.children.map((child) => (
                  <button
                    key={child.key}
                    type="button"
                    className="rb-child-item"
                    onClick={() => onSelect(child.key, { panTo: true })}
                  >
                    {child.kind === "Task" && child.mark && <StatusMark mark={child.mark} size={14} />}
                    {child.id && <span className="rb-child-id rb-mono">{child.id}</span>}
                    <span className="rb-child-text">{child.text}</span>
                  </button>
                ))}
              </div>
            )}
          </section>
        )}

        {/* Loading / Error Banner for Bundle */}
        {nodeId && loadingBundle && !bundle && (
          <div className="rb-insp-loading">Loading details for {nodeId}…</div>
        )}
        {nodeId && bundleError && (
          <div className="rb-insp-error" role="alert">
            {bundleError}
          </div>
        )}

        {/* Binding Section */}
        {nodeId && (
          <section className="rb-insp-sec">
            <div className="rb-insp-sec-head">
              <span className="rb-sec-label-icon">
                <FolderGit2 size={13} aria-hidden="true" />
                Binding
              </span>
              {resolvedProject && (
                <span className="rb-badge rb-badge-project rb-mono">{resolvedProject}</span>
              )}
            </div>

            <div className="rb-binding-grid">
              <label className="rb-field">
                <span className="rb-field-label">
                  Project
                  {node.projectInheritedFrom && !ownProject && (
                    <span className="rb-field-hint"> (inherited from {node.projectInheritedFrom})</span>
                  )}
                </span>
                <select
                  className="rb-select"
                  value={ownProject}
                  disabled={busyAction !== null}
                  onChange={(event) => {
                    const nextVal = event.target.value;
                    if (!nextVal) return;
                    void runAction("bind-project", async () => {
                      await onBindProject(nodeId, nextVal);
                      onNotify(`Bound project ${nextVal}`);
                    });
                  }}
                >
                  <option value="" disabled>
                    {resolvedProject && !ownProject ? `Inherit (${resolvedProject})` : "Select project…"}
                  </option>
                  {projectOptions.map((proj) => (
                    <option key={proj} value={proj}>
                      {proj}
                    </option>
                  ))}
                </select>
              </label>

              <label className="rb-field">
                <span className="rb-field-label">
                  Machine
                  {resolvedMachine && !ownMachine && (
                    <span className="rb-field-hint"> ({resolvedMachine})</span>
                  )}
                </span>
                <select
                  className="rb-select"
                  value={ownMachine}
                  disabled={busyAction !== null}
                  onChange={(event) => {
                    const nextVal = event.target.value;
                    if (!nextVal) return;
                    void runAction("bind-machine", async () => {
                      await onBindMachine(nodeId, nextVal);
                      onNotify(`Bound machine ${nextVal}`);
                    });
                  }}
                >
                  <option value="" disabled>
                    {resolvedMachine && !ownMachine ? `Default (${resolvedMachine})` : "Local (default)"}
                  </option>
                  {machineOptions.map((machine) => (
                    <option key={machine} value={machine}>
                      {machine}
                    </option>
                  ))}
                </select>
              </label>

              <div className="rb-field">
                <span className="rb-field-label">
                  Working directory
                  {resolvedCwd && resolvedCwd !== cwdDraft && (
                    <span className="rb-field-hint rb-mono"> ({resolvedCwd})</span>
                  )}
                </span>
                <div className="rb-cwd-row">
                  <input
                    type="text"
                    className="rb-input rb-mono"
                    placeholder={resolvedCwd ?? "/path/to/repo"}
                    value={cwdDraft}
                    onChange={(event) => setCwdDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        const trimmed = cwdDraft.trim();
                        if (!trimmed) return;
                        void runAction("bind-cwd", async () => {
                          await onBindCwd(nodeId, trimmed, resolvedMachine || undefined);
                          onNotify("Updated working directory");
                        });
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="rb-btn-subtle"
                    disabled={busyAction !== null || !cwdDraft.trim()}
                    onClick={() => {
                      const trimmed = cwdDraft.trim();
                      if (!trimmed) return;
                      void runAction("bind-cwd", async () => {
                        await onBindCwd(nodeId, trimmed, resolvedMachine || undefined);
                        onNotify("Updated working directory");
                      });
                    }}
                  >
                    <Check size={13} aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>
          </section>
        )}

        {/* Notes / Description */}
        {nodeId && (
          <section className="rb-insp-sec">
            <div className="rb-insp-sec-head">
              <span>Notes</span>
              {!editingDesc ? (
                <button
                  type="button"
                  className="rb-btn-ghost"
                  onClick={() => {
                    setDescDraft(rawDescription);
                    setEditingDesc(true);
                  }}
                >
                  <Edit3 size={12} aria-hidden="true" />
                  <span>Edit</span>
                </button>
              ) : (
                <div className="rb-inline-btns">
                  <button
                    type="button"
                    className="rb-btn-primary"
                    disabled={busyAction !== null || !descDraft.trim()}
                    onClick={saveDescription}
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    className="rb-btn-ghost"
                    onClick={() => {
                      setDescDraft(rawDescription);
                      setEditingDesc(false);
                    }}
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>

            {editingDesc ? (
              <textarea
                className="rb-textarea rb-mono"
                rows={8}
                placeholder="Write markdown notes for this task…"
                value={descDraft}
                onChange={(event) => setDescDraft(event.target.value)}
                onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                    event.preventDefault();
                    saveDescription();
                  }
                }}
              />
            ) : rawDescription ? (
              <MarkdownBlock
                source={rawDescription}
                tree={tree}
                onJumpRef={(targetKey) => onSelect(targetKey, { panTo: true })}
              />
            ) : (
              <p className="rb-muted">No description yet.</p>
            )}
          </section>
        )}

        {/* Handoffs & Runs */}
        {node.kind === "Task" && node.id && (
          <section className="rb-insp-sec">
            <div className="rb-insp-sec-head">
              <span className="rb-sec-label-icon">
                <Terminal size={13} aria-hidden="true" />
                Handoffs & Runs
              </span>
              {coordinatorPane && (
                <button
                  type="button"
                  className="rb-btn-accent-pill rb-mono"
                  onClick={() => void onFocusPane(coordinatorPane, node.id!)}
                >
                  <ExternalLinkIcon size={12} aria-hidden="true" />
                  <span>Focus {coordinatorPane}</span>
                </button>
              )}
            </div>

            <div className="rb-dispatch-box">
              <input
                type="text"
                className="rb-input"
                placeholder="Optional one-shot note for handoff / dispatch…"
                value={dispatchNote}
                onChange={(event) => setDispatchNote(event.target.value)}
              />
              <div className="rb-dispatch-actions">
                <button
                  type="button"
                  className="rb-btn-subtle"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void runAction("handoff", async () => {
                      await onHandoff(node.id!, dispatchNote);
                      setDispatchNote("");
                      onNotify(`Handed off ${node.id} to coordinator`);
                    })
                  }
                >
                  <Send size={13} aria-hidden="true" />
                  <span>Hand off</span>
                </button>
                <button
                  type="button"
                  className="rb-btn-primary"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void runAction("dispatch", async () => {
                      await onDispatch(node.id!, dispatchNote);
                      setDispatchNote("");
                      onNotify(`Dispatched run for ${node.id}`);
                    })
                  }
                >
                  <Play size={13} aria-hidden="true" />
                  <span>Dispatch</span>
                </button>
              </div>
            </div>

            {bundle && bundle.handoffs.length > 0 && (
              <div className="rb-run-list">
                {bundle.handoffs.map((handoff, index) => (
                  <div key={handoff.id ?? index} className="rb-run-row">
                    <div className="rb-run-top">
                      <span className="rb-run-title">
                        Coordinator {handoff.project ? `· ${handoff.project}` : ""}
                      </span>
                      {handoff.status && <span className="rb-status-tag">{handoff.status}</span>}
                    </div>
                    <div className="rb-run-sub">
                      {handoff.pane_id && (
                        <button
                          type="button"
                          className="rb-ref-link rb-mono"
                          onClick={() => void onFocusPane(handoff.pane_id!, node.id!)}
                        >
                          Focus {handoff.pane_id}
                        </button>
                      )}
                      {handoff.created_at && <span className="rb-mono">{handoff.created_at}</span>}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {bundle && bundle.runs.length > 0 && (
              <div className="rb-run-list">
                {bundle.runs.map((run) => (
                  <div key={run.id} className="rb-run-row">
                    <div className="rb-run-top">
                      <span className="rb-run-title rb-mono">
                        run #{run.id} {run.harness ? `· ${run.harness}` : ""}
                      </span>
                      <span className={`rb-status-tag is-${run.status.toLowerCase()}`}>
                        {run.status}
                      </span>
                    </div>
                    <div className="rb-run-sub">
                      {run.pane_id && (
                        <button
                          type="button"
                          className="rb-ref-link rb-mono"
                          onClick={() => void onFocusPane(run.pane_id!, node.id!)}
                        >
                          Focus {run.pane_id}
                        </button>
                      )}
                      {run.started_at && <span className="rb-mono">{run.started_at}</span>}
                    </div>
                    {(run.result_summary || run.outcome) && (
                      <div className="rb-run-outcome">
                        {run.outcome && run.result_summary
                          ? `${run.outcome} — ${run.result_summary}`
                          : (run.result_summary ?? run.outcome)}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {bundle && bundle.handoffs.length === 0 && bundle.runs.length === 0 && (
              <p className="rb-muted">No handoffs or runs recorded yet.</p>
            )}
          </section>
        )}

        {/* Comments Section */}
        {nodeId && (
          <section className="rb-insp-sec">
            <div className="rb-insp-sec-head">
              <span className="rb-sec-label-icon">
                <MessageSquare size={13} aria-hidden="true" />
                Comments
              </span>
              <span className="rb-mono">{bundle?.comments.length ?? node.commentCount}</span>
            </div>

            {bundle && bundle.comments.length > 0 ? (
              <div className="rb-comment-list">
                {bundle.comments.map((entry) => (
                  <article key={entry.id} className="rb-comment">
                    <div className="rb-comment-head">
                      <span className="rb-comment-author">{entry.author}</span>
                      <span className="rb-comment-time rb-mono">{entry.created_at}</span>
                    </div>
                    <MarkdownBlock
                      source={entry.body}
                      tree={tree}
                      onJumpRef={(targetKey) => onSelect(targetKey, { panTo: true })}
                    />
                  </article>
                ))}
              </div>
            ) : (
              <p className="rb-muted">No comments yet.</p>
            )}

            <form
              className="rb-comment-composer"
              onSubmit={(event) => {
                event.preventDefault();
                submitComment();
              }}
            >
              <textarea
                className="rb-textarea"
                rows={3}
                placeholder="Add a comment… (⌘Enter to post)"
                value={commentDraft}
                onChange={(event) => setCommentDraft(event.target.value)}
                onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                    event.preventDefault();
                    submitComment();
                  }
                }}
              />
              <div className="rb-comment-actions">
                <button
                  type="submit"
                  className="rb-btn-primary"
                  disabled={busyAction !== null || !commentDraft.trim()}
                >
                  Post comment
                </button>
              </div>
            </form>
          </section>
        )}
      </div>
    </aside>
  );
}
