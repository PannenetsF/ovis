import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { ChevronRight, Filter, FoldVertical, ListPlus, MessageSquare, Play, Plus, UnfoldVertical, X } from "lucide-react";
import { modalOpenBesides } from "../lib/shortcuts.ts";
import { StatusMark, StatusPopover } from "./RoadboardMarks.tsx";
import {
  ancestorsOf,
  computeFilterVisibility,
  hotkeyToMark,
  isFilterActive,
  RB_STATES,
  rollupNode,
  type RbFilterCriteria,
  type RbIndexedNode,
  type RbIndexedTree,
  type RbKnownMark,
} from "./types.ts";

export interface RoadboardTreeProps {
  tree: RbIndexedTree;
  selectedKey: string | null;
  onSelect: (key: string | null) => void;
  onSetMark: (taskId: string, mark: RbKnownMark, expected: RbKnownMark | null) => Promise<void>;
  onAddTask: (parentId: string, title: string) => Promise<void>;
  onAddChain: (title: string) => Promise<void>;
  keyboardEnabled: boolean;
  onNotify: (message: string) => void;
}

type GroupMode = "hierarchy" | "status";
type QuickAddMode = null | "task" | "chain";

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable;
}

function isInteractiveControl(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return target.closest('button, a, [role="button"], [role="menuitem"]') !== null;
}

