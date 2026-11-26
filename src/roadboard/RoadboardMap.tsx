import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, HelpCircle, Map as MapIcon, Maximize2, Minus, Plus } from "lucide-react";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { modalOpenBesides } from "../lib/shortcuts.ts";
import { appendSvgMarkChildren, StatusMark, StatusPopover } from "./RoadboardMarks.tsx";
import {
  ancestorsOf,
  descendantsOf,
  hotkeyToMark,
  RB_ACTIVE_MARKS,
  RB_STATES,
  RB_STATE_BY_KEY,
  rollupNode,
  type RbIndexedNode,
  type RbIndexedTree,
  type RbKnownMark,
} from "./types.ts";

export interface RoadboardMapProps {
  tree: RbIndexedTree;
  selectedKey: string | null;
  onSelect: (key: string | null) => void;
  onSetMark: (taskId: string, mark: RbKnownMark, expected: RbKnownMark | null) => Promise<void>;
  keyboardEnabled: boolean;
  focusRequest: { key: string; serial: number } | null;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const COL_GAP = 42;
const PILL_OFFSET = 6;
const PILL_H = 20;
const MAX_W: Readonly<Record<RbIndexedNode["kind"], number>> = {
  Root: 132,
  Chain: 232,
  Group: 264,
  Task: 300,
};
const MAX_W_TAGGED_TASK = 360;
const MAX_TAG_W = 136;
const NODE_H: Readonly<Record<RbIndexedNode["kind"], number>> = {
  Root: 38,
  Chain: 34,
  Group: 26,
  Task: 32,
};

const UI_FONT_FAMILY =
  '"Pretendard Variable", Pretendard, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif';
const MONO_FONT_FAMILY =
  '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace';

interface LayoutBox {
  node: RbIndexedNode;
  depth: number;
  w: number;
  h: number;
  label: string;
  countText: string;
  tagText: string;
  tagIsRun: boolean;
  tagW: number;
  countW: number;
  idW: number;
  textStartX: number;
  maxTextPx: number;
  hasKids: boolean;
  isCollapsed: boolean;
  pillLabel: string;
  pillW: number;
  children: LayoutBox[];
  subH: number;
  absX: number;
  absY: number;
}

interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable;
}

function createSvgElement(tag: string, attrs: Record<string, string | number> = {}): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    el.setAttribute(key, String(value));
  }
  return el;
}

function createTextMeasurer() {
  const canvas = typeof document !== "undefined" ? document.createElement("canvas") : null;
  const ctx = canvas?.getContext("2d") ?? null;

  const measureTextPx = (text: string, weight: number, size: number, mono = false): number => {
    const str = String(text ?? "");
    if (!ctx) return Math.ceil(str.length * size * 0.62);
    ctx.font = `${weight} ${size}px ${mono ? MONO_FONT_FAMILY : UI_FONT_FAMILY}`;
    return Math.ceil(ctx.measureText(str).width * 1.03);
  };

  const truncatePx = (
    text: string,
    maxPx: number,
    weight: number,
    size: number,
    mono = false,
  ): string => {
    const str = String(text ?? "");
    if (measureTextPx(str, weight, size, mono) <= maxPx) return str;
    const ell = "…";
    const ellW = measureTextPx(ell, weight, size, mono);
    const budget = Math.max(8, maxPx - ellW);
    let lo = 0;
    let hi = str.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (measureTextPx(str.slice(0, mid), weight, size, mono) <= budget) lo = mid;
      else hi = mid - 1;
    }
    return str.slice(0, Math.max(1, lo)) + ell;
  };

  return { measureTextPx, truncatePx };
}

function clampSvgText(textEl: SVGTextElement, fullText: string, maxPx: number): void {
  if (!textEl || typeof textEl.getComputedTextLength !== "function") return;
  try {
    if (textEl.getComputedTextLength() <= maxPx) return;
    let str = textEl.textContent || fullText;
    if (str.endsWith("…")) str = str.slice(0, -1);
    while (str.length > 1) {
      str = str.slice(0, -1);
      textEl.textContent = `${str}…`;
      if (textEl.getComputedTextLength() <= maxPx) return;
    }
  } catch {
    // Ignore detached SVG measurement edge cases
  }
}

function chainStripeColor(node: RbIndexedNode): string {
  const rollup = rollupNode(node);
  if (rollup.blocked > 0) return "var(--rb-st-blocked)";
  if (rollup.started > 0) return "var(--rb-st-started)";
  if (rollup.nonCancelled > 0 && rollup.done === rollup.nonCancelled) return "var(--rb-st-done)";
  return "var(--border-strong)";
}

function computeSmartCollapsed(tree: RbIndexedTree, selectedKey: string | null): Set<string> {
  const next = new Set<string>();
  const keepOpen = new Set<string>();
  const selNode = selectedKey ? tree.byKey.get(selectedKey) ?? null : null;
  if (selNode) {
    for (const anc of ancestorsOf(tree, selNode)) keepOpen.add(anc.key);
  }

  for (const chain of tree.root.children) {
    const hasGroups = chain.children.some((child) => child.kind === "Group");
    if (!hasGroups && chain.children.length > 0 && !keepOpen.has(chain.key)) {
      next.add(chain.key);
      continue;
    }
    for (const child of chain.children) {
      if (child.kind === "Group" && child.children.length > 0 && !keepOpen.has(child.key)) {
        next.add(child.key);
      } else if (
        child.kind === "Task" &&
        child.children.length > 0 &&
        child.mark === "Done" &&
        !keepOpen.has(child.key)
      ) {
        next.add(child.key);
      }
    }
  }
  return next;
}

function MapChainsMenu({
  open,
  tree,
  onPickChain,
  onClose,
}: {
  open: boolean;
  tree: RbIndexedTree;
  onPickChain: (chainKey: string) => void;
  onClose: () => void;
}) {
  usePhoneSheetBack(onClose, open);
  if (!open) return null;
  return (
    <div className="rb-cap-menu" role="menu" aria-label="Jump to chain">
      {tree.root.children.length === 0 ? (
        <div className="rb-cap-empty">No chains</div>
      ) : (
        tree.root.children.map((chain) => {
          const rollup = rollupNode(chain);
          return (
            <button
              key={chain.key}
              type="button"
              role="menuitem"
              className="rb-pop-item"
              onClick={() => {
                onPickChain(chain.key);
                onClose();
              }}
            >
              <span className="rb-pop-label">{chain.text}</span>
              <span className="rb-pop-right rb-mono">
                {rollup.done}/{rollup.nonCancelled}
              </span>
            </button>
          );
        })
      )}
    </div>
  );
}

