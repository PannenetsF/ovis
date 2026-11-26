import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  Copy,
  GitBranch,
  KeyRound,
  ListTree,
  LogOut,
  MoreHorizontal,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { modalOpenBesides } from "../lib/shortcuts.ts";
import { RoadboardInspector } from "./RoadboardInspector.tsx";
import { RoadboardMap } from "./RoadboardMap.tsx";
import { RoadboardPalette } from "./RoadboardPalette.tsx";
import { RoadboardTree } from "./RoadboardTree.tsx";
import { getIndexedNode, type RbIndexedNode, type RbKnownMark } from "./types.ts";
import type { UseRoadboardResult } from "./useRoadboard.ts";
import "./roadboard.css";

const VIEW_STORAGE_KEY = "ovis.roadboard.view";

type RoadboardSubView = "tree" | "map";

function readSavedView(): RoadboardSubView {
  try {
    const saved = window.localStorage.getItem(VIEW_STORAGE_KEY);
    if (saved === "map" || saved === "tree") return saved;
  } catch {
    // Ignore storage failures
  }
  return "tree";
}

function writeSavedView(view: RoadboardSubView): void {
  try {
    window.localStorage.setItem(VIEW_STORAGE_KEY, view);
  } catch {
    // Ignore storage failures
  }
}

export interface RoadboardViewProps {
  roadboard: UseRoadboardResult;
  onClose: () => void;
  /** Attempts to focus a pane inside Ovis. Returns true if the pane was found and focused. */
  onFocusPane?: (paneId: string) => boolean;
}

function ConnectionActionsMenu({
  open,
  wsUrl,
  serverVersion,
  onDisconnect,
  onClose,
}: {
  open: boolean;
  wsUrl: string;
  serverVersion: string | null;
  onDisconnect: () => void;
  onClose: () => void;
}) {
  usePhoneSheetBack(onClose, open);
  const menuRef = useRef<HTMLDivElement | null>(null);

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

  if (!open) return null;

  return (
    <div ref={menuRef} className="rb-conn-menu" role="menu" aria-label="Roadboard connection">
      <div className="rb-conn-meta">
        <div className="rb-conn-url rb-mono">{wsUrl}</div>
        {serverVersion && <div className="rb-conn-ver rb-mono">roadboard {serverVersion}</div>}
      </div>
      <div className="rb-pop-sep" />
      <button
        type="button"
        role="menuitem"
        className="rb-pop-item rb-pop-item-danger"
        onClick={() => {
          onDisconnect();
          onClose();
        }}
      >
        <LogOut size={14} aria-hidden="true" />
        <span className="rb-pop-label">Disconnect & re-pair</span>
      </button>
    </div>
  );
}