export function RoadboardTree({
  tree,
  selectedKey,
  onSelect,
  onSetMark,
  onAddTask,
  onAddChain,
  keyboardEnabled,
  onNotify,
}: RoadboardTreeProps) {
  const [filter, setFilter] = useState<RbFilterCriteria>({
    status: "all",
    chainIndex: null,
    project: null,
  });
  const [groupMode, setGroupMode] = useState<GroupMode>("hierarchy");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [railOpen, setRailOpen] = useState(false);
  const [quickAdd, setQuickAdd] = useState<QuickAddMode>(null);
  const [quickAddParentId, setQuickAddParentId] = useState<string>("");
  const [quickAddTitle, setQuickAddTitle] = useState("");
  const [submittingAdd, setSubmittingAdd] = useState(false);
  const [markMenu, setMarkMenu] = useState<{
    taskId: string;
    currentMark: RbKnownMark;
    rect: DOMRect;
  } | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const quickInputRef = useRef<HTMLInputElement | null>(null);

  const filtering = isFilterActive(filter);
  const visibility = useMemo(() => computeFilterVisibility(tree, filter), [tree, filter]);

  // Project task counts for left rail
  const projectCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const task of tree.allTasks) {
      if (task.effectiveProject) {
        counts.set(task.effectiveProject, (counts.get(task.effectiveProject) ?? 0) + 1);
      }
    }
    return counts;
  }, [tree]);

  // Candidate parents for "+ Add task" (tasks, groups with an id, or chains with a detailId)
  const addParentOptions = useMemo(() => {
    const opts: Array<{ id: string; label: string }> = [];
    const walk = (node: RbIndexedNode, prefix: string): void => {
      if (node.kind === "Chain") {
        const targetId = node.detailId;
        if (targetId) {
          opts.push({ id: targetId, label: `${node.text} (${targetId})` });
        }
      } else if (node.kind === "Group" && node.id) {
        opts.push({ id: node.id, label: `${prefix}${node.text} (${node.id})` });
      } else if (node.kind === "Task" && node.id) {
        opts.push({ id: node.id, label: `${prefix}${node.id} · ${node.text}` });
      }
      const nextPrefix = node.kind === "Root" ? "" : `${prefix}  `;
      for (const child of node.children) {
        walk(child, nextPrefix);
      }
    };
    walk(tree.root, "");
    return opts;
  }, [tree]);

  // Keep selected node's ancestors expanded when selection changes externally (e.g., palette)
  useEffect(() => {
    if (!selectedKey) return;
    const node = tree.byKey.get(selectedKey);
    if (!node) return;
    const ancs = ancestorsOf(tree, node);
    if (ancs.length === 0) return;
    setCollapsed((prev) => {
      if (!ancs.some((ancestor) => prev.has(ancestor.key))) return prev;
      const next = new Set(prev);
      for (const ancestor of ancs) next.delete(ancestor.key);
      return next;
    });
  }, [selectedKey, tree]);

  // Lineage ancestor keys for continuous vertical rail highlighting
  const lineageKeys = useMemo(() => {
    const activeKey = hoverKey ?? selectedKey;
    const keys = new Set<string>();
    if (!activeKey) return keys;
    const node = tree.byKey.get(activeKey);
    if (!node) return keys;
    keys.add(node.key);
    for (const ancestor of ancestorsOf(tree, node)) {
      keys.add(ancestor.key);
    }
    return keys;
  }, [hoverKey, selectedKey, tree]);

  // Flat list of currently visible selectable rows for keyboard navigation
  const visibleRowKeys = useMemo(() => {
    const rows: string[] = [];
    if (groupMode === "status") {
      for (const state of RB_STATES) {
        for (const task of tree.allTasks) {
          if (task.mark !== state.key) continue;
          if (filtering && !visibility.directMatches.has(task.key)) continue;
          rows.push(task.key);
        }
      }
      return rows;
    }

    const walk = (node: RbIndexedNode): void => {
      if (filtering && !visibility.visibleKeys.has(node.key)) return;
      if (node.kind !== "Root") {
        rows.push(node.key);
      }
      const isFolded = !filtering && collapsed.has(node.key);
      if (isFolded) return;
      for (const child of node.children) {
        walk(child);
      }
    };
    walk(tree.root);
    return rows;
  }, [collapsed, filtering, groupMode, tree, visibility]);

  const toggleFold = useCallback((key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const expandAll = useCallback(() => {
    setCollapsed(new Set());
  }, []);

  const collapseAll = useCallback(() => {
    const next = new Set<string>();
    for (const node of tree.byKey.values()) {
      if ((node.kind === "Chain" || node.kind === "Group" || node.kind === "Task") && node.children.length > 0) {
        if (node.kind === "Group" || node.kind === "Task") {
          next.add(node.key);
        }
      }
    }
    if (next.size === 0) {
      for (const chain of tree.root.children) {
        if (chain.children.length > 0) next.add(chain.key);
      }
    }
    setCollapsed(next);
  }, [tree]);

  const openQuickAdd = useCallback(
    (mode: QuickAddMode) => {
      if (quickAdd === mode) {
        setQuickAdd(null);
        return;
      }
      setQuickAdd(mode);
      setQuickAddTitle("");
      if (mode === "task") {
        const selected = selectedKey ? tree.byKey.get(selectedKey) : null;
        let preferred = "";
        if (selected?.id) {
          preferred = selected.id;
        } else if (selected?.detailId) {
          preferred = selected.detailId;
        } else if (addParentOptions.length > 0) {
          preferred = addParentOptions[0]!.id;
        }
        setQuickAddParentId(preferred);
      }
      requestAnimationFrame(() => {
        quickInputRef.current?.focus();
      });
    },
    [addParentOptions, quickAdd, selectedKey, tree],
  );

  const submitQuickAdd = useCallback(async () => {
    const title = quickAddTitle.trim();
    if (!title || submittingAdd) return;
    setSubmittingAdd(true);
    try {
      if (quickAdd === "chain") {
        await onAddChain(title);
        onNotify(`Added chain "${title}"`);
      } else if (quickAdd === "task") {
        if (!quickAddParentId) {
          onNotify("Select a parent node first.");
          return;
        }
        await onAddTask(quickAddParentId, title);
        onNotify(`Added task "${title}"`);
      }
      setQuickAddTitle("");
      setQuickAdd(null);
    } catch (error: unknown) {
      onNotify(error instanceof Error ? error.message : "Failed to add item");
    } finally {
      setSubmittingAdd(false);
    }
  }, [onAddChain, onAddTask, onNotify, quickAdd, quickAddParentId, quickAddTitle, submittingAdd]);

  const handleMarkTrigger = useCallback(
    (event: MouseEvent<HTMLButtonElement>, task: RbIndexedNode) => {
      event.stopPropagation();
      if (!task.id || !task.mark) return;
      if (event.shiftKey) {
        const nextMark: RbKnownMark = task.mark === "Done" ? "Open" : "Done";
        void onSetMark(task.id, nextMark, task.mark);
        return;
      }
      const rect = event.currentTarget.getBoundingClientRect();
      setMarkMenu({ taskId: task.id, currentMark: task.mark, rect });
    },
    [onSetMark],
  );

  // Keyboard navigation
  useEffect(() => {
    if (!keyboardEnabled) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (modalOpenBesides(null)) return;
      if (isEditableElement(event.target)) return;
      if (markMenu) return;

      if (event.key === "ArrowDown" || event.key === "j") {
        if (visibleRowKeys.length === 0) return;
        event.preventDefault();
        const idx = selectedKey ? visibleRowKeys.indexOf(selectedKey) : -1;
        const nextIdx = idx < 0 ? 0 : Math.min(visibleRowKeys.length - 1, idx + 1);
        const nextKey = visibleRowKeys[nextIdx];
        if (nextKey) onSelect(nextKey);
        return;
      }

      if (event.key === "ArrowUp" || event.key === "k") {
        if (visibleRowKeys.length === 0) return;
        event.preventDefault();
        const idx = selectedKey ? visibleRowKeys.indexOf(selectedKey) : visibleRowKeys.length;
        const prevIdx = Math.max(0, idx - 1);
        const prevKey = visibleRowKeys[prevIdx];
        if (prevKey) onSelect(prevKey);
        return;
      }

      if (!selectedKey) return;
      const node = tree.byKey.get(selectedKey);
      if (!node) return;

      if (event.key === "ArrowRight") {
        if (node.children.length > 0 && collapsed.has(node.key)) {
          event.preventDefault();
          toggleFold(node.key);
        }
        return;
      }

      if (event.key === "ArrowLeft") {
        if (node.children.length > 0 && !collapsed.has(node.key)) {
          event.preventDefault();
          toggleFold(node.key);
        } else if (node.parentKey && node.parentKey !== "root") {
          event.preventDefault();
          onSelect(node.parentKey);
        }
        return;
      }

      if (event.key === " ") {
        if (isInteractiveControl(event.target)) return;
        if (node.children.length > 0) {
          event.preventDefault();
          toggleFold(node.key);
        }
        return;
      }

      if (node.kind === "Task" && node.id && node.mark) {
        if (event.key === "x") {
          event.preventDefault();
          const nextMark: RbKnownMark = node.mark === "Done" ? "Open" : "Done";
          void onSetMark(node.id, nextMark, node.mark);
          return;
        }
        const byHotkey = hotkeyToMark(event.key);
        if (byHotkey) {
          event.preventDefault();
          void onSetMark(node.id, byHotkey, node.mark);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [collapsed, keyboardEnabled, markMenu, onSelect, onSetMark, selectedKey, toggleFold, tree, visibleRowKeys]);

  // Scroll selected row into view smoothly when changed via keyboard / palette
  useEffect(() => {
    if (!selectedKey || !scrollRef.current) return;
    const el = scrollRef.current.querySelector<HTMLElement>(`[data-rb-key="${CSS.escape(selectedKey)}"]`);
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [selectedKey]);

  const filterChips = useMemo(() => {
    const chips: Array<{ key: string; label: string; clear: () => void }> = [];
    if (filter.status !== "all") {
      chips.push({
        key: "status",
        label: filter.status === "active" ? "Status: Active" : `Status: ${filter.status}`,
        clear: () => setFilter((prev) => ({ ...prev, status: "all" })),
      });
    }
    if (filter.chainIndex !== null) {
      const chain = tree.byKey.get(`c:${filter.chainIndex}`);
      chips.push({
        key: "chain",
        label: `Chain: ${chain?.text ?? `#${filter.chainIndex + 1}`}`,
        clear: () => setFilter((prev) => ({ ...prev, chainIndex: null })),
      });
    }
    if (filter.project !== null) {
      chips.push({
        key: "project",
        label: `Project: ${filter.project}`,
        clear: () => setFilter((prev) => ({ ...prev, project: null })),
      });
    }
    return chips;
  }, [filter, tree]);

  const renderTaskRow = (node: RbIndexedNode, depth: number, showCrumb: boolean) => {
    const isDirect = !filtering || visibility.directMatches.has(node.key);
    const isAncestorContext = filtering && !isDirect;
    const isSelected = selectedKey === node.key;
    const hasKids = node.children.length > 0;
    const isOpen = filtering || !collapsed.has(node.key);
    const indentPx = showCrumb ? 10 : 12 + depth * 20;
    const guideX = indentPx + 9;
    const mark = node.mark ?? "Open";
    const rowStateCls =
      mark === "Done" ? " is-done" : mark === "Cancelled" ? " is-cancelled" : "";
    const crumb = showCrumb
      ? ancestorsOf(tree, node)
          .map((anc) => anc.text)
          .join(" / ")
      : "";

    return (
      <div
        key={node.key}
        className={`rb-tree-branch${lineageKeys.has(node.key) ? " is-lineage" : ""}`}
      >
        <div
          className={`rb-task-row${rowStateCls}${isSelected ? " is-selected" : ""}`}
          style={{ paddingLeft: `${indentPx}px`, "--rb-row-indent": `${indentPx}px` } as CSSProperties}
          data-rb-key={node.key}
          data-context={isAncestorContext ? "ancestor" : undefined}
          onMouseEnter={() => setHoverKey(node.key)}
          onMouseLeave={() => setHoverKey((prev) => (prev === node.key ? null : prev))}
          onClick={() => onSelect(node.key)}
        >
          {!showCrumb && (
            <button
              type="button"
              className={`rb-caret-btn${hasKids ? (isOpen ? " is-open" : "") : " is-leaf"}`}
              aria-label={hasKids ? (isOpen ? "Collapse subtasks" : "Expand subtasks") : undefined}
              tabIndex={hasKids ? 0 : -1}
              onClick={(event) => {
                event.stopPropagation();
                if (hasKids) toggleFold(node.key);
              }}
            >
              <ChevronRight size={13} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="rb-task-mark-btn"
            aria-label={`Status: ${mark}. Click to change or Shift+click to toggle Done.`}
            title={`${mark} (Shift+click toggles Done)`}
            onClick={(event) => handleMarkTrigger(event, node)}
          >
            <StatusMark mark={mark} size={15} />
          </button>
          {node.id && <span className="rb-task-id rb-mono">{node.id}</span>}
          {node.priority && <span className="rb-prio-dot" title="High priority" />}
          <span className="rb-task-text" title={node.text}>
            {node.text}
          </span>
          {showCrumb && crumb && (
            <span className="rb-task-crumb" title={crumb}>
              {crumb}
            </span>
          )}
          <span className="rb-task-meta">
            {node.ownProject && (
              <span className="rb-badge rb-badge-project rb-mono" title={`Bound project: ${node.ownProject}`}>
                {node.ownProject}
              </span>
            )}
            {node.handoffPane && (
              <span className="rb-badge rb-badge-pane rb-mono" title={`Coordinator pane ${node.handoffPane}`}>
                {node.handoffPane}
              </span>
            )}
            {node.runCount > 0 && (
              <span className="rb-meta-plain rb-mono" title={`${node.runCount} run(s)`}>
                <Play size={11} aria-hidden="true" />
                {node.runCount}
              </span>
            )}
            {node.commentCount > 0 && (
              <span className="rb-meta-plain rb-mono" title={`${node.commentCount} comment(s)`}>
                <MessageSquare size={11} aria-hidden="true" />
                {node.commentCount}
              </span>
            )}
            <span className="rb-line-num rb-mono" title={`roadmap.md line ${node.line}`}>
              L{node.line}
            </span>
          </span>
        </div>

        {!showCrumb && hasKids && isOpen && (
          <div className="rb-branch-children" style={{ "--rb-guide-x": `${guideX}px` } as CSSProperties}>
            {node.children
              .filter((child) => !filtering || visibility.visibleKeys.has(child.key))
              .map((child) => renderNode(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  const renderGroupRow = (node: RbIndexedNode, depth: number) => {
    const isSelected = selectedKey === node.key;
    const hasKids = node.children.length > 0;
    const isOpen = filtering || !collapsed.has(node.key);
    const rollup = rollupNode(node);
    const indentPx = 22 + (depth - 1) * 18;
    const guideX = indentPx + 9;

    return (
      <div
        key={node.key}
        className={`rb-tree-branch${lineageKeys.has(node.key) ? " is-lineage" : ""}`}
      >
        <div
          className={`rb-group-row${isSelected ? " is-selected" : ""}`}
          style={{ paddingLeft: `${indentPx}px` }}
          data-rb-key={node.key}
          data-context={filtering ? "ancestor" : undefined}
          onMouseEnter={() => setHoverKey(node.key)}
          onMouseLeave={() => setHoverKey((prev) => (prev === node.key ? null : prev))}
          onClick={() => onSelect(node.key)}
        >
          <button
            type="button"
            className={`rb-caret-btn${hasKids ? (isOpen ? " is-open" : "") : " is-leaf"}`}
            aria-label={hasKids ? (isOpen ? "Collapse group" : "Expand group") : undefined}
            tabIndex={hasKids ? 0 : -1}
            onClick={(event) => {
              event.stopPropagation();
              if (hasKids) toggleFold(node.key);
            }}
          >
            <ChevronRight size={13} aria-hidden="true" />
          </button>
          <span className="rb-group-title" title={node.text}>
            {node.text}
          </span>
          <span className="rb-group-count rb-mono">
            {rollup.done}/{rollup.nonCancelled}
          </span>
          <span className="rb-line-num rb-mono">L{node.line}</span>
        </div>

        {hasKids && isOpen && (
          <div className="rb-branch-children" style={{ "--rb-guide-x": `${guideX}px` } as CSSProperties}>
            {node.children
              .filter((child) => !filtering || visibility.visibleKeys.has(child.key))
              .map((child) => renderNode(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  const renderNode = (node: RbIndexedNode, depth: number) => {
    if (node.kind === "Group") return renderGroupRow(node, depth);
    return renderTaskRow(node, depth, false);
  };

  const visibleChains = tree.root.children.filter(
    (chain) => !filtering || visibility.visibleKeys.has(chain.key),
  );

  return (
    <div className="rb-tree-layout">
      <div
        className={`rb-rail-scrim${railOpen ? " is-open" : ""}`}
        aria-hidden="true"
        onClick={() => setRailOpen(false)}
      />
      <aside className={`rb-rail${railOpen ? " is-open" : ""}`} aria-label="Roadboard filters">
        <div className="rb-side-group">
          <div className="rb-side-head">STATUS</div>
          <button
            type="button"
            className={`rb-side-item${filter.status === "all" ? " is-active" : ""}`}
            onClick={() => {
              setFilter((prev) => ({ ...prev, status: "all" }));
              setRailOpen(false);
            }}
          >
            <span className="rb-side-label">All tasks</span>
            <span className="rb-side-count rb-mono">{tree.stats.total}</span>
          </button>
          <button
            type="button"
            className={`rb-side-item${filter.status === "active" ? " is-active" : ""}`}
            onClick={() => {
              setFilter((prev) => ({ ...prev, status: "active" }));
              setRailOpen(false);
            }}
          >
            <span className="rb-side-label">Active</span>
            <span className="rb-side-count rb-mono">{tree.stats.active}</span>
          </button>
          {RB_STATES.map((state) => (
            <button
              key={state.key}
              type="button"
              className={`rb-side-item${filter.status === state.key ? " is-active" : ""}`}
              onClick={() => {
                setFilter((prev) => ({ ...prev, status: state.key }));
                setRailOpen(false);
              }}
            >
              <span className="rb-st-icon">
                <StatusMark mark={state.key} size={14} />
              </span>
              <span className="rb-side-label">{state.label}</span>
              <span className="rb-side-count rb-mono">{tree.stats.counts[state.key]}</span>
            </button>
          ))}
        </div>

        <div className="rb-side-group">
          <div className="rb-side-head">CHAINS</div>
          <button
            type="button"
            className={`rb-side-item${filter.chainIndex === null ? " is-active" : ""}`}
            onClick={() => {
              setFilter((prev) => ({ ...prev, chainIndex: null }));
              setRailOpen(false);
            }}
          >
            <span className="rb-side-label">All chains</span>
            <span className="rb-side-count rb-mono">{tree.root.children.length}</span>
          </button>
          {tree.root.children.map((chain) => {
            const rollup = rollupNode(chain);
            return (
              <button
                key={chain.key}
                type="button"
                className={`rb-side-item${filter.chainIndex === chain.chainIndex ? " is-active" : ""}`}
                onClick={() => {
                  setFilter((prev) => ({
                    ...prev,
                    chainIndex: prev.chainIndex === chain.chainIndex ? null : chain.chainIndex,
                  }));
                  setRailOpen(false);
                }}
              >
                <span className="rb-side-label" title={chain.text}>
                  {chain.text}
                </span>
                <span className="rb-side-count rb-mono">
                  {rollup.done}/{rollup.nonCancelled}
                </span>
              </button>
            );
          })}
        </div>

        {tree.projects.length > 0 && (
          <div className="rb-side-group">
            <div className="rb-side-head">PROJECTS</div>
            {tree.projects.map((proj) => (
              <button
                key={proj}
                type="button"
                className={`rb-side-item${filter.project === proj ? " is-active" : ""}`}
                onClick={() => {
                  setFilter((prev) => ({ ...prev, project: prev.project === proj ? null : proj }));
                  setRailOpen(false);
                }}
              >
                <span className="rb-side-label rb-mono" title={proj}>
                  {proj}
                </span>
                <span className="rb-side-count rb-mono">{projectCounts.get(proj) ?? 0}</span>
              </button>
            ))}
          </div>
        )}
      </aside>

      <div className="rb-tree-main">
        <div className="rb-tree-toolbar">
          <button
            type="button"
            className="rb-btn-icon rb-mobile-side-btn"
            aria-label="Toggle filter sidebar"
            aria-expanded={railOpen}
            onClick={() => setRailOpen((prev) => !prev)}
          >
            <Filter size={15} aria-hidden="true" />
          </button>

          <span className="rb-toolbar-title">
            {filter.chainIndex !== null
              ? tree.byKey.get(`c:${filter.chainIndex}`)?.text ?? "Chain"
              : tree.root.text}
          </span>

          {filterChips.map((chip) => (
            <span key={chip.key} className="rb-filter-chip">
              <span className="rb-filter-chip-label">{chip.label}</span>
              <button type="button" aria-label={`Remove ${chip.label}`} onClick={chip.clear}>
                <X size={12} aria-hidden="true" />
              </button>
            </span>
          ))}
          {filterChips.length > 1 && (
            <button
              type="button"
              className="rb-btn-ghost"
              onClick={() => setFilter({ status: "all", chainIndex: null, project: null })}
            >
              Clear
            </button>
          )}

          <div className="rb-toolbar-spacer" />

          <div className="rb-seg" role="group" aria-label="Grouping mode">
            <button
              type="button"
              className={`rb-seg-opt${groupMode === "hierarchy" ? " is-active" : ""}`}
              aria-pressed={groupMode === "hierarchy"}
              onClick={() => setGroupMode("hierarchy")}
            >
              Hierarchy
            </button>
            <button
              type="button"
              className={`rb-seg-opt${groupMode === "status" ? " is-active" : ""}`}
              aria-pressed={groupMode === "status"}
              onClick={() => setGroupMode("status")}
            >
              Status
            </button>
          </div>

          {groupMode === "hierarchy" && (
            <>
              <button
                type="button"
                className="rb-btn-icon"
                title="Expand all"
                aria-label="Expand all"
                onClick={expandAll}
              >
                <UnfoldVertical size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="rb-btn-icon"
                title="Collapse all"
                aria-label="Collapse all"
                onClick={collapseAll}
              >
                <FoldVertical size={15} aria-hidden="true" />
              </button>
            </>
          )}

          <button
            type="button"
            className={`rb-btn-subtle${quickAdd === "chain" ? " is-active" : ""}`}
            onClick={() => openQuickAdd("chain")}
          >
            <ListPlus size={14} aria-hidden="true" />
            <span>Add chain</span>
          </button>
          <button
            type="button"
            className={`rb-btn-subtle${quickAdd === "task" ? " is-active" : ""}`}
            onClick={() => openQuickAdd("task")}
          >
            <Plus size={14} aria-hidden="true" />
            <span>Add task</span>
          </button>
        </div>

        {quickAdd !== null && (
          <form
            className="rb-quick-add-bar"
            onSubmit={(event) => {
              event.preventDefault();
              void submitQuickAdd();
            }}
          >
            {quickAdd === "task" && (
              <select
                className="rb-quick-add-select"
                aria-label="Parent node"
                value={quickAddParentId}
                onChange={(event) => setQuickAddParentId(event.target.value)}
              >
                {addParentOptions.length === 0 && <option value="">No parent nodes</option>}
                {addParentOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            )}
            <input
              ref={quickInputRef}
              type="text"
              className="rb-input rb-quick-add-input"
              placeholder={quickAdd === "chain" ? "New chain title…" : "New task title…"}
              value={quickAddTitle}
              onChange={(event) => setQuickAddTitle(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setQuickAdd(null);
                }
              }}
            />
            <button
              type="submit"
              className="rb-btn-primary"
              disabled={submittingAdd || !quickAddTitle.trim() || (quickAdd === "task" && !quickAddParentId)}
            >
              {submittingAdd ? "Adding…" : "Add"}
            </button>
            <button type="button" className="rb-btn-ghost" onClick={() => setQuickAdd(null)}>
              Cancel
            </button>
          </form>
        )}

        <div ref={scrollRef} className="rb-tree-scroll">
          <div className="rb-tree-inner">
            {groupMode === "status" ? (
              (() => {
                const sections = RB_STATES.map((state) => ({
                  state,
                  tasks: tree.allTasks.filter(
                    (task) => task.mark === state.key && (!filtering || visibility.directMatches.has(task.key)),
                  ),
                })).filter((section) => section.tasks.length > 0);

                if (sections.length === 0) {
                  return <div className="rb-empty-state">No tasks match the current filter.</div>;
                }

                return sections.map(({ state, tasks }) => (
                  <section key={state.key} className="rb-status-sec">
                    <div className="rb-status-sec-head">
                      <StatusMark mark={state.key} size={15} />
                      <span>{state.label}</span>
                      <span className="rb-side-count rb-mono">{tasks.length}</span>
                    </div>
                    {tasks.map((task) => renderTaskRow(task, 0, true))}
                  </section>
                ));
              })()
            ) : visibleChains.length === 0 ? (
              <div className="rb-empty-state">
                {filtering
                  ? "No tasks match the current filter."
                  : "No chains yet. Click Add chain to start your roadmap."}
              </div>
            ) : (
              visibleChains.map((chain) => {
                const rollup = rollupNode(chain);
                const isSelected = selectedKey === chain.key;
                const hasKids = chain.children.length > 0;
                const isOpen = filtering || !collapsed.has(chain.key);

                return (
                  <section
                    key={chain.key}
                    className={`rb-chain-block${lineageKeys.has(chain.key) ? " is-lineage" : ""}`}
                  >
                    <div
                      className={`rb-chain-row${isSelected ? " is-selected" : ""}`}
                      data-rb-key={chain.key}
                      onMouseEnter={() => setHoverKey(chain.key)}
                      onMouseLeave={() => setHoverKey((prev) => (prev === chain.key ? null : prev))}
                      onClick={() => onSelect(chain.key)}
                    >
                      <button
                        type="button"
                        className={`rb-caret-btn${hasKids ? (isOpen ? " is-open" : "") : " is-leaf"}`}
                        aria-label={hasKids ? (isOpen ? "Collapse chain" : "Expand chain") : undefined}
                        tabIndex={hasKids ? 0 : -1}
                        onClick={(event) => {
                          event.stopPropagation();
                          if (hasKids) toggleFold(chain.key);
                        }}
                      >
                        <ChevronRight size={14} aria-hidden="true" />
                      </button>
                      <span className="rb-chain-title">{chain.text}</span>
                      {chain.detailId && (
                        <span className="rb-chain-ref rb-mono">{chain.detailId}</span>
                      )}
                      <span className="rb-chain-count rb-mono">
                        {rollup.done}/{rollup.nonCancelled}
                      </span>
                      <span className="rb-line-num rb-mono">L{chain.line}</span>
                    </div>

                    {hasKids && isOpen && (
                      <div
                        className="rb-chain-children"
                        style={{ "--rb-guide-x": "17px" } as CSSProperties}
                      >
                        {chain.children
                          .filter((child) => !filtering || visibility.visibleKeys.has(child.key))
                          .map((child) => renderNode(child, 1))}
                      </div>
                    )}
                  </section>
                );
              })
            )}
          </div>
        </div>
      </div>

      <StatusPopover
        open={markMenu !== null}
        anchorRect={markMenu?.rect ?? null}
        currentMark={markMenu?.currentMark ?? "Open"}
        onSelect={(nextMark) => {
          if (markMenu) {
            void onSetMark(markMenu.taskId, nextMark, markMenu.currentMark);
          }
        }}
        onClose={() => setMarkMenu(null)}
      />
    </div>
  );
}