function MapFilterMenu({
  open,
  activeOnly,
  filterStates,
  onToggleActiveOnly,
  onToggleState,
  onClear,
  onClose,
}: {
  open: boolean;
  activeOnly: boolean;
  filterStates: ReadonlySet<RbKnownMark>;
  onToggleActiveOnly: () => void;
  onToggleState: (mark: RbKnownMark) => void;
  onClear: () => void;
  onClose: () => void;
}) {
  usePhoneSheetBack(onClose, open);
  if (!open) return null;
  return (
    <div className="rb-cap-menu" role="menu" aria-label="Filter map by status">
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={activeOnly}
        className={`rb-pop-item${activeOnly ? " is-active" : ""}`}
        onClick={onToggleActiveOnly}
      >
        <span className="rb-pop-label">Active tasks only</span>
        <span className="rb-pop-right">{activeOnly ? "On" : ""}</span>
      </button>
      <div className="rb-pop-sep" />
      {RB_STATES.map((state) => {
        const checked = filterStates.has(state.key);
        return (
          <button
            key={state.key}
            type="button"
            role="menuitemcheckbox"
            aria-checked={checked}
            className={`rb-pop-item${checked ? " is-active" : ""}`}
            onClick={() => onToggleState(state.key)}
          >
            <span className="rb-st-icon">
              <StatusMark mark={state.key} size={14} />
            </span>
            <span className="rb-pop-label">{state.label}</span>
            <span className="rb-pop-right">{checked ? "✓" : ""}</span>
          </button>
        );
      })}
      {(activeOnly || filterStates.size > 0) && (
        <>
          <div className="rb-pop-sep" />
          <button
            type="button"
            role="menuitem"
            className="rb-pop-item"
            onClick={() => {
              onClear();
              onClose();
            }}
          >
            <span className="rb-pop-label">Clear filters</span>
          </button>
        </>
      )}
    </div>
  );
}

