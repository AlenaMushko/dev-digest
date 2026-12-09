"use client";

import React from "react";
import { Checkbox, EmptyState, ErrorState, Icon, Skeleton, TextInput } from "@devdigest/ui";
import type { SpecFile } from "@devdigest/shared";
import { filterRows, type ContextRow } from "./helpers";
import { s } from "./styles";

export type ContextListStatus = "loading" | "error" | "ready";

/** All visible text comes from the caller: this shared list has no i18n namespace of its own. */
export interface ContextDocListLabels {
  filter: string;
  emptyTitle: string;
  emptyBody: string;
  loadError: string;
  tokens: (count: number) => string;
  tokensPending: string;
  viaSkill: (skill: string) => string;
  skipped: string;
  reason: Record<string, string>;
  detach: string;
  showExcerpt: string;
  hideExcerpt: string;
  tooLarge: string;
  typeTag: Record<SpecFile["type"], string>;
}

export interface ContextDocListProps {
  status: ContextListStatus;
  rows: ContextRow[];
  labels: ContextDocListLabels;
  onRetry: () => void;
  onToggle: (path: string) => void;
  onDetach: (path: string) => void;
  /** Alt+ArrowUp / Alt+ArrowDown on an own attached row. */
  onMove: (path: string, delta: -1 | 1) => void;
  /** Drag an own attached row onto another own attached row. */
  onDrop: (path: string, targetPath: string) => void;
}

const SKELETON_ROWS = 4;
const MOVE_KEYS: Record<string, -1 | 1> = { ArrowUp: -1, ArrowDown: 1 };

interface RowProps {
  row: ContextRow;
  labels: ContextDocListLabels;
  expanded: boolean;
  canMove: boolean;
  dragging: boolean;
  dragActive: boolean;
  onToggleExcerpt: () => void;
  onToggle: () => void;
  onDetach: () => void;
  onMove: (delta: -1 | 1) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDrop: () => void;
  rowRef: (el: HTMLLIElement | null) => void;
}

function rowStatusText(row: ContextRow, labels: ContextDocListLabels): React.ReactNode {
  const skippedReason = row.item?.status === "skipped" ? (row.item.reason ?? "not_found") : null;
  if (skippedReason) {
    return (
      <>
        <span style={s.skipped}>{labels.skipped}</span>
        <span style={s.reason}>{labels.reason[skippedReason] ?? skippedReason}</span>
      </>
    );
  }
  if (row.doc?.too_large) return <span style={s.reason}>{labels.reason.too_large}</span>;
  const tokens = row.item?.tokens ?? row.doc?.tokens ?? null;
  return <span style={s.tokens}>{tokens === null ? labels.tokensPending : labels.tokens(tokens)}</span>;
}

function DocRow({
  row,
  labels,
  expanded,
  canMove,
  dragging,
  dragActive,
  onToggleExcerpt,
  onToggle,
  onDetach,
  onMove,
  onDragStart,
  onDragEnd,
  onDrop,
  rowRef,
}: RowProps) {
  const tooLarge = row.doc?.too_large === true || row.item?.reason === "too_large";
  const skipped = row.item?.status === "skipped";
  const checkboxDisabled = row.inherited || tooLarge;
  const excerptId = React.useId();

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const delta = MOVE_KEYS[e.key];
    if (!e.altKey || !delta || !canMove) return;
    e.preventDefault();
    onMove(delta);
  };
  const handleDragStart = (e: React.DragEvent) => {
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", row.path); // Firefox starts a drag only with data
    onDragStart();
  };
  const handleDragOver = (e: React.DragEvent) => {
    if (!dragActive || !canMove) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  };
  const handleDrop = (e: React.DragEvent) => {
    if (!dragActive || !canMove) return;
    e.preventDefault();
    onDrop();
  };

  return (
    <li
      ref={rowRef}
      aria-keyshortcuts={canMove ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
      draggable={canMove}
      onKeyDown={handleKeyDown}
      onDragStart={canMove ? handleDragStart : undefined}
      onDragEnd={onDragEnd}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      style={s.item({ attached: row.attached, dragging, dimmed: row.inherited || tooLarge })}
    >
      <div style={s.line}>
        <span aria-hidden="true" style={s.handle(canMove, row.ownIndex !== null)}>
          <Icon.Menu size={14} />
        </span>
        <Checkbox
          checked={row.attached}
          onChange={onToggle}
          disabled={checkboxDisabled}
          label={
            <span style={s.labelText} title={tooLarge ? `${row.path} - ${labels.tooLarge}` : row.path}>
              <span className="mono" style={s.name}>
                {row.name}
              </span>
              {row.dir && <span style={s.dir}>{row.dir}</span>}
            </span>
          }
        />
        <span style={s.meta}>
          {row.skillName !== null && <span style={s.via}>{labels.viaSkill(row.skillName)}</span>}
          {row.doc && <span style={s.tokens}>{labels.typeTag[row.doc.type]}</span>}
          {rowStatusText(row, labels)}
          {skipped && !row.inherited && (
            <button type="button" style={s.textBtn} onClick={onDetach}>
              {labels.detach}
            </button>
          )}
          {row.doc && (
            <button
              type="button"
              style={s.iconBtn}
              aria-label={expanded ? labels.hideExcerpt : labels.showExcerpt}
              aria-expanded={expanded}
              aria-controls={excerptId}
              onClick={onToggleExcerpt}
            >
              {expanded ? <Icon.EyeOff size={14} /> : <Icon.Eye size={14} />}
            </button>
          )}
        </span>
      </div>
      {expanded && row.doc && (
        <pre id={excerptId} style={s.excerpt}>
          {row.doc.excerpt}
        </pre>
      )}
    </li>
  );
}

