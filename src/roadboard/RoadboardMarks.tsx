import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { RB_STATES, RB_STATE_BY_KEY, type RbKnownMark } from "./types.ts";

const SVG_NS = "http://www.w3.org/2000/svg";

export function StatusMark({
  mark,
  size = 16,
}: {
  mark: RbKnownMark;
  size?: number;
}) {
  const color = RB_STATE_BY_KEY[mark]?.color ?? RB_STATE_BY_KEY.Open.color;

  switch (mark) {
    case "Ready":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="5.75" stroke={color} strokeWidth="1.4" />
          <path d="M6.8 5.4L10.8 8L6.8 10.6V5.4Z" fill={color} />
        </svg>
      );
    case "Started":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="5.75" stroke={color} strokeWidth="1.4" />
          <path d="M8 3.6A4.4 4.4 0 0 1 8 12.4Z" fill={color} />
        </svg>
      );
    case "Review":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="5.75" stroke={color} strokeWidth="1.4" />
          <path
            d="M6.4 6.5a1.65 1.65 0 1 1 2.4 1.48c-.52.27-.8.58-.8 1.17v.2"
            stroke={color}
            strokeWidth="1.35"
            strokeLinecap="round"
          />
          <circle cx="8" cy="11.35" r="0.85" fill={color} />
        </svg>
      );
    case "Blocked":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="5.75" stroke={color} strokeWidth="1.4" />
          <path d="M8 4.8v3.7" stroke={color} strokeWidth="1.5" strokeLinecap="round" />
          <circle cx="8" cy="11.2" r="0.9" fill={color} />
        </svg>
      );
    case "Done":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="6.25" fill={color} />
          <path
            d="M5.2 8.15L7.1 10.05L11.0 6.1"
            stroke="var(--bg-panel)"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "Cancelled":
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="5.75" stroke={color} strokeWidth="1.35" strokeDasharray="2.4 1.8" />
          <path d="M5.5 8h5" stroke={color} strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      );
    case "Open":
    default:
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="5.75" stroke={color} strokeWidth="1.4" />
        </svg>
      );
  }
}

function createSvgNode(tag: string, attrs: Record<string, string | number>): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    el.setAttribute(key, String(value));
  }
  return el;
}

/** Imperative SVG mark builder for the Mindmap canvas (zero innerHTML). */
export function appendSvgMarkChildren(parent: SVGGElement, mark: RbKnownMark): void {
  const color = RB_STATE_BY_KEY[mark]?.color ?? RB_STATE_BY_KEY.Open.color;

  switch (mark) {
    case "Ready":
      parent.appendChild(createSvgNode("circle", { cx: 8, cy: 8, r: 5.75, fill: "none", stroke: color, "stroke-width": 1.4 }));
      parent.appendChild(createSvgNode("path", { d: "M6.8 5.4L10.8 8L6.8 10.6V5.4Z", fill: color }));
      break;
    case "Started":
      parent.appendChild(createSvgNode("circle", { cx: 8, cy: 8, r: 5.75, fill: "none", stroke: color, "stroke-width": 1.4 }));
      parent.appendChild(createSvgNode("path", { d: "M8 3.6A4.4 4.4 0 0 1 8 12.4Z", fill: color }));
      break;
    case "Review":
      parent.appendChild(createSvgNode("circle", { cx: 8, cy: 8, r: 5.75, fill: "none", stroke: color, "stroke-width": 1.4 }));
      parent.appendChild(createSvgNode("path", {
        d: "M6.4 6.5a1.65 1.65 0 1 1 2.4 1.48c-.52.27-.8.58-.8 1.17v.2",
        fill: "none",
        stroke: color,
        "stroke-width": 1.35,
        "stroke-linecap": "round",
      }));
      parent.appendChild(createSvgNode("circle", { cx: 8, cy: 11.35, r: 0.85, fill: color }));
      break;
    case "Blocked":
      parent.appendChild(createSvgNode("circle", { cx: 8, cy: 8, r: 5.75, fill: "none", stroke: color, "stroke-width": 1.4 }));
      parent.appendChild(createSvgNode("path", {
        d: "M8 4.8v3.7",
        fill: "none",
        stroke: color,
        "stroke-width": 1.5,
        "stroke-linecap": "round",
      }));
      parent.appendChild(createSvgNode("circle", { cx: 8, cy: 11.2, r: 0.9, fill: color }));
      break;
    case "Done":
      parent.appendChild(createSvgNode("circle", { cx: 8, cy: 8, r: 6.25, fill: color }));
      parent.appendChild(createSvgNode("path", {
        d: "M5.2 8.15L7.1 10.05L11.0 6.1",
        fill: "none",
        stroke: "var(--bg-panel)",
        "stroke-width": 1.6,
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      }));
      break;
    case "Cancelled":
      parent.appendChild(createSvgNode("circle", {
        cx: 8,
        cy: 8,
        r: 5.75,
        fill: "none",
        stroke: color,
        "stroke-width": 1.35,
        "stroke-dasharray": "2.4 1.8",
      }));
      parent.appendChild(createSvgNode("path", {
        d: "M5.5 8h5",
        fill: "none",
        stroke: color,
        "stroke-width": 1.4,
        "stroke-linecap": "round",
      }));
      break;
    case "Open":
    default:
      parent.appendChild(createSvgNode("circle", { cx: 8, cy: 8, r: 5.75, fill: "none", stroke: color, "stroke-width": 1.4 }));
      break;
  }
}

export interface StatusPopoverProps {
  open: boolean;
  anchorRect: DOMRect | null;
  currentMark: RbKnownMark;
  onSelect: (mark: RbKnownMark) => void;
  onClose: () => void;
}

export function StatusPopover({
  open,
  anchorRect,
  currentMark,
  onSelect,
  onClose,
}: StatusPopoverProps) {
  usePhoneSheetBack(onClose, open);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });

  useLayoutEffect(() => {
    if (!open || !anchorRect) return;
    const menu = menuRef.current;
    const mw = menu ? menu.offsetWidth || 184 : 184;
    const mh = menu ? menu.offsetHeight || 236 : 236;
    let left = anchorRect.left;
    let top = anchorRect.bottom + 6;
    if (left + mw > window.innerWidth - 10) left = Math.max(10, window.innerWidth - mw - 10);
    if (left < 10) left = 10;
    if (top + mh > window.innerHeight - 10) {
      top = Math.max(10, anchorRect.top - mh - 6);
    }
    setPos({ left, top });
  }, [open, anchorRect]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  if (!open || !anchorRect) return null;

  return createPortal(
    <div
      ref={menuRef}
      className="rb-popover"
      role="menu"
      aria-label="Set task status"
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
    >
      {RB_STATES.map((state) => (
        <button
          key={state.key}
          type="button"
          role="menuitemradio"
          aria-checked={currentMark === state.key}
          className={`rb-pop-item${currentMark === state.key ? " is-active" : ""}`}
          onClick={() => {
            onSelect(state.key);
            onClose();
          }}
        >
          <span className="rb-st-icon">
            <StatusMark mark={state.key} size={15} />
          </span>
          <span className="rb-pop-label">{state.label}</span>
          <span className="rb-pop-right rb-mono">{state.hotkey}</span>
        </button>
      ))}
    </div>,
    document.body,
  );
}