export function RoadboardMap({
  tree,
  selectedKey,
  onSelect,
  onSetMark,
  keyboardEnabled,
  focusRequest,
}: RoadboardMapProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const vpRef = useRef<SVGGElement | null>(null);
  const edgesRef = useRef<SVGGElement | null>(null);
  const nodesRef = useRef<SVGGElement | null>(null);
  const minimapRef = useRef<SVGSVGElement | null>(null);
  const capsuleRef = useRef<HTMLDivElement | null>(null);

  const measurerRef = useRef<ReturnType<typeof createTextMeasurer> | null>(null);
  if (!measurerRef.current) {
    measurerRef.current = createTextMeasurer();
  }

  const [foldMode, setFoldMode] = useState<"smart" | "all">("smart");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => computeSmartCollapsed(tree, selectedKey));
  const [filterActiveOnly, setFilterActiveOnly] = useState(false);
  const [filterStates, setFilterStates] = useState<Set<RbKnownMark>>(() => new Set());
  const [minimapOpen, setMinimapOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [openMenu, setOpenMenu] = useState<null | "chains" | "filter">(null);
  const [zoomPct, setZoomPct] = useState(90);
  const [markMenu, setMarkMenu] = useState<{
    taskId: string;
    currentMark: RbKnownMark;
    rect: DOMRect;
  } | null>(null);

  // Mutable canvas state (no React re-render during 60fps pan/zoom/hover!)
  const viewRef = useRef({ x: 40, y: 40, k: 0.9 });
  const hoverKeyRef = useRef<string | null>(null);
  const lastFocusSerialRef = useRef<number | null>(null);
  const selectedKeyRef = useRef<string | null>(selectedKey);
  selectedKeyRef.current = selectedKey;
  const treeRef = useRef<RbIndexedTree>(tree);
  treeRef.current = tree;
  const filterActiveOnlyRef = useRef(filterActiveOnly);
  filterActiveOnlyRef.current = filterActiveOnly;
  const filterStatesRef = useRef(filterStates);
  filterStatesRef.current = filterStates;

  const layoutNodesRef = useRef<LayoutBox[]>([]);
  const layoutEdgesRef = useRef<Array<{ from: LayoutBox; to: LayoutBox }>>([]);
  const nodeElByKeyRef = useRef<Map<string, { g: SVGGElement; box: LayoutBox }>>(new Map());
  const edgeRecordsRef = useRef<Array<{ el: SVGPathElement; fromKey: string; toKey: string }>>([]);
  const graphBoundsRef = useRef<Bounds>({ minX: 0, minY: 0, maxX: 100, maxY: 100 });
  const mmTransformRef = useRef({ k: 1, ox: 0, oy: 0 });
  const hasInitializedFitRef = useRef(false);
  const dragMovedRef = useRef(false);

  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onSetMarkRef = useRef(onSetMark);
  onSetMarkRef.current = onSetMark;

  const updateMinimapViewport = useCallback(() => {
    const mmSvg = minimapRef.current;
    const stage = stageRef.current;
    if (!mmSvg || !stage) return;
    const vpRect = mmSvg.querySelector<SVGRectElement>("[data-mm-vp]");
    if (!vpRect) return;
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const { x, y, k } = viewRef.current;
    const gb = graphBoundsRef.current;
    const padX = (gb.maxX - gb.minX) * 0.12 + 40;
    const padY = (gb.maxY - gb.minY) * 0.12 + 40;
    const envMinX = gb.minX - padX;
    const envMaxX = gb.maxX + padX;
    const envMinY = gb.minY - padY;
    const envMaxY = gb.maxY + padY;

    const rawX1 = -x / k;
    const rawY1 = -y / k;
    const rawX2 = rawX1 + rect.width / k;
    const rawY2 = rawY1 + rect.height / k;

    const x1 = Math.max(envMinX, Math.min(envMaxX - 10, rawX1));
    const y1 = Math.max(envMinY, Math.min(envMaxY - 10, rawY1));
    const x2 = Math.max(x1 + 10, Math.min(envMaxX, rawX2));
    const y2 = Math.max(y1 + 10, Math.min(envMaxY, rawY2));

    vpRect.setAttribute("x", String(x1));
    vpRect.setAttribute("y", String(y1));
    vpRect.setAttribute("width", String(x2 - x1));
    vpRect.setAttribute("height", String(y2 - y1));
  }, []);

  const applyView = useCallback(() => {
    const vp = vpRef.current;
    if (!vp) return;
    const { x, y, k } = viewRef.current;
    vp.setAttribute("transform", `translate(${x}, ${y}) scale(${k})`);
    const nextPct = Math.round(k * 100);
    setZoomPct((prev) => (prev === nextPct ? prev : nextPct));
    updateMinimapViewport();
  }, [updateMinimapViewport]);

  const fitToBounds = useCallback(
    (bounds: Bounds = graphBoundsRef.current, maxScale = 1.02) => {
      const stage = stageRef.current;
      if (!stage) return;
      const rect = stage.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0)) return;
      hasInitializedFitRef.current = true;
      const padTop = 58;
      const padBottom = 56;
      const padLeft = 28;
      const padRight = 28;
      const availW = Math.max(120, rect.width - padLeft - padRight);
      const availH = Math.max(120, rect.height - padTop - padBottom);
      const bw = Math.max(1, bounds.maxX - bounds.minX);
      const bh = Math.max(1, bounds.maxY - bounds.minY);
      const k = Math.max(0.22, Math.min(maxScale, availW / bw, availH / bh));
      viewRef.current = {
        k,
        x: padLeft + (availW - bw * k) / 2 - bounds.minX * k,
        y: padTop + (availH - bh * k) / 2 - bounds.minY * k,
      };
      applyView();
    },
    [applyView],
  );

  const panToNode = useCallback(
    (key: string) => {
      const rec = nodeElByKeyRef.current.get(key);
      const stage = stageRef.current;
      if (!rec || !stage) return;
      const rect = stage.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const k = Math.max(0.75, Math.min(1.05, viewRef.current.k));
      viewRef.current = {
        k,
        x: rect.width * 0.45 - (rec.box.absX + rec.box.w / 2) * k,
        y: rect.height * 0.5 - rec.box.absY * k,
      };
      applyView();
    },
    [applyView],
  );

  const zoomAroundPoint = useCallback(
    (factor: number, px: number, py: number) => {
      const prev = viewRef.current;
      const nextK = Math.max(0.18, Math.min(2.2, prev.k * factor));
      const ratio = nextK / prev.k;
      viewRef.current = {
        k: nextK,
        x: px - (px - prev.x) * ratio,
        y: py - (py - prev.y) * ratio,
      };
      applyView();
    },
    [applyView],
  );

  const zoomCenter = useCallback(
    (factor: number) => {
      const stage = stageRef.current;
      if (!stage) return;
      const rect = stage.getBoundingClientRect();
      zoomAroundPoint(factor, rect.width / 2, rect.height / 2);
    },
    [zoomAroundPoint],
  );

  const syncVisualClasses = useCallback(() => {
    const activeTree = treeRef.current;
    const activeOnly = filterActiveOnlyRef.current;
    const fStates = filterStatesRef.current;
    const filtering = activeOnly || fStates.size > 0;
    const nodeMap = nodeElByKeyRef.current;
    const hoverKey = hoverKeyRef.current;
    const selKey = selectedKeyRef.current;

    const isHovering = Boolean(hoverKey && nodeMap.has(hoverKey));
    const focusKey = isHovering ? hoverKey : selKey && nodeMap.has(selKey) ? selKey : null;
    const focusNode = focusKey ? activeTree.byKey.get(focusKey) ?? null : null;

    const upNodes = new Set<string>();
    const downNodes = new Set<string>();
    if (focusNode && focusNode.kind !== "Root") {
      upNodes.add("root");
      for (const anc of ancestorsOf(activeTree, focusNode)) upNodes.add(anc.key);
      upNodes.add(focusNode.key);
      for (const desc of descendantsOf(focusNode)) downNodes.add(desc.key);
    }

    const filterMatched = new Set<string>();
    if (filtering) {
      for (const task of activeTree.allTasks) {
        const mark = task.mark ?? "Open";
        if (activeOnly && !RB_ACTIVE_MARKS.has(mark)) continue;
        if (fStates.size > 0 && !fStates.has(mark)) continue;
        filterMatched.add(task.key);
        filterMatched.add("root");
        for (const anc of ancestorsOf(activeTree, task)) filterMatched.add(anc.key);
      }
    }

    const hasFocus = upNodes.size > 0;

    for (const [key, { g }] of nodeMap.entries()) {
      const isSel = key === selKey;
      const isUp = hasFocus && upNodes.has(key);
      const isDown = hasFocus && downNodes.has(key);
      const isMatch = filtering && filterMatched.has(key);
      const isFilterDim = filtering && !isMatch && !isHovering;
      const isHoverDim = isHovering && !isUp && !isDown;
      const isRestDim = !filtering && !isHovering && hasFocus && !isUp && !isDown;

      g.classList.toggle("is-selected", isSel);
      g.classList.toggle("is-upstream", isUp && (!filtering || isHovering || isMatch));
      g.classList.toggle("is-downstream", isDown && (!filtering || isHovering || isMatch));
      g.classList.toggle("is-filter-match", isMatch && !isHovering);
      g.classList.toggle("is-filter-dim", isFilterDim);
      g.classList.toggle("is-dimmed", isHoverDim);
      g.classList.toggle("is-rest-dim", isRestDim);
    }

    for (const rec of edgeRecordsRef.current) {
      const bothMatched =
        filtering && filterMatched.has(rec.fromKey) && filterMatched.has(rec.toKey);
      const isUp =
        hasFocus &&
        upNodes.has(rec.fromKey) &&
        upNodes.has(rec.toKey) &&
        (!filtering || isHovering || bothMatched);
      const isDown =
        hasFocus &&
        (rec.fromKey === focusKey || downNodes.has(rec.fromKey)) &&
        downNodes.has(rec.toKey) &&
        (!filtering || isHovering || bothMatched);
      const isDim = (isHovering && !isUp && !isDown) || (filtering && !isHovering && !bothMatched);
      const isRestDim = !filtering && !isHovering && hasFocus && !isUp && !isDown;

      rec.el.classList.toggle("is-upstream", isUp);
      rec.el.classList.toggle("is-downstream", isDown);
      rec.el.classList.toggle("is-dimmed", isDim);
      rec.el.classList.toggle("is-rest-dim", isRestDim);
    }
  }, []);

  const toggleFold = useCallback((key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const renderMinimap = useCallback(() => {
    const mmSvg = minimapRef.current;
    if (!mmSvg) return;
    while (mmSvg.firstChild) mmSvg.removeChild(mmSvg.firstChild);
    const lNodes = layoutNodesRef.current;
    if (lNodes.length === 0) return;

    const W = 184;
    const H = 118;
    const pad = 6;
    const gb = graphBoundsRef.current;
    const bw = Math.max(1, gb.maxX - gb.minX);
    const bh = Math.max(1, gb.maxY - gb.minY);
    const k = Math.min((W - pad * 2) / bw, (H - pad * 2) / bh);
    const ox = (W - bw * k) / 2 - gb.minX * k;
    const oy = (H - bh * k) / 2 - gb.minY * k;
    mmTransformRef.current = { k, ox, oy };

    const g = createSvgElement("g", { transform: `translate(${ox}, ${oy}) scale(${k})` });
    for (const edge of layoutEdgesRef.current) {
      g.appendChild(
        createSvgElement("line", {
          x1: edge.from.absX + edge.from.w,
          y1: edge.from.absY,
          x2: edge.to.absX,
          y2: edge.to.absY,
          stroke: "var(--rb-mm-edge)",
          "stroke-width": Math.max(1.5, 1 / k),
        }),
      );
    }

    for (const box of lNodes) {
      const fill =
        box.node.kind === "Task"
          ? RB_STATE_BY_KEY[box.node.mark ?? "Open"].color
          : "var(--border-strong)";
      g.appendChild(
        createSvgElement("rect", {
          x: box.absX,
          y: box.absY - box.h / 2,
          width: box.w,
          height: box.h,
          rx: 4,
          fill,
          opacity: box.node.kind === "Task" ? 0.9 : 0.6,
        }),
      );
    }

    g.appendChild(
      createSvgElement("rect", {
        "data-mm-vp": "true",
        fill: "var(--accent-tint)",
        stroke: "var(--accent)",
        "stroke-width": Math.max(1.5, 1.4 / k),
        rx: Math.max(2, 3 / k),
      }),
    );

    mmSvg.appendChild(g);
    updateMinimapViewport();
  }, [updateMinimapViewport]);

  // Structural render (runs only when tree or collapsed set changes, NOT on hover/selection)
  useEffect(() => {
    const edgesG = edgesRef.current;
    const nodesG = nodesRef.current;
    if (!edgesG || !nodesG) return;

    const { measureTextPx, truncatePx } = measurerRef.current!;
    const colMaxRight: number[] = [];

    const computeBox = (node: RbIndexedNode, depth: number): LayoutBox => {
      const h = NODE_H[node.kind];
      const baseMaxW = MAX_W[node.kind];
      const hasKids = node.kind !== "Root" && node.children.length > 0;
      const isCollapsed = hasKids && collapsed.has(node.key);
      const pillLabel = isCollapsed ? `+${node.children.length}` : "−";
      const pillW = hasKids
        ? Math.max(isCollapsed ? 28 : 20, measureTextPx(pillLabel, 500, 12, true) + 12)
        : 0;

      if (node.kind === "Root") {
        const tw = measureTextPx(node.text, 600, 13);
        const w = Math.min(baseMaxW, Math.max(96, tw + 28));
        const label = truncatePx(node.text, w - 24, 600, 13);
        return {
          node,
          depth,
          w,
          h,
          label,
          countText: "",
          tagText: "",
          tagIsRun: false,
          tagW: 0,
          countW: 0,
          idW: 0,
          textStartX: 14,
          maxTextPx: w - 24,
          hasKids,
          isCollapsed,
          pillLabel,
          pillW,
          children: [],
          subH: h,
          absX: 0,
          absY: 0,
        };
      }

      if (node.kind === "Chain") {
        const rollup = rollupNode(node);
        const countText = `${rollup.done}/${rollup.nonCancelled}`;
        const countW = measureTextPx(countText, 400, 12);
        const textStartX = 14;
        const rightReserved = countW + 20;
        const desiredW = textStartX + measureTextPx(node.text, 600, 13) + rightReserved;
        const w = Math.min(baseMaxW, Math.max(126, desiredW));
        const maxTextPx = Math.max(40, w - textStartX - rightReserved);
        const label = truncatePx(node.text, maxTextPx, 600, 13);
        return {
          node,
          depth,
          w,
          h,
          label,
          countText,
          tagText: "",
          tagIsRun: false,
          tagW: 0,
          countW,
          idW: 0,
          textStartX,
          maxTextPx,
          hasKids,
          isCollapsed,
          pillLabel,
          pillW,
          children: [],
          subH: h,
          absX: 0,
          absY: 0,
        };
      }

      if (node.kind === "Group") {
        const rollup = rollupNode(node);
        const countText = `${rollup.done}/${rollup.nonCancelled}`;
        const countW = measureTextPx(countText, 400, 12);
        const textStartX = 11;
        const rightReserved = countW + 18;
        const desiredW = textStartX + measureTextPx(node.text, 500, 12.5) + rightReserved;
        const w = Math.min(baseMaxW, Math.max(104, desiredW));
        const maxTextPx = Math.max(40, w - textStartX - rightReserved);
        const label = truncatePx(node.text, maxTextPx, 500, 12.5);
        return {
          node,
          depth,
          w,
          h,
          label,
          countText,
          tagText: "",
          tagIsRun: false,
          tagW: 0,
          countW,
          idW: 0,
          textStartX,
          maxTextPx,
          hasKids,
          isCollapsed,
          pillLabel,
          pillW,
          children: [],
          subH: h,
          absX: 0,
          absY: 0,
        };
      }

      // Task
      let tagText = "";
      let tagIsRun = false;
      if (node.ownProject) {
        tagText = truncatePx(node.ownProject, MAX_TAG_W - 12, 400, 12, true);
      } else if (node.latestRunId !== null) {
        tagText = `run #${node.latestRunId}`;
        tagIsRun = true;
      } else if (node.runCount > 0) {
        tagText = `${node.runCount} run${node.runCount > 1 ? "s" : ""}`;
        tagIsRun = true;
      }

      const maxW = tagText ? MAX_W_TAGGED_TASK : baseMaxW;
      const tagW = tagText ? Math.min(MAX_TAG_W, measureTextPx(tagText, 400, 12, true) + 12) : 0;
      const rightReserved = tagText ? tagW + 14 : 12;
      const idStr = node.id ?? "";
      const idW = idStr ? measureTextPx(idStr, 400, 12, true) : 0;
      const textStartX = 10 + 16 + 7 + (idW > 0 ? idW + 7 : 0);
      const desiredW = textStartX + measureTextPx(node.text, 400, 12.5) + rightReserved;
      const w = Math.min(maxW, Math.max(150, desiredW));
      const maxTextPx = Math.max(44, w - textStartX - rightReserved);
      const label = truncatePx(node.text, maxTextPx, 400, 12.5);

      return {
        node,
        depth,
        w,
        h,
        label,
        countText: "",
        tagText,
        tagIsRun,
        tagW,
        countW: 0,
        idW,
        textStartX,
        maxTextPx,
        hasKids,
        isCollapsed,
        pillLabel,
        pillW,
        children: [],
        subH: h,
        absX: 0,
        absY: 0,
      };
    };

    const createBoxTree = (node: RbIndexedNode, depth: number): LayoutBox => {
      const box = computeBox(node, depth);
      const overhang = box.hasKids ? PILL_OFFSET + box.pillW : 0;
      colMaxRight[depth] = Math.max(colMaxRight[depth] ?? 0, box.w + overhang);
      const kids = collapsed.has(node.key) ? [] : node.children;
      box.children = kids.map((child) => createBoxTree(child, depth + 1));
      return box;
    };

    const rootBox = createBoxTree(tree.root, 0);

    const colX: number[] = [0];
    for (let d = 1; d < colMaxRight.length; d += 1) {
      colX[d] = (colX[d - 1] ?? 0) + (colMaxRight[d - 1] ?? 0) + COL_GAP;
    }

    const gapForParent = (box: LayoutBox): number => {
      if (box.node.kind === "Root") return 20;
      if (box.node.kind === "Chain") return 10;
      return 8;
    };

    const measureHeight = (box: LayoutBox): void => {
      if (box.children.length === 0) {
        box.subH = box.h;
        return;
      }
      const gap = gapForParent(box);
      for (const child of box.children) measureHeight(child);
      const total =
        box.children.reduce((sum, child) => sum + child.subH, 0) +
        gap * (box.children.length - 1);
      box.subH = Math.max(box.h, total);
    };

    const nextLayoutNodes: LayoutBox[] = [];
    const nextLayoutEdges: Array<{ from: LayoutBox; to: LayoutBox }> = [];

    const assignCoords = (box: LayoutBox, centerY: number, parentBox: LayoutBox | null): void => {
      box.absX = colX[box.depth] ?? 0;
      box.absY = centerY;
      nextLayoutNodes.push(box);
      if (parentBox) {
        nextLayoutEdges.push({ from: parentBox, to: box });
      }
      if (box.children.length === 0) return;
      const gap = gapForParent(box);
      const total =
        box.children.reduce((sum, child) => sum + child.subH, 0) +
        gap * (box.children.length - 1);
      let cursor = centerY - total / 2;
      for (const child of box.children) {
        const cy = cursor + child.subH / 2;
        assignCoords(child, cy, box);
        cursor += child.subH + gap;
      }
    };

    measureHeight(rootBox);
    assignCoords(rootBox, 0, null);

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const box of nextLayoutNodes) {
      const rightEdge = box.absX + box.w + (box.hasKids ? PILL_OFFSET + box.pillW : 0);
      minX = Math.min(minX, box.absX);
      minY = Math.min(minY, box.absY - box.h / 2);
      maxX = Math.max(maxX, rightEdge);
      maxY = Math.max(maxY, box.absY + box.h / 2);
    }

    layoutNodesRef.current = nextLayoutNodes;
    layoutEdgesRef.current = nextLayoutEdges;
    graphBoundsRef.current =
      minX === Infinity ? { minX: 0, minY: 0, maxX: 100, maxY: 100 } : { minX, minY, maxX, maxY };

    // Rebuild SVG DOM
    while (edgesG.firstChild) edgesG.removeChild(edgesG.firstChild);
    while (nodesG.firstChild) nodesG.removeChild(nodesG.firstChild);
    const nextNodeMap = new Map<string, { g: SVGGElement; box: LayoutBox }>();
    const nextEdgeRecords: Array<{ el: SVGPathElement; fromKey: string; toKey: string }> = [];

    for (const edge of nextLayoutEdges) {
      const from = edge.from;
      const to = edge.to;
      const x1 = from.absX + from.w + (from.hasKids ? PILL_OFFSET + from.pillW + 2 : 0);
      const y1 = from.absY;
      const x2 = to.absX;
      const y2 = to.absY;
      const dx = Math.max(18, (x2 - x1) * 0.48);
      const path = createSvgElement("path", {
        d: `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`,
        class: "rb-mm-edge",
        "data-from": from.node.key,
        "data-to": to.node.key,
      }) as SVGPathElement;
      edgesG.appendChild(path);
      nextEdgeRecords.push({ el: path, fromKey: from.node.key, toKey: to.node.key });
    }

    for (const box of nextLayoutNodes) {
      const node = box.node;
      const tierCls = `rb-mm-node-${node.kind.toLowerCase()}`;
      const stateCls =
        node.kind === "Task"
          ? node.mark === "Done"
            ? " is-done"
            : node.mark === "Cancelled"
              ? " is-cancelled"
              : ""
          : "";

      const g = createSvgElement("g", {
        class: `rb-mm-node ${tierCls}${stateCls}`,
        transform: `translate(${box.absX}, ${box.absY - box.h / 2})`,
        "data-node-key": node.key,
        "data-node-kind": node.kind,
      }) as SVGGElement;

      const rx = node.kind === "Root" ? 10 : node.kind === "Chain" ? 8 : node.kind === "Group" ? 6 : 7;
      const titleEl = createSvgElement("title");
      titleEl.textContent = node.id ? `${node.id} · ${node.text}` : node.text;
      g.appendChild(titleEl);
      g.appendChild(createSvgElement("rect", { class: "rb-mm-card", width: box.w, height: box.h, rx }));

      if (node.kind === "Chain") {
        g.appendChild(
          createSvgElement("rect", {
            x: 0.5,
            y: 5,
            width: 3,
            height: box.h - 10,
            rx: 1.5,
            fill: chainStripeColor(node),
          }),
        );
      }

      if (node.kind === "Task") {
        const mark = node.mark ?? "Open";
        const markG = createSvgElement("g", {
          transform: `translate(10, ${box.h / 2 - 8})`,
          class: "rb-mm-mark-hit",
        }) as SVGGElement;
        markG.appendChild(
          createSvgElement("rect", { x: -2, y: -2, width: 20, height: 20, fill: "transparent" }),
        );
        appendSvgMarkChildren(markG, mark);
        markG.addEventListener("click", (ev) => {
          ev.stopPropagation();
          if (!node.id) return;
          if (ev.shiftKey) {
            const nextMark: RbKnownMark = mark === "Done" ? "Open" : "Done";
            void onSetMarkRef.current(node.id, nextMark, mark);
            return;
          }
          const rect = markG.getBoundingClientRect();
          setMarkMenu({ taskId: node.id, currentMark: mark, rect });
        });
        g.appendChild(markG);

        if (node.id) {
          const idT = createSvgElement("text", {
            x: 33,
            y: box.h / 2,
            "dominant-baseline": "central",
            class: "rb-mm-id",
          });
          idT.textContent = node.id;
          g.appendChild(idT);
        }
      }

      const labelT = createSvgElement("text", {
        x: box.textStartX,
        y: box.h / 2,
        "dominant-baseline": "central",
        class: "rb-mm-label",
      }) as SVGTextElement;
      labelT.textContent = box.label;
      g.appendChild(labelT);

      if (box.countText) {
        const ct = createSvgElement("text", {
          x: box.w - 10,
          y: box.h / 2,
          "dominant-baseline": "central",
          "text-anchor": "end",
          class: "rb-mm-count",
        });
        ct.textContent = box.countText;
        g.appendChild(ct);
      }

      if (box.tagText) {
        const tx = box.w - box.tagW - 6;
        const ty = (box.h - 20) / 2;
        g.appendChild(
          createSvgElement("rect", {
            x: tx,
            y: ty,
            width: box.tagW,
            height: 20,
            rx: 4,
            class: `rb-mm-tag-bg${box.tagIsRun ? " is-run" : ""}`,
          }),
        );
        const tagEl = createSvgElement("text", {
          x: tx + box.tagW / 2,
          y: box.h / 2,
          "dominant-baseline": "central",
          "text-anchor": "middle",
          class: `rb-mm-tag-text${box.tagIsRun ? " is-run" : ""}`,
        });
        tagEl.textContent = box.tagText;
        g.appendChild(tagEl);
      }

      if (box.hasKids) {
        const fg = createSvgElement("g", {
          class: "rb-mm-fold",
          transform: `translate(${box.w + PILL_OFFSET}, ${(box.h - PILL_H) / 2})`,
          "data-fold-key": node.key,
        });
        fg.appendChild(createSvgElement("rect", { width: box.pillW, height: PILL_H, rx: PILL_H / 2 }));
        const ft = createSvgElement("text", {
          x: box.pillW / 2,
          y: PILL_H / 2,
          "dominant-baseline": "central",
          "text-anchor": "middle",
        });
        ft.textContent = box.pillLabel;
        fg.appendChild(ft);
        fg.addEventListener("click", (ev) => {
          ev.stopPropagation();
          toggleFold(node.key);
        });
        g.appendChild(fg);
      }

      g.addEventListener("mouseenter", () => {
        if (hoverKeyRef.current !== node.key) {
          hoverKeyRef.current = node.key;
          syncVisualClasses();
        }
      });
      g.addEventListener("mouseleave", () => {
        if (hoverKeyRef.current === node.key) {
          hoverKeyRef.current = null;
          syncVisualClasses();
        }
      });
      g.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (dragMovedRef.current) return;
        if (node.kind === "Root") return;
        onSelectRef.current(node.key);
      });
      g.addEventListener("dblclick", (ev) => {
        ev.stopPropagation();
        if (box.hasKids) toggleFold(node.key);
      });

      nodesG.appendChild(g);
      clampSvgText(labelT, node.text, box.maxTextPx);
      nextNodeMap.set(node.key, { g, box });
    }

    nodeElByKeyRef.current = nextNodeMap;
    edgeRecordsRef.current = nextEdgeRecords;

    if (hoverKeyRef.current && !nextNodeMap.has(hoverKeyRef.current)) {
      hoverKeyRef.current = null;
    }

    syncVisualClasses();
    renderMinimap();

    if (!hasInitializedFitRef.current && nextLayoutNodes.length > 0) {
      requestAnimationFrame(() => fitToBounds());
    } else {
      applyView();
    }
  }, [applyView, collapsed, fitToBounds, renderMinimap, syncVisualClasses, toggleFold, tree]);

  // Fit on first non-zero layout size & keep minimap viewport synced on resize
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const rect = stage.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0)) return;
      if (!hasInitializedFitRef.current && layoutNodesRef.current.length > 0) {
        fitToBounds();
      } else {
        updateMinimapViewport();
      }
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, [fitToBounds, updateMinimapViewport]);

  // Zero-teardown sync when selection or filter changes
  useEffect(() => {
    syncVisualClasses();
  }, [selectedKey, filterActiveOnly, filterStates, syncVisualClasses]);

  // External focus request (e.g., from Command Palette or Inspector ref jump)
  useEffect(() => {
    if (!focusRequest) return;
    if (lastFocusSerialRef.current === focusRequest.serial) return;
    lastFocusSerialRef.current = focusRequest.serial;
    const node = tree.byKey.get(focusRequest.key);
    if (!node) return;
    const ancs = ancestorsOf(tree, node);
    if (ancs.length > 0) {
      setCollapsed((prev) => {
        if (!ancs.some((anc) => prev.has(anc.key))) return prev;
        const next = new Set(prev);
        for (const anc of ancs) next.delete(anc.key);
        return next;
      });
    }
    requestAnimationFrame(() => panToNode(focusRequest.key));
  }, [focusRequest, panToNode, tree]);

  // Pan & wheel zoom listeners on the SVG canvas
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    let panStart: { cx: number; cy: number; vx: number; vy: number } | null = null;

    const onMouseDown = (event: MouseEvent): void => {
      if (event.button !== 0) return;
      const target = event.target as Element | null;
      if (target?.closest(".rb-mm-fold") || target?.closest(".rb-mm-mark-hit")) return;
      panStart = {
        cx: event.clientX,
        cy: event.clientY,
        vx: viewRef.current.x,
        vy: viewRef.current.y,
      };
      dragMovedRef.current = false;
      svg.classList.add("is-panning");
    };

    const onMouseMove = (event: MouseEvent): void => {
      if (!panStart) return;
      const dx = event.clientX - panStart.cx;
      const dy = event.clientY - panStart.cy;
      if (Math.hypot(dx, dy) > 4) dragMovedRef.current = true;
      viewRef.current.x = panStart.vx + dx;
      viewRef.current.y = panStart.vy + dy;
      applyView();
    };

    const onMouseUp = (): void => {
      if (!panStart) return;
      panStart = null;
      svg.classList.remove("is-panning");
      setTimeout(() => {
        dragMovedRef.current = false;
      }, 0);
    };

    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const rect = svg.getBoundingClientRect();
      const mx = event.clientX - rect.left;
      const my = event.clientY - rect.top;
      const delta = Math.max(-80, Math.min(80, event.deltaY));
      const factor = Math.exp(-delta * 0.0022);
      zoomAroundPoint(factor, mx, my);
    };

    const onCanvasClick = (event: MouseEvent): void => {
      if (dragMovedRef.current) return;
      const target = event.target as Element | null;
      if (target?.closest(".rb-mm-node")) return;
      setOpenMenu(null);
      setHelpOpen(false);
      if (selectedKeyRef.current) onSelectRef.current(null);
    };

    svg.addEventListener("mousedown", onMouseDown);
    svg.addEventListener("click", onCanvasClick);
    svg.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);

    return () => {
      svg.removeEventListener("mousedown", onMouseDown);
      svg.removeEventListener("click", onCanvasClick);
      svg.removeEventListener("wheel", onWheel);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [applyView, zoomAroundPoint]);

  // Interactive minimap drag
  useEffect(() => {
    const mmSvg = minimapRef.current;
    if (!mmSvg) return;
    let dragging = false;

    const panFromEvent = (event: MouseEvent): void => {
      const mr = mmSvg.getBoundingClientRect();
      const stage = stageRef.current;
      if (!stage || !mr.width || !mr.height) return;
      const sx = Math.max(0, Math.min(mr.width, event.clientX - mr.left));
      const sy = Math.max(0, Math.min(mr.height, event.clientY - mr.top));
      const { k, ox, oy } = mmTransformRef.current;
      const gb = graphBoundsRef.current;
      const wx = Math.max(gb.minX, Math.min(gb.maxX, (sx - ox) / k));
      const wy = Math.max(gb.minY, Math.min(gb.maxY, (sy - oy) / k));
      const rect = stage.getBoundingClientRect();
      viewRef.current.x = rect.width / 2 - wx * viewRef.current.k;
      viewRef.current.y = rect.height / 2 - wy * viewRef.current.k;
      applyView();
    };

    const onDown = (event: MouseEvent): void => {
      event.stopPropagation();
      dragging = true;
      panFromEvent(event);
    };
    const onMove = (event: MouseEvent): void => {
      if (dragging) panFromEvent(event);
    };
    const onUp = (): void => {
      dragging = false;
    };

    mmSvg.addEventListener("mousedown", onDown);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      mmSvg.removeEventListener("mousedown", onDown);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [applyView]);

  // Close top-left capsule menus on outside click
  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (capsuleRef.current && !capsuleRef.current.contains(event.target as Node)) {
        setOpenMenu(null);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [openMenu]);

  // Update minimap viewport when minimap opens or window resizes
  useEffect(() => {
    if (minimapOpen) {
      renderMinimap();
    }
  }, [minimapOpen, renderMinimap]);

  // Close map popovers / help on Escape
  useEffect(() => {
    if (!openMenu && !helpOpen) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (openMenu) setOpenMenu(null);
      if (helpOpen) setHelpOpen(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [helpOpen, openMenu]);

  // Keyboard navigation
  useEffect(() => {
    if (!keyboardEnabled) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (modalOpenBesides(null)) return;
      if (isEditableTarget(event.target)) return;
      if (markMenu) return;

      if (event.key === "f") {
        event.preventDefault();
        fitToBounds();
        return;
      }
      if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        zoomCenter(1.18);
        return;
      }
      if (event.key === "-") {
        event.preventDefault();
        zoomCenter(1 / 1.18);
        return;
      }
      if (event.key === "m") {
        event.preventDefault();
        setMinimapOpen((prev) => !prev);
        return;
      }
      if (event.key === "?") {
        event.preventDefault();
        setHelpOpen((prev) => !prev);
        return;
      }

      const sel = selectedKey ? tree.byKey.get(selectedKey) ?? null : null;

      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const visible = layoutNodesRef.current
          .map((box) => box.node)
          .filter((node) => node.kind !== "Root");
        if (visible.length === 0) return;

        if (sel && sel.parentKey) {
          const parent = tree.byKey.get(sel.parentKey);
          const siblings = parent?.children ?? [];
          const sibIdx = siblings.findIndex((item) => item.key === sel.key);
          if (sibIdx >= 0) {
            const nextSib =
              event.key === "ArrowDown" ? siblings[sibIdx + 1] : siblings[sibIdx - 1];
            if (nextSib) {
              onSelect(nextSib.key);
              panToNode(nextSib.key);
              return;
            }
          }
        }

        const idx = sel ? visible.findIndex((item) => item.key === sel.key) : -1;
        const nextIdx =
          event.key === "ArrowDown"
            ? idx < 0
              ? 0
              : Math.min(visible.length - 1, idx + 1)
            : Math.max(0, idx - 1);
        const target = visible[nextIdx];
        if (target) {
          onSelect(target.key);
          panToNode(target.key);
        }
        return;
      }

      if (!sel) return;

      if (event.key === "ArrowLeft") {
        if (sel.parentKey && sel.parentKey !== "root") {
          event.preventDefault();
          onSelect(sel.parentKey);
          panToNode(sel.parentKey);
        }
        return;
      }

      if (event.key === "ArrowRight") {
        if (sel.children.length > 0) {
          event.preventDefault();
          if (collapsed.has(sel.key)) {
            toggleFold(sel.key);
          } else {
            const first = sel.children[0];
            if (first) {
              onSelect(first.key);
              panToNode(first.key);
            }
          }
        }
        return;
      }

      if (event.key === " ") {
        if (
          event.target instanceof Element &&
          event.target.closest('button, a, [role="button"], [role="menuitem"]') !== null
        ) {
          return;
        }
        if (sel.kind !== "Root" && sel.children.length > 0) {
          event.preventDefault();
          toggleFold(sel.key);
        }
        return;
      }

      if (sel.kind === "Task" && sel.id && sel.mark) {
        if (event.key === "x") {
          event.preventDefault();
          const nextMark: RbKnownMark = sel.mark === "Done" ? "Open" : "Done";
          void onSetMark(sel.id, nextMark, sel.mark);
          return;
        }
        const byHotkey = hotkeyToMark(event.key);
        if (byHotkey) {
          event.preventDefault();
          void onSetMark(sel.id, byHotkey, sel.mark);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [collapsed, fitToBounds, keyboardEnabled, markMenu, onSelect, onSetMark, panToNode, selectedKey, toggleFold, tree, zoomCenter]);

  const handleSmartFold = () => {
    setFoldMode("smart");
    setCollapsed(computeSmartCollapsed(tree, selectedKey));
    requestAnimationFrame(() => fitToBounds());
  };

  const handleExpandAll = () => {
    setFoldMode("all");
    setCollapsed(new Set());
    requestAnimationFrame(() => fitToBounds());
  };

  const handleJumpChain = (chainKey: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      next.delete(chainKey);
      return next;
    });
    onSelect(chainKey);
    requestAnimationFrame(() => panToNode(chainKey));
  };

  const hasFilter = filterActiveOnly || filterStates.size > 0;

  return (
    <div ref={stageRef} className="rb-mm-stage">
      <svg ref={svgRef} className="rb-mm-svg" aria-label="Roadboard dependency map">
        <g ref={vpRef}>
          <g ref={edgesRef} />
          <g ref={nodesRef} />
        </g>
      </svg>

      {/* Floating Top-Left Capsule */}
      <div ref={capsuleRef} className="rb-mm-capsule">
        <div className="rb-mm-cap-wrap">
          <button
            type="button"
            className={`rb-mm-cap-btn${openMenu === "chains" ? " is-active" : ""}`}
            aria-haspopup="menu"
            aria-expanded={openMenu === "chains"}
            onClick={() => setOpenMenu((prev) => (prev === "chains" ? null : "chains"))}
          >
            <span>Chains</span>
            <ChevronDown size={13} aria-hidden="true" />
          </button>
          <MapChainsMenu
            open={openMenu === "chains"}
            tree={tree}
            onPickChain={handleJumpChain}
            onClose={() => setOpenMenu(null)}
          />
        </div>

        <div className="rb-mm-cap-wrap">
          <button
            type="button"
            className={`rb-mm-cap-btn${openMenu === "filter" ? " is-active" : ""}`}
            aria-haspopup="menu"
            aria-expanded={openMenu === "filter"}
            onClick={() => setOpenMenu((prev) => (prev === "filter" ? null : "filter"))}
          >
            {hasFilter && <span className="rb-mm-cap-dot" aria-hidden="true" />}
            <span>Filter</span>
            <ChevronDown size={13} aria-hidden="true" />
          </button>
          <MapFilterMenu
            open={openMenu === "filter"}
            activeOnly={filterActiveOnly}
            filterStates={filterStates}
            onToggleActiveOnly={() => setFilterActiveOnly((prev) => !prev)}
            onToggleState={(mark) =>
              setFilterStates((prev) => {
                const next = new Set(prev);
                if (next.has(mark)) next.delete(mark);
                else next.add(mark);
                return next;
              })
            }
            onClear={() => {
              setFilterActiveOnly(false);
              setFilterStates(new Set());
            }}
            onClose={() => setOpenMenu(null)}
          />
        </div>

        <div className="rb-mm-cap-div" />

        <div className="rb-mm-fold-seg" role="group" aria-label="Fold preset">
          <button
            type="button"
            className={`rb-mm-fold-opt${foldMode === "smart" ? " is-active" : ""}`}
            aria-pressed={foldMode === "smart"}
            onClick={handleSmartFold}
          >
            Smart
          </button>
          <button
            type="button"
            className={`rb-mm-fold-opt${foldMode === "all" ? " is-active" : ""}`}
            aria-pressed={foldMode === "all"}
            onClick={handleExpandAll}
          >
            All
          </button>
        </div>
      </div>

      {/* Floating Bottom-Left HUD */}
      <div className="rb-mm-hud">
        <button
          type="button"
          className="rb-mm-hud-btn"
          title="Zoom out (-)"
          aria-label="Zoom out"
          onClick={() => zoomCenter(1 / 1.18)}
        >
          <Minus size={13} aria-hidden="true" />
        </button>
        <span className="rb-mm-hud-zoom rb-mono">{zoomPct}%</span>
        <button
          type="button"
          className="rb-mm-hud-btn"
          title="Zoom in (+)"
          aria-label="Zoom in"
          onClick={() => zoomCenter(1.18)}
        >
          <Plus size={13} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="rb-mm-hud-btn"
          title="Fit graph (f)"
          aria-label="Fit graph"
          onClick={() => fitToBounds()}
        >
          <Maximize2 size={13} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`rb-mm-hud-btn${minimapOpen ? " is-active" : ""}`}
          title="Toggle minimap (m)"
          aria-label="Toggle minimap"
          aria-pressed={minimapOpen}
          onClick={() => setMinimapOpen((prev) => !prev)}
        >
          <MapIcon size={13} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`rb-mm-hud-btn${helpOpen ? " is-active" : ""}`}
          title="Keyboard shortcuts (?)"
          aria-label="Keyboard shortcuts"
          aria-pressed={helpOpen}
          onClick={() => setHelpOpen((prev) => !prev)}
        >
          <HelpCircle size={13} aria-hidden="true" />
        </button>
      </div>

      {/* Shortcut Help Popover */}
      {helpOpen && (
        <div className="rb-mm-help-pop" aria-label="Map keyboard shortcuts">
          <div className="rb-mm-help-row">
            <span>Navigate tree</span>
            <span className="rb-kbd">↑ ↓ ← →</span>
          </div>
          <div className="rb-mm-help-row">
            <span>Fold / unfold node</span>
            <span className="rb-kbd">Space</span>
          </div>
          <div className="rb-mm-help-row">
            <span>Set status</span>
            <span className="rb-kbd">0 – 6</span>
          </div>
          <div className="rb-mm-help-row">
            <span>Toggle Done</span>
            <span className="rb-kbd">x</span>
          </div>
          <div className="rb-mm-help-row">
            <span>Fit / Zoom</span>
            <span className="rb-kbd">f  +  -</span>
          </div>
          <div className="rb-mm-help-row">
            <span>Minimap</span>
            <span className="rb-kbd">m</span>
          </div>
        </div>
      )}

      {/* Toggleable Interactive Minimap */}
      <div className={`rb-mm-minimap-wrap${minimapOpen ? " is-open" : ""}`}>
        <svg ref={minimapRef} className="rb-mm-minimap" viewBox="0 0 184 118" aria-label="Graph minimap" />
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