function PairingScreen({
  roadboard,
  onClose,
}: {
  roadboard: UseRoadboardResult;
  onClose: () => void;
}) {
  const [tokenInput, setTokenInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const errorMessage = localError ?? roadboard.connection.authError;

  const handleCopyCommand = async () => {
    try {
      await navigator.clipboard.writeText("roadboard web-token");
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  const handleSubmit = async () => {
    const trimmed = tokenInput.trim();
    if (!trimmed) {
      setLocalError("Paste the token printed by roadboard web-token.");
      return;
    }
    setLocalError(null);
    setSubmitting(true);
    try {
      await roadboard.pairWithToken(trimmed);
      setTokenInput("");
    } catch (error: unknown) {
      setLocalError(error instanceof Error ? error.message : "Failed to connect to Roadboard.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="rb-workspace">
      <header className="rb-topbar">
        <div className="rb-topbar-left">
          <span className="rb-brand">Roadboard</span>
          <span className="rb-conn-pill is-warn">
            <span className="rb-conn-dot" aria-hidden="true" />
            <span>
              {roadboard.connection.status === "connecting" ? "Connecting…" : "Pairing required"}
            </span>
          </span>
        </div>
        <div className="rb-topbar-right">
          <button
            type="button"
            className="rb-btn-icon"
            aria-label="Close Roadboard"
            title="Back to terminal"
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="rb-pair-stage">
        <div className="rb-pair-card">
          <div className="rb-pair-icon" aria-hidden="true">
            <KeyRound size={20} />
          </div>
          <h1 className="rb-pair-title">Connect local Roadboard</h1>
          <p className="rb-pair-desc">
            A local Roadboard daemon is running on this machine. Run the command below in your
            terminal and paste the token to unlock your workspace.
          </p>

          <div className="rb-pair-cmd">
            <code className="rb-mono">roadboard web-token</code>
            <button
              type="button"
              className="rb-btn-subtle"
              aria-label="Copy roadboard web-token command"
              onClick={() => void handleCopyCommand()}
            >
              {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
              <span>{copied ? "Copied" : "Copy"}</span>
            </button>
          </div>

          <form
            className="rb-pair-form"
            onSubmit={(event) => {
              event.preventDefault();
              void handleSubmit();
            }}
          >
            <label className="rb-field">
              <span className="rb-field-label">Access token</span>
              <input
                type="password"
                className="rb-input rb-mono"
                autoComplete="off"
                spellCheck={false}
                placeholder="Paste token from roadboard web-token…"
                value={tokenInput}
                autoFocus
                onChange={(event) => {
                  setTokenInput(event.target.value);
                  if (localError) setLocalError(null);
                }}
              />
            </label>

            {errorMessage && (
              <div className="rb-pair-error" role="alert">
                {errorMessage}
              </div>
            )}

            <button
              type="submit"
              className="rb-btn-primary rb-pair-submit"
              disabled={submitting || !tokenInput.trim()}
            >
              {submitting ? "Connecting…" : "Connect"}
            </button>
          </form>

          <p className="rb-pair-privacy">
            Stored only in this browser&apos;s local storage and sent exclusively to{" "}
            <code className="rb-mono">{roadboard.connection.wsUrl}</code> on loopback.
          </p>
        </div>
      </div>
    </div>
  );
}

export function RoadboardView({ roadboard, onClose, onFocusPane }: RoadboardViewProps) {
  const [subView, setSubView] = useState<RoadboardSubView>(readSavedView);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [connMenuOpen, setConnMenuOpen] = useState(false);
  const [mapFocusRequest, setMapFocusRequest] = useState<{ key: string; serial: number } | null>(
    null,
  );
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, 2400);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const switchSubView = useCallback((next: RoadboardSubView) => {
    setSubView(next);
    writeSavedView(next);
  }, []);

  const tree = roadboard.tree;
  const selectedNode = getIndexedNode(tree, selectedKey);
  const activeBundleId = selectedNode?.id ?? selectedNode?.detailId ?? null;

  // Keep active bundle synced with selection
  useEffect(() => {
    roadboard.setActiveBundleId(activeBundleId);
    if (activeBundleId && roadboard.connected) {
      void roadboard.loadNodeBundle(activeBundleId);
    }
  }, [activeBundleId, roadboard.connected, roadboard.loadNodeBundle, roadboard.setActiveBundleId]);

  // Clear selection cleanly if a selected node was deleted externally
  useEffect(() => {
    if (selectedKey && tree && !tree.byKey.has(selectedKey)) {
      setSelectedKey(null);
    }
  }, [selectedKey, tree]);

  // Capture Cmd/Ctrl+K inside Roadboard workspace for Roadboard's own Command Palette
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "k"
      ) {
        if (!paletteOpen && modalOpenBesides(null)) return;
        event.preventDefault();
        event.stopPropagation();
        if (roadboard.connected && roadboard.tree) {
          setPaletteOpen((prev) => !prev);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [paletteOpen, roadboard.connected, roadboard.tree]);

  const handleSelect = useCallback(
    (key: string | null, options?: { panTo?: boolean }) => {
      setSelectedKey(key);
      if (key && options?.panTo) {
        setMapFocusRequest((prev) => ({ key, serial: (prev?.serial ?? 0) + 1 }));
      }
    },
    [],
  );

  const handlePalettePick = useCallback((node: RbIndexedNode) => {
    setSelectedKey(node.key);
    setMapFocusRequest((prev) => ({ key: node.key, serial: (prev?.serial ?? 0) + 1 }));
  }, []);

  const handleSetMark = useCallback(
    async (taskId: string, mark: RbKnownMark, expected: RbKnownMark | null) => {
      try {
        await roadboard.setMark(taskId, mark, expected);
      } catch (error: unknown) {
        notify(error instanceof Error ? error.message : "Failed to update status");
      }
    },
    [notify, roadboard],
  );

  const handleFocusPane = useCallback(
    async (paneId: string, nodeId: string) => {
      if (onFocusPane && onFocusPane(paneId)) {
        onClose();
        return;
      }
      try {
        await roadboard.focusCoordinator(nodeId);
        notify(`Focused coordinator for ${nodeId}`);
      } catch (error: unknown) {
        notify(error instanceof Error ? error.message : `Pane ${paneId} not found in Ovis`);
      }
    },
    [notify, onClose, onFocusPane, roadboard],
  );

  const needsPairing =
    roadboard.connection.status === "needs_auth" ||
    roadboard.connection.status === "unavailable" ||
    (roadboard.connection.status === "connecting" && !roadboard.snapshot) ||
    (roadboard.connection.status === "probing" && !roadboard.snapshot);

  if (needsPairing) {
    return <PairingScreen roadboard={roadboard} onClose={onClose} />;
  }

  const stats = tree?.stats;
  const connStatus = roadboard.connection.status;
  const connLabel =
    connStatus === "connected"
      ? "Live"
      : connStatus === "reconnecting"
        ? "Reconnecting…"
        : "Connecting…";
  const roadmapTitle =
    roadboard.snapshot?.tree?.title ||
    roadboard.snapshot?.meta?.title ||
    roadboard.snapshot?.meta?.vault_name;
  const roadmapPath = roadboard.snapshot?.meta?.path || roadboard.snapshot?.meta?.file;

  return (
    <div className="rb-workspace">
      <header className="rb-topbar">
        <div className="rb-topbar-left">
          <span className="rb-brand">Roadboard</span>
          {roadmapTitle && (
            <span className="rb-roadmap-name" title={roadmapPath}>
              {roadmapTitle}
            </span>
          )}
          <span
            className={`rb-conn-pill${connStatus === "connected" ? " is-live" : " is-warn"}`}
            title={roadboard.connection.wsUrl}
          >
            <span className="rb-conn-dot" aria-hidden="true" />
            <span>{connLabel}</span>
          </span>
          {stats && (
            <span
              className="rb-progress-pill rb-mono"
              title={`${stats.done} done of ${stats.nonCancelled} non-cancelled tasks (${stats.cancelled} cancelled)`}
            >
              {stats.done}/{stats.nonCancelled}
            </span>
          )}
        </div>

        <div className="rb-topbar-center">
          <div className="rb-seg" role="group" aria-label="Roadboard view">
            <button
              type="button"
              className={`rb-seg-opt${subView === "tree" ? " is-active" : ""}`}
              aria-pressed={subView === "tree"}
              onClick={() => switchSubView("tree")}
            >
              <ListTree size={14} aria-hidden="true" />
              <span>Tree</span>
            </button>
            <button
              type="button"
              className={`rb-seg-opt${subView === "map" ? " is-active" : ""}`}
              aria-pressed={subView === "map"}
              onClick={() => switchSubView("map")}
            >
              <GitBranch size={14} aria-hidden="true" />
              <span>Map</span>
            </button>
          </div>
        </div>

        <div className="rb-topbar-right">
          <button
            type="button"
            className="rb-search-btn"
            title="Search Roadboard (⌘K)"
            onClick={() => setPaletteOpen(true)}
            disabled={!tree}
          >
            <Search size={14} aria-hidden="true" />
            <span className="rb-search-label">Search</span>
            <span className="rb-kbd">⌘K</span>
          </button>

          <button
            type="button"
            className="rb-btn-icon"
            title="Refresh snapshot"
            aria-label="Refresh snapshot"
            disabled={roadboard.loadingSnapshot || !roadboard.connected}
            onClick={() => void roadboard.refreshSnapshot()}
          >
            <RefreshCw
              size={15}
              aria-hidden="true"
              className={roadboard.loadingSnapshot ? "rb-spin" : undefined}
            />
          </button>

          <div className="rb-conn-menu-wrap">
            <button
              type="button"
              className={`rb-btn-icon${connMenuOpen ? " is-active" : ""}`}
              title="Connection options"
              aria-label="Connection options"
              aria-haspopup="menu"
              aria-expanded={connMenuOpen}
              onClick={() => setConnMenuOpen((prev) => !prev)}
            >
              <MoreHorizontal size={15} aria-hidden="true" />
            </button>
            <ConnectionActionsMenu
              open={connMenuOpen}
              wsUrl={roadboard.connection.wsUrl}
              serverVersion={roadboard.connection.serverVersion}
              onDisconnect={roadboard.disconnectAndForgetToken}
              onClose={() => setConnMenuOpen(false)}
            />
          </div>

          <button
            type="button"
            className="rb-btn-icon"
            title="Back to terminal"
            aria-label="Close Roadboard"
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="rb-body">
        {!tree ? (
          <div className="rb-loading-stage">
            {roadboard.snapshotError ? (
              <div className="rb-error-box" role="alert">
                <p>{roadboard.snapshotError}</p>
                <button
                  type="button"
                  className="rb-btn-primary"
                  onClick={() => void roadboard.refreshSnapshot()}
                >
                  Retry
                </button>
              </div>
            ) : (
              <span className="rb-muted">Loading Roadboard…</span>
            )}
          </div>
        ) : (
          <>
            <div className="rb-main-canvas">
              {subView === "tree" ? (
                <RoadboardTree
                  tree={tree}
                  selectedKey={selectedKey}
                  onSelect={(key) => handleSelect(key)}
                  onSetMark={handleSetMark}
                  onAddTask={async (parentId, title) => {
                    await roadboard.addTask(parentId, title);
                  }}
                  onAddChain={async (title) => {
                    await roadboard.addChain(title);
                  }}
                  keyboardEnabled={!paletteOpen && !connMenuOpen}
                  onNotify={notify}
                />
              ) : (
                <RoadboardMap
                  tree={tree}
                  selectedKey={selectedKey}
                  onSelect={(key) => handleSelect(key)}
                  onSetMark={handleSetMark}
                  keyboardEnabled={!paletteOpen && !connMenuOpen}
                  focusRequest={mapFocusRequest}
                />
              )}
            </div>

            {selectedNode && (
              <RoadboardInspector
                tree={tree}
                node={selectedNode}
                bundle={activeBundleId ? roadboard.bundles[activeBundleId] ?? null : null}
                loadingBundle={activeBundleId !== null && roadboard.loadingBundleId === activeBundleId}
                bundleError={activeBundleId ? roadboard.bundleErrors[activeBundleId] ?? null : null}
                onSelect={handleSelect}
                onClose={() => setSelectedKey(null)}
                onSetMark={handleSetMark}
                onRenameTask={roadboard.renameTask}
                onSetDescription={roadboard.setDescription}
                onAddTask={async (parentId, title) => {
                  await roadboard.addTask(parentId, title);
                }}
                onDeleteTask={roadboard.deleteTask}
                onBindProject={roadboard.bindProject}
                onBindMachine={roadboard.bindMachine}
                onBindCwd={roadboard.bindCwd}
                onComment={roadboard.comment}
                onHandoff={async (id, extra) => {
                  await roadboard.handoffToCoordinator(id, extra);
                }}
                onDispatch={async (id, extra) => {
                  await roadboard.dispatchTask(id, extra);
                }}
                onFocusPane={handleFocusPane}
                onNotify={notify}
              />
            )}
          </>
        )}
      </div>

      <RoadboardPalette
        open={paletteOpen}
        tree={tree}
        onPick={handlePalettePick}
        onClose={() => setPaletteOpen(false)}
      />

      {toast && (
        <div className="rb-toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}