/**
 * Shared document list of the Project Context feature (agent and skill tabs): filter,
 * eye accordion, checkbox attach / detach, inherited rows, drag + Alt+Arrow reorder.
 * Pure view: data and writes come from the caller, labels via props.
 */
export function ContextDocList({ status, rows, labels, onRetry, onToggle, onDetach, onMove, onDrop }: ContextDocListProps) {
  const [query, setQuery] = React.useState("");
  const [open, setOpen] = React.useState<ReadonlySet<string>>(new Set());
  const [dragPath, setDragPath] = React.useState<string | null>(null);
  const pendingFocus = React.useRef<{ path: string; position: number } | null>(null);

  if (status === "loading") {
    return (
      <ul style={s.list} aria-busy="true">
        {Array.from({ length: SKELETON_ROWS }, (_, i) => (
          <li key={i} style={s.skeletonRow}>
            <Skeleton height={40} style={s.skeleton} />
            <span style={s.tokens}>{labels.tokensPending}</span>
          </li>
        ))}
      </ul>
    );
  }
  if (status === "error") return <ErrorState body={labels.loadError} onRetry={onRetry} />;
  if (rows.length === 0) return <EmptyState icon="FileText" title={labels.emptyTitle} body={labels.emptyBody} />;

  const visible = filterRows(rows, query);
  // Reordering a filtered list would move rows past hidden neighbours.
  const canReorder = query.trim() === "";

  const toggleExcerpt = (path: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  /** Callback ref: re-focus a moved row's checkbox once it renders at its new position. */
  const focusRef = (row: ContextRow) => (el: HTMLLIElement | null) => {
    const pending = pendingFocus.current;
    if (!el || !pending || pending.path !== row.path || pending.position !== row.ownIndex) return;
    pendingFocus.current = null;
    const box = el.querySelector<HTMLElement>('[role="checkbox"]');
    if (box && document.activeElement !== box) box.focus();
  };

  const handleMove = (row: ContextRow, delta: -1 | 1) => {
    if (row.ownIndex !== null) pendingFocus.current = { path: row.path, position: row.ownIndex + delta };
    onMove(row.path, delta);
  };

  return (
    <div style={s.wrap}>
      <TextInput
        value={query}
        onChange={setQuery}
        placeholder={labels.filter}
        aria-label={labels.filter}
        suffix={<Icon.Search size={13} style={s.searchIcon} />}
      />
      <ul style={s.list}>
        {visible.map((row) => (
          <DocRow
            key={row.path}
            row={row}
            labels={labels}
            expanded={open.has(row.path)}
            canMove={canReorder && row.ownIndex !== null}
            dragging={dragPath === row.path}
            dragActive={dragPath !== null}
            rowRef={focusRef(row)}
            onToggleExcerpt={() => toggleExcerpt(row.path)}
            onToggle={() => onToggle(row.path)}
            onDetach={() => onDetach(row.path)}
            onMove={(delta) => handleMove(row, delta)}
            onDragStart={() => setDragPath(row.path)}
            onDragEnd={() => setDragPath(null)}
            onDrop={() => {
              if (dragPath && dragPath !== row.path) onDrop(dragPath, row.path);
              setDragPath(null);
            }}
          />
        ))}
      </ul>
    </div>
  );
}
