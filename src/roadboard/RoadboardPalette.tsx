import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Search } from "lucide-react";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { StatusMark } from "./RoadboardMarks.tsx";
import { ancestorsOf, type RbIndexedNode, type RbIndexedTree } from "./types.ts";

export interface RoadboardPaletteProps {
  open: boolean;
  tree: RbIndexedTree | null;
  onPick: (node: RbIndexedNode) => void;
  onClose: () => void;
}

function fuzzyScore(haystack: string, query: string): number {
  const h = haystack.toLowerCase();
  const q = query.toLowerCase().trim();
  if (!q) return 1;
  if (h === q) return 1000;
  const exactIdx = h.indexOf(q);
  if (exactIdx >= 0) return 500 - exactIdx;

  // Subsequence match
  let qi = 0;
  let score = 0;
  let streak = 0;
  for (let hi = 0; hi < h.length && qi < q.length; hi += 1) {
    if (h[hi] === q[qi]) {
      qi += 1;
      streak += 1;
      score += 10 + streak * 4;
    } else {
      streak = 0;
    }
  }
  return qi === q.length ? score : -1;
}

export function RoadboardPalette({
  open,
  tree,
  onPick,
  onClose,
}: RoadboardPaletteProps) {
  usePhoneSheetBack(onClose, open);

  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose, open]);

  const items = useMemo(() => {
    if (!tree) return [];
    const candidates: Array<{ node: RbIndexedNode; crumb: string; score: number }> = [];
    for (const node of tree.byKey.values()) {
      if (node.kind === "Root") continue;
      const crumb = ancestorsOf(tree, node)
        .map((anc) => anc.text)
        .join(" / ");
      const searchText = [
        node.id ?? "",
        node.detailId ?? "",
        node.text,
        node.effectiveProject ?? "",
        crumb,
      ].join(" ");
      const score = fuzzyScore(searchText, query);
      if (score >= 0) {
        candidates.push({ node, crumb, score });
      }
    }
    candidates.sort((a, b) => b.score - a.score || a.node.line - b.node.line);
    return candidates.slice(0, 60);
  }, [query, tree]);

  useEffect(() => {
    if (activeIndex >= items.length) {
      setActiveIndex(Math.max(0, items.length - 1));
    }
  }, [activeIndex, items.length]);

  if (!open) return null;

  return createPortal(
    <div
      className="rb-palette-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Search Roadboard"
      onClick={onClose}
    >
      <div className="rb-palette" onClick={(event) => event.stopPropagation()}>
        <div className="rb-palette-head">
          <Search size={16} aria-hidden="true" className="rb-palette-icon" />
          <input
            ref={inputRef}
            type="text"
            className="rb-palette-input"
            placeholder="Jump to task, group, chain, ID, or project…"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                onClose();
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                setActiveIndex((prev) => Math.min(items.length - 1, prev + 1));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActiveIndex((prev) => Math.max(0, prev - 1));
              } else if (event.key === "Enter") {
                event.preventDefault();
                const hit = items[activeIndex];
                if (hit) {
                  onPick(hit.node);
                  onClose();
                }
              }
            }}
          />
          <span className="rb-kbd">Esc</span>
        </div>

        <div className="rb-palette-list">
          {items.length === 0 ? (
            <div className="rb-palette-empty">No matching nodes.</div>
          ) : (
            items.map(({ node, crumb }, index) => (
              <button
                key={node.key}
                type="button"
                className={`rb-palette-row${index === activeIndex ? " is-active" : ""}`}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => {
                  onPick(node);
                  onClose();
                }}
              >
                <span className="rb-palette-mark">
                  {node.kind === "Task" && node.mark ? (
                    <StatusMark mark={node.mark} size={14} />
                  ) : (
                    <span className="rb-kind-pill">{node.kind}</span>
                  )}
                </span>
                {node.id && <span className="rb-palette-id rb-mono">{node.id}</span>}
                <span className="rb-palette-text">{node.text}</span>
                {crumb && <span className="rb-palette-crumb">{crumb}</span>}
              </button>
            ))
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
