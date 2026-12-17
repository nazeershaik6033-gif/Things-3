import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { Key } from '@solid-primitives/keyed';
import type { CalendarEvent, DateStr, Sprint, Task } from '../db/models';
import { setTaskTime, setTaskTimes } from '../db/mutations';
import { currentDate } from '../app/currentDate';
import { undoable } from '../app/undo';
import { haptic } from '../app/motion';
import { showToast } from '../app/focusState';
import { setQuickEntry } from '../app/uiState';
import { toggleComplete } from '../app/completion';
import { defaultAlert, pushMode, setPushMode, snapStep } from '../app/planner';
import { sendAlerts } from '../app/taskAlerts';
import { calendarColor } from '../app/calendar';
import { EventSheet } from './EventSheet';
import { alertState, effectiveAlerts, tasksWithAlertsOn } from '../domain/taskAlerts';
import { release, tryClaim } from '../gestures/arbiter';
import { createPan } from '../gestures/createPan';
import { dayOfMonth, formatRelative, weekdayName } from '../domain/dates';
import { isMit } from '../domain/focus';
import {
  DAY_MIN, DEFAULT_BLOCK_MIN, allDayEvents, applyEdit, dayBlocks, formatClock, formatRange,
  layoutDay, minuteOfDay, parseHHMM, pushRest, shiftRemaining, snapMin, spanFromDrag, taskDuration,
  toHHMM, unscheduledFor, type EditMode, type Span, type TimeBlock,
} from '../domain/timeline';
import { Checkbox } from '../ui/Checkbox';
import { Icon } from '../ui/Icon';
import { Sheet } from '../ui/Sheet';
import { TaskCard } from './TaskCard';
import { db } from '../db/db';
import { createLiveQuery } from '../db/liveQuery';
import { insightsEnabled } from '../app/insights';
import { buildSlotModel, suggestStart, windowFor } from '../domain/insights/slot';

/** The day planner: one or more day columns on an hour grid, with to-dos,
 *  calendar events and Focus Sprints as blocks. Modelled on
 *  obsidian-day-planner's timeline, with iOS Calendar's touch manners:
 *
 *  - press and hold a to-do to lift it, then drag it to a new time (or, with
 *    several days showing, a new day). It stays selected afterwards, with
 *    handles on both edges to change its length;
 *  - press and hold empty space and drag to draw a new block, which opens
 *    Quick Entry for that slot;
 *  - drag a to-do from the Unscheduled tray onto the grid, or tap it and
 *    then tap a time;
 *  - with a mouse, all of that works on a plain drag, no hold needed.
 *
 *  A plain tap never changes anything, so scrolling past is always safe.
 *  Every change goes through undo. */

export const PX_PER_MIN = 1.2; // 72px an hour
const HOUR_PX = 60 * PX_PER_MIN;
const GRID_PX = DAY_MIN * PX_PER_MIN;
const GUTTER = 46;
/** Drawing a new block on empty space needs a deliberate hold: a finger that
 *  rests before it scrolls must not start drawing. */
const HOLD_MS = 350;
/** Lifting a to-do (a block, or one from the Unscheduled drawer) is quick. */
const LIFT_MS = 160;
const TOUCH_SLOP = 8;
const MOUSE_SLOP = 4;
const EDGE = 44; // autoscroll zone below the pinned header and above the scroller's bottom

type DragState =
  | { kind: 'edit'; key: string; taskId: string; mode: EditMode; fromDate: DateStr; orig: Span; pressMin: number; date: DateStr; span: Span }
  | { kind: 'create'; anchorMin: number; date: DateStr; span: Span }
  | { kind: 'tray'; taskId: string; title: string; len: number; date: DateStr | null; span: Span | null };

interface Geometry {
  scroller: HTMLElement;
  scrollerTop: number;
  scrollerBottom: number;
  gridTopDoc: number;
  cols: { left: number; right: number; date: DateStr }[];
}

export function Timeline(props: {
  dates: DateStr[];
  tasks: Task[];
  events: CalendarEvent[];
  sprints: Sprint[];
  scrollParent: () => HTMLElement | null;
  /** Day names above the columns (the multi-day Planner). */
  headers?: boolean;
  onHeaderTap?: (date: DateStr) => void;
  /** Scroll to "now" (or the first block) when first shown. */
  autoScroll?: boolean;
}): JSX.Element {
  let rootEl!: HTMLDivElement;
  let gridEl!: HTMLDivElement;
  let stickyEl!: HTMLDivElement;
  const today = () => currentDate();

  // ------------------------------------------------------------ the clock --
  const [nowMs, setNowMs] = createSignal(Date.now());
  const clock = setInterval(() => setNowMs(Date.now()), 30_000);
  onCleanup(() => clearInterval(clock));
  const nowMin = () => minuteOfDay(nowMs(), today());

  // -------------------------------------------------------------- state --
  const [drag, setDrag] = createSignal<DragState | null>(null);
  const [selected, setSelected] = createSignal<string | null>(null);
  const [armed, setArmed] = createSignal<string | null>(null);
  const [sheetTask, setSheetTask] = createSignal<string | null>(null);
  /** The Unscheduled drawer: open, and tucked away while one of its to-dos is
   *  being dragged so the whole grid is visible. */
  const [drawerOpen, setDrawerOpen] = createSignal(false);
  const [drawerTucked, setDrawerTucked] = createSignal(false);
  const [query, setQuery] = createSignal('');
  /** The drawer item under a finger that may become a lift. */
  const [pressing, setPressing] = createSignal<string | null>(null);
  /** After a drop, the new places hold until the database catches up, so a
   *  block never flicks back to where it was for a frame. */
  const [settle, setSettle] = createSignal<Map<string, { date: DateStr; span: Span }> | null>(null);
  const [landing, setLanding] = createSignal<{ taskId: string; title: string; date: DateStr; span: Span } | null>(null);
  let ghostEl: HTMLDivElement | undefined;
  let searchEl: HTMLInputElement | undefined;

  const taskById = createMemo(() => new Map(props.tasks.map((t) => [t.id, t])));
  const eventById = createMemo(() => new Map(props.events.map((e) => [e.id, e])));
  const [sheetEvent, setSheetEvent] = createSignal<string | null>(null);

  const blocksByDate = createMemo(() => {
    const m = new Map<DateStr, TimeBlock[]>();
    for (const d of props.dates) m.set(d, dayBlocks(d, props.tasks, props.events, props.sprints, nowMs()));
    return m;
  });

  /** Live preview of a drag: the edited block's new place, plus anything
   *  "push the rest" would move with it. */
  const previews = createMemo(() => {
    const d = drag();
    const out = new Map<string, { date: DateStr; span: Span }>();
    if (!d || d.kind !== 'edit') return settle() ?? out;
    out.set(d.key, { date: d.date, span: d.span });
    if (pushMode()) {
      const day = (blocksByDate().get(d.date) ?? []).filter((b) => b.key !== d.key);
      const edited = blocksByDate().get(d.fromDate)?.find((b) => b.key === d.key);
      if (edited) {
        const base = d.date === d.fromDate ? edited : { ...edited, startMin: d.span.startMin, endMin: d.span.endMin };
        for (const [k, span] of pushRest([...day, base], d.key, d.span)) out.set(k, { date: d.date, span });
      }
    }
    return out;
  });

  const placedFor = (date: DateStr) => {
    const pv = previews();
    const list: TimeBlock[] = [];
    for (const d of props.dates) {
      for (const b of blocksByDate().get(d) ?? []) {
        const p = pv.get(b.key);
        if (p) {
          if (p.date === date) list.push({ ...b, date, startMin: p.span.startMin, endMin: p.span.endMin });
        } else if (d === date) {
          list.push(b);
        }
      }
    }
    return layoutDay(list);
  };

  const trayTasks = createMemo(() => {
    const seen = new Set<string>();
    const out: Task[] = [];
    for (const d of props.dates) {
      for (const t of unscheduledFor(d, props.tasks, today())) {
        if (!seen.has(t.id)) {
          seen.add(t.id);
          out.push(t);
        }
      }
    }
    return out;
  });

  const trayFiltered = createMemo(() => {
    const q = query().trim().toLowerCase();
    if (!q) return trayTasks();
    return trayTasks().filter((t) => t.title.toLowerCase().includes(q) || t.notes.toLowerCase().includes(q));
  });
  /** Earlier (rolled over) · Today · each later day that is showing. */
  const trayGroups = createMemo(() => {
    const groups: { label: string; tasks: Task[] }[] = [];
    const by = new Map<string, Task[]>();
    for (const t of trayFiltered()) {
      const k = t.startDate! < today() ? 'earlier' : t.startDate!;
      if (!by.has(k)) by.set(k, []);
      by.get(k)!.push(t);
    }
    const keys = [...by.keys()].sort((a, b) => (a === 'earlier' ? -1 : b === 'earlier' ? 1 : a < b ? -1 : 1));
    for (const k of keys) {
      groups.push({ label: k === 'earlier' ? 'Earlier' : formatRelative(k, today()), tasks: by.get(k)! });
    }
    return groups;
  });

  // Hold the dropped places until the blocks really sit there
  createEffect(() => {
    const st = settle();
    if (!st) return;
    const all = blocksByDate();
    const caught = [...st].every(([key, p]) => {
      const b = all.get(p.date)?.find((x) => x.key === key);
      return b && b.startMin === p.span.startMin && b.endMin === p.span.endMin;
    });
    if (caught) setSettle(null);
  });
  createEffect(() => {
    const l = landing();
    if (l && blocksByDate().get(l.date)?.some((b) => b.key === `task:${l.taskId}`)) setLanding(null);
  });
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  const holdUntilWritten = () => {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      setSettle(null);
      setLanding(null);
    }, 1500);
  };
  onCleanup(() => clearTimeout(settleTimer));

  const allDay = (date: DateStr) => ({
    events: allDayEvents(date, props.events),
    deadlines: props.tasks.filter((t) => t.deadline === date && t.status === 'open' && t.trashedAt === null),
    // Span bars (TaskNotes): an open to-do running from its start toward its
    // deadline shows on every day in between
    spans: props.tasks.filter((t) => t.status === 'open' && t.trashedAt === null && t.startDate && t.deadline &&
      t.startDate <= date && date < t.deadline),
  });
  const hasAllDay = createMemo(() => props.dates.some((d) => {
    const a = allDay(d);
    return a.events.length + a.deadlines.length + a.spans.length > 0;
  }));

  // ------------------------------------------------------------- geometry --
  let geo: Geometry | null = null;
  const measure = (): Geometry | null => {
    const scroller = props.scrollParent();
    if (!scroller) return null;
    const sr = scroller.getBoundingClientRect();
    const gr = gridEl.getBoundingClientRect();
    const cols = [...gridEl.querySelectorAll<HTMLElement>('[data-tl-col]')].map((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, date: el.dataset.tlCol! };
    });
    return { scroller, scrollerTop: sr.top, scrollerBottom: sr.bottom, gridTopDoc: gr.top + scroller.scrollTop, cols };
  };
  const minuteAt = (g: Geometry, clientY: number) => (clientY + g.scroller.scrollTop - g.gridTopDoc) / PX_PER_MIN;
  const dateAt = (g: Geometry, clientX: number, clamp: boolean): DateStr | null => {
    for (const c of g.cols) if (clientX >= c.left && clientX < c.right) return c.date;
    if (!clamp || g.cols.length === 0) return null;
    return clientX < g.cols[0]!.left ? g.cols[0]!.date : g.cols[g.cols.length - 1]!.date;
  };

  // --------------------------------------------------------------- drags --
  let last = { x: 0, y: 0 };
  let raf = 0;

  const update = () => {
    const d = drag();
    if (!d || !geo) return;
    const min = minuteAt(geo, last.y);
    const step = snapStep();
    if (d.kind === 'edit') {
      const span = applyEdit(d.orig, d.mode, min - d.pressMin, step);
      const date = d.mode === 'move' ? (dateAt(geo, last.x, true) ?? d.date) : d.fromDate;
      if (span.startMin !== d.span.startMin || span.endMin !== d.span.endMin || date !== d.date) {
        haptic('tick');
        setDrag({ ...d, span, date });
      }
    } else if (d.kind === 'create') {
      const span = spanFromDrag(d.anchorMin, min, step, DEFAULT_BLOCK_MIN);
      if (span.startMin !== d.span.startMin || span.endMin !== d.span.endMin) setDrag({ ...d, span });
    } else {
      const date = dateAt(geo, last.x, false);
      // Over the pinned header is "not on the grid": the time under it is hidden
      const belowHeader = last.y >= stickyEl.getBoundingClientRect().bottom;
      const inGrid = date !== null && belowHeader && min >= 0 && min <= DAY_MIN;
      const start = Math.max(0, Math.min(DAY_MIN - d.len, snapMin(min - Math.min(d.len, 60) / 2, step)));
      const nextDate = inGrid ? date : null;
      if (ghostEl) ghostEl.style.opacity = inGrid ? '0' : '1';
      // Only a new slot re-renders; the finger's own motion is the ghost's job
      if (nextDate !== d.date || (inGrid && d.span?.startMin !== start)) {
        if (inGrid) haptic('tick');
        setDrag({ ...d, date: nextDate, span: inGrid ? { startMin: start, endMin: start + d.len } : null });
      }
    }
  };

  /** The card under the finger: written straight to the element, every move. */
  const moveGhost = () => {
    if (ghostEl) ghostEl.style.transform = `translate3d(${last.x - 28}px, ${last.y - 58}px, 0)`;
  };

  /** A drawer drag starts over an edge zone; it only autoscrolls once it has
   *  been over the hours. */
  let enteredGrid = false;
  /** When the pointer entered an edge zone: scrolling waits a moment, so
   *  passing through the zone on the way somewhere doesn't scroll. */
  let zoneSince = 0;
  const DWELL_MS = 180;
  const autoscroll = () => {
    raf = 0;
    const d = drag();
    if (!d || !geo) return;
    const { scroller } = geo;
    // The visible hours start below the pinned header, wherever it is now
    const top = Math.max(geo.scrollerTop, stickyEl.getBoundingClientRect().bottom);
    // A to-do carried up from the drawer starts in the bottom scroll zone; it
    // only scrolls once it has been out over the hours, clear of both edges.
    if (d.kind === 'tray' ? last.y >= top + EDGE && last.y <= geo.scrollerBottom - EDGE : last.y >= top) enteredGrid = true;
    let dy = 0;
    if (d.kind === 'tray' && !enteredGrid) dy = 0;
    else if (last.y < top + EDGE) dy = -Math.min(18, Math.ceil((top + EDGE - last.y) / 6));
    else if (last.y > geo.scrollerBottom - EDGE) dy = Math.min(18, Math.ceil((last.y - (geo.scrollerBottom - EDGE)) / 6));
    if (dy === 0) zoneSince = 0;
    else if (zoneSince === 0) zoneSince = performance.now();
    else if (performance.now() - zoneSince >= DWELL_MS) {
      scroller.scrollTop += dy;
      update();
    }
    raf = requestAnimationFrame(autoscroll);
  };

  const blockScroll = (e: TouchEvent) => {
    if (drag() && e.cancelable) e.preventDefault();
  };

  const begin = (state: DragState, e: PointerEvent) => {
    if (!tryClaim('timeline')) return false;
    geo = measure();
    if (!geo) {
      release('timeline');
      return false;
    }
    last = { x: e.clientX, y: e.clientY };
    enteredGrid = false;
    zoneSince = 0;
    document.addEventListener('touchmove', blockScroll, { passive: false });
    // An active drag listens on the window: the element under the finger can
    // re-render or move to another day's column mid-drag.
    window.addEventListener('pointermove', dragMove);
    window.addEventListener('pointerup', dragUp);
    window.addEventListener('pointercancel', dragCancel);
    try {
      rootEl.setPointerCapture(e.pointerId);
    } catch {
      /* the pointer may already be gone */
    }
    haptic('tick');
    setPressing(null);
    if (state.kind === 'tray') {
      setArmed(null);
      setDrawerTucked(true);
      (document.activeElement as HTMLElement | null)?.blur?.();
    }
    setDrag(state);
    moveGhost();
    update();
    raf = requestAnimationFrame(autoscroll);
    return true;
  };

  const finish = () => {
    cancelAnimationFrame(raf);
    raf = 0;
    cancelAnimationFrame(moveRaf);
    moveRaf = 0;
    document.removeEventListener('touchmove', blockScroll);
    window.removeEventListener('pointermove', dragMove);
    window.removeEventListener('pointerup', dragUp);
    window.removeEventListener('pointercancel', dragCancel);
    release('timeline');
    geo = null;
  };

  /** `pv` is the preview as it stood at release (taken before the drag state
   *  is cleared, which empties the live preview). */
  const commit = async (d: DragState, pv: Map<string, { date: DateStr; span: Span }>) => {
    if (d.kind === 'edit') {
      if (d.date === d.fromDate && d.span.startMin === d.orig.startMin && d.span.endMin === d.orig.endMin) return;
      const changes = [{ id: d.taskId, date: d.date, startTime: toHHMM(d.span.startMin), durationMin: d.span.endMin - d.span.startMin }];
      let pushed = 0;
      for (const [key, p] of pv) {
        if (key === d.key || !key.startsWith('task:')) continue;
        changes.push({ id: key.slice(5), date: p.date, startTime: toHHMM(p.span.startMin), durationMin: p.span.endMin - p.span.startMin });
        pushed++;
      }
      setSettle(new Map(pv));
      holdUntilWritten();
      const what = d.mode === 'move'
        ? `Moved to ${d.date !== today() && d.date !== d.fromDate ? `${weekdayName(d.date).slice(0, 3)} ` : ''}${formatClock(d.span.startMin)}`
        : formatRange(d.span.startMin, d.span.endMin);
      await undoable(d.mode === 'move' ? 'Move' : 'Resize', () => setTaskTimes(changes),
        pushed > 0 ? `${what} · pushed ${pushed} more` : what);
    } else if (d.kind === 'create') {
      setQuickEntry({
        destination: { bucket: 'anytime' },
        startDate: d.date,
        startTime: toHHMM(d.span.startMin),
        durationMin: d.span.endMin - d.span.startMin,
      });
    } else if (d.date && d.span) {
      setLanding({ taskId: d.taskId, title: d.title, date: d.date, span: d.span });
      holdUntilWritten();
      setDrawerOpen(false);
      setDrawerTucked(false);
      await place(d.taskId, d.date, d.span.startMin);
    } else {
      // Let go off the grid: nothing changes, and the drawer comes back
      setDrawerTucked(false);
    }
  };

  // Suggested times in the Unscheduled drawer: when you usually get this kind
  // of to-do done (src/domain/insights/slot.ts), at the first free spot.
  const energyLogs = createLiveQuery(() => db.energyLogs.toArray(), []);
  const tagRows = createLiveQuery(() => db.tags.toArray(), []);
  const slotModel = createMemo(() => {
    if (!insightsEnabled()) return null;
    const titles = new Map(tagRows().map((t) => [t.id, t.title]));
    return buildSlotModel({
      tasks: props.tasks, sprints: props.sprints, energyLogs: energyLogs(), tagTitle: (id) => titles.get(id), today: today(),
    });
  });
  const suggestionFor = (t: Task): { date: DateStr; start: number; basis: string } | null => {
    const model = slotModel();
    if (!model) return null;
    const w = windowFor(t, model);
    if (!w) return null;
    const date = t.startDate! < today() ? today() : t.startDate!;
    const blocks = blocksByDate().get(date) ?? dayBlocks(date, props.tasks, props.events, props.sprints, nowMs());
    const start = suggestStart(t, w, blocks, date === today() ? nowMin() : 0);
    return start === null ? null : { date, start, basis: w.basis };
  };

  const place = async (taskId: string, date: DateStr, startMin: number) => {
    const t = taskById().get(taskId);
    if (!t) return;
    const len = taskDuration(t);
    const start = Math.max(0, Math.min(DAY_MIN - len, startMin));
    setArmed(null);
    await undoable('Schedule', () => setTaskTime(taskId, date, toHHMM(start), len), `Scheduled ${formatClock(start)}`);
  };

  // Pending press: becomes a drag after a hold (touch) or a small move (mouse)
  type Pending = { e: PointerEvent; start: () => DragState | null; mouse: boolean; timer?: ReturnType<typeof setTimeout> };
  let pending: Pending | null = null;
  let suppressClick = false;

  const startFrom = (p: Pending, e: PointerEvent) => {
    const state = p.start();
    pending = null;
    if (state && begin(state, e)) suppressClick = true;
  };

  const editState = (key: string, mode: EditMode, e: PointerEvent): DragState | null => {
    const b = findBlock(key);
    if (!b || !b.editable) return null;
    const g = measure();
    if (!g) return null;
    setSelected(key);
    const orig = { startMin: b.startMin, endMin: b.endMin };
    return { kind: 'edit', key, taskId: b.refId, mode, fromDate: b.date, orig, pressMin: minuteAt(g, e.clientY), date: b.date, span: orig };
  };

  const findBlock = (key: string): TimeBlock | undefined => {
    for (const list of blocksByDate().values()) {
      const b = list.find((x) => x.key === key);
      if (b) return b;
    }
    return undefined;
  };

  const onPointerDown = (e: PointerEvent) => {
    if (!e.isPrimary || drag() || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const target = e.target as HTMLElement;
    if (target.closest('[data-tl-nodrag]')) return;
    const mouse = e.pointerType === 'mouse';
    const handle = target.closest<HTMLElement>('[data-tl-handle]');
    const blockEl = target.closest<HTMLElement>('[data-tl-block]');
    const chip = target.closest<HTMLElement>('[data-tl-chip]');
    const col = target.closest<HTMLElement>('[data-tl-col]');

    let start: (() => DragState | null) | null = null;
    let immediate = false;
    let hold = LIFT_MS;
    if (handle) {
      const key = handle.dataset.tlKey!;
      const mode = handle.dataset.tlHandle === 'start' ? 'resize-start' : 'resize-end';
      start = () => editState(key, mode, e);
      // Handles only exist on the selected block (touch) or on hover (mouse),
      // and don't scroll, so they grab at once.
      immediate = true;
    } else if (blockEl) {
      const key = blockEl.dataset.tlBlock!;
      start = () => editState(key, 'move', e);
      immediate = mouse ? false : selected() === key;
    } else if (chip) {
      const t = taskById().get(chip.dataset.tlChip!);
      if (t) {
        start = () => ({ kind: 'tray', taskId: t.id, title: t.title || 'New To-Do', len: taskDuration(t), date: null, span: null });
        if (!mouse) setPressing(t.id);
      }
    } else if (col) {
      const date = col.dataset.tlCol!;
      hold = HOLD_MS;
      start = () => {
        const g = measure();
        if (!g) return null;
        const anchor = minuteAt(g, e.clientY);
        return { kind: 'create', anchorMin: anchor, date, span: spanFromDrag(anchor, anchor, snapStep(), DEFAULT_BLOCK_MIN) };
      };
    }
    if (!start) return;
    pending = { e, start, mouse };
    if (immediate) {
      e.preventDefault();
      startFrom(pending, e);
      return;
    }
    if (!mouse) pending.timer = setTimeout(() => pending && startFrom(pending, pending.e), hold);
  };

  const onPointerMove = (e: PointerEvent) => {
    if (drag()) return; // the window listener has it
    if (!pending || e.pointerId !== pending.e.pointerId) return;
    const moved = Math.hypot(e.clientX - pending.e.clientX, e.clientY - pending.e.clientY);
    if (pending.mouse) {
      if (moved > MOUSE_SLOP) startFrom(pending, e);
    } else if (moved > TOUCH_SLOP) {
      clearTimeout(pending.timer); // moved before the hold: it's a scroll
      pending = null;
      setPressing(null);
    }
  };

  const onPointerUp = () => {
    setPressing(null);
    if (pending) {
      clearTimeout(pending.timer);
      pending = null;
    }
  };

  const onPointerCancel = () => {
    setPressing(null);
    if (pending) {
      clearTimeout(pending.timer);
      pending = null;
    }
  };

  /** Moves arrive faster than frames (120Hz touch, coalesced events): the
   *  ghost follows every one, the layout work runs once a frame. */
  let moveRaf = 0;
  function dragMove(e: PointerEvent): void {
    if (!drag()) return;
    last = { x: e.clientX, y: e.clientY };
    moveGhost();
    if (!moveRaf) {
      moveRaf = requestAnimationFrame(() => {
        moveRaf = 0;
        update();
      });
    }
  }

  function dragUp(e: PointerEvent): void {
    if (!drag()) return;
    last = { x: e.clientX, y: e.clientY };
    update();
    const final = drag()!;
    const pv = new Map(previews());
    finish();
    setDrag(null);
    void commit(final, pv);
    setTimeout(() => (suppressClick = false), 0);
  }

  function dragCancel(): void {
    if (!drag()) return;
    finish();
    setDrag(null);
  }

  // ---------------------------------------------------------------- taps --
  const onClick = (e: MouseEvent) => {
    if (suppressClick) {
      e.stopPropagation();
      e.preventDefault();
      suppressClick = false;
      return;
    }
    const target = e.target as HTMLElement;
    if (target.closest('[data-tl-nodrag]')) return;
    const blockEl = target.closest<HTMLElement>('[data-tl-block]');
    if (blockEl) {
      const b = findBlock(blockEl.dataset.tlBlock!);
      if (!b) return;
      if (b.kind === 'task') setSheetTask(b.refId);
      else if (b.kind === 'event') setSheetEvent(b.refId);
      else showToast(`${b.title || 'Focus sprint'} · ${formatRange(b.startMin, b.endMin)}`);
      return;
    }
    const col = target.closest<HTMLElement>('[data-tl-col]');
    if (col) {
      if (armed()) {
        const g = measure();
        if (g) void place(armed()!, col.dataset.tlCol!, snapMin(minuteAt(g, e.clientY) - 15, snapStep()));
      } else {
        setSelected(null);
      }
    }
  };

  // Capture phase, so a drag's trailing click is swallowed before any
  // child (the tray chip, a checkbox) sees it.
  onMount(() => {
    rootEl.addEventListener('click', onClick, true);
    onCleanup(() => rootEl.removeEventListener('click', onClick, true));
  });

  // ------------------------------------------------------------ keyboard --
  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      const key = selected();
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (!key || tag === 'INPUT' || tag === 'TEXTAREA' || sheetTask()) return;
      if (e.key === 'Escape') {
        setSelected(null);
        return;
      }
      const b = findBlock(key);
      if (!b?.editable) return;
      if (e.key === 'Enter') {
        setSheetTask(b.refId);
        return;
      }
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      const delta = (e.key === 'ArrowUp' ? -1 : 1) * snapStep();
      const span = applyEdit(b, e.shiftKey ? 'resize-end' : 'move', delta, snapStep());
      void undoable(e.shiftKey ? 'Resize' : 'Move', () => setTaskTime(b.refId, b.date, toHHMM(span.startMin), span.endMin - span.startMin));
    };
    document.addEventListener('keydown', onKey);
    onCleanup(() => document.removeEventListener('keydown', onKey));
  });

  // ------------------------------------------------------ initial scroll --
  onMount(() => {
    if (!props.autoScroll) return;
    requestAnimationFrame(() => {
      const scroller = props.scrollParent();
      if (!scroller || !gridEl) return;
      const first = props.dates.flatMap((d) => blocksByDate().get(d) ?? [])[0];
      const target = props.dates.includes(today())
        ? Math.max(0, nowMin() - 90)
        : Math.max(0, (first?.startMin ?? 8 * 60) - 30);
      // The pinned header covers the top of the scroller once it sticks
      const offset = gridEl.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      scroller.scrollTop = Math.max(0, scroller.scrollTop + offset + target * PX_PER_MIN - stickyEl.offsetHeight - 8);
    });
  });

  onCleanup(() => {
    if (drag()) finish();
    if (pending) clearTimeout(pending.timer);
  });

  // Escape closes the drawer; with an armed to-do it disarms first
  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (drawerOpen()) setDrawerOpen(false);
      else if (armed()) setArmed(null);
    };
    document.addEventListener('keydown', onKey);
    onCleanup(() => document.removeEventListener('keydown', onKey));
  });

  const openDrawer = () => {
    haptic('tick');
    setDrawerTucked(false);
    setDrawerOpen(true);
  };
  const closeDrawer = () => {
    setDrawerOpen(false);
    (document.activeElement as HTMLElement | null)?.blur?.();
  };
  /** Drag the drawer down by its grip to put it away. */
  const drawerGrip = (el: HTMLElement) => {
    const sheet = () => el.closest<HTMLElement>('.tl-drawer');
    const cleanup = createPan(el, {
      axis: 'y',
      canStart: () => tryClaim('sheet'),
      onStart: () => {
        const s = sheet();
        if (s) s.style.transition = 'none';
      },
      onMove: (_dx, dy) => {
        const s = sheet();
        if (s) s.style.transform = `translate3d(0, ${Math.max(0, dy)}px, 0)`;
      },
      onEnd: (_vx, vy, _dx, dy) => {
        release('sheet');
        const s = sheet();
        if (s) {
          s.style.transition = '';
          s.style.transform = '';
        }
        if (vy > 500 || dy > 120) closeDrawer();
      },
      onCancel: () => {
        release('sheet');
        const s = sheet();
        if (s) {
          s.style.transition = '';
          s.style.transform = '';
        }
      },
    });
    onCleanup(cleanup);
  };

  // --------------------------------------------------------------- alerts --
  const dayAlerts = createMemo(() => {
    const all = tasksWithAlertsOn(props.tasks, props.dates, defaultAlert());
    const pending = all.filter((t) => alertState(t, defaultAlert()) !== 'sent').length;
    return { all, pending };
  });

  // ------------------------------------------------------- running late --
  const lateTargets = createMemo(() => {
    if (!props.dates.includes(today())) return [];
    return (blocksByDate().get(today()) ?? []).filter((b) => b.editable && b.startMin >= nowMin());
  });
  const runLate = (minutes: number) => {
    const moved = shiftRemaining(blocksByDate().get(today()) ?? [], nowMin(), minutes);
    const changes = [...moved].map(([key, span]) => ({
      id: key.slice(5), date: today(), startTime: toHHMM(span.startMin), durationMin: span.endMin - span.startMin,
    }));
    if (changes.length === 0) return;
    void undoable('Shift', () => setTaskTimes(changes), `Shifted ${changes.length} by ${minutes}m`);
  };

  // ---------------------------------------------------------------- view --
  const dayLabel = (d: DateStr) => `${weekdayName(d).slice(0, 3)} ${dayOfMonth(d)}`;
  const multi = () => props.dates.length > 1;

  return (
    <div
      ref={rootEl}
      data-testid="timeline"
      class="no-select"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onContextMenu={(e) => e.preventDefault()}
      style={{ position: 'relative', 'padding-bottom': '24px' }}
    >
      {/* Everything above the hours stays pinned while the hours scroll under
          it, so the tray is always there to drag from. */}
      <div ref={stickyEl} data-testid="tl-sticky" style={{ position: 'sticky', top: '0', 'z-index': '5', background: 'var(--bg-list)' }}>
      {/* Toolbar: push mode and running late */}
      <div data-tl-nodrag style={{ display: 'flex', gap: '6px', padding: '4px 16px 8px', 'flex-wrap': 'wrap', 'align-items': 'center' }}>
        <Show when={trayTasks().length > 0}>
          <button
            class="pressable tl-unsched-btn"
            data-testid="tl-unscheduled"
            aria-expanded={drawerOpen()}
            onClick={openDrawer}
          >
            Unscheduled
            <span class="tl-unsched-count">{trayTasks().length}</span>
            <Icon name="chevron-down" size={12} color="var(--text-secondary)" />
          </button>
        </Show>
        <button
          data-testid="tl-push"
          aria-pressed={pushMode()}
          onClick={() => setPushMode(!pushMode())}
          title="When a block grows or moves into the next one, push the rest down"
          style={pill(pushMode())}
        >
          <Icon name="layers" size={12} color={pushMode() ? 'currentColor' : 'var(--text-secondary)'} />
          Push rest
        </button>
        <Show when={dayAlerts().all.length > 0}>
          <button
            data-testid="tl-alerts"
            onClick={() => void sendAlerts(dayAlerts().all, props.dates.length === 1 ? `clarity-${props.dates[0]}.ics` : 'clarity-alerts.ics')}
            title="Send these to-dos' alerts to iOS Calendar in one file"
            style={pill(dayAlerts().pending > 0)}
          >
            <Icon name="bell" size={12} color={dayAlerts().pending > 0 ? 'currentColor' : 'var(--green)'} />
            {dayAlerts().pending > 0 ? `Send ${dayAlerts().pending} alert${dayAlerts().pending === 1 ? '' : 's'}` : 'Alerts in Calendar'}
          </button>
        </Show>
        <Show when={lateTargets().length > 0}>
          <span style={{ 'font-size': 'calc(12px * var(--ts))', color: 'var(--text-tertiary)', 'margin-left': '4px' }}>Running late</span>
          <button data-testid="tl-late-15" onClick={() => runLate(15)} style={pill(false)}>+15m</button>
          <button data-testid="tl-late-30" onClick={() => runLate(30)} style={pill(false)}>+30m</button>
        </Show>
      </div>

      {/* A to-do picked from the drawer, waiting for a time. It floats, so
          the grid doesn't shift under the finger about to tap it. */}
      <Show when={armed() ? taskById().get(armed()!) : undefined}>
        {(t) => (
          <Portal>
          <div data-tl-nodrag data-testid="tl-armed" class="tl-armed-bar">
            <Icon name="clock" size={14} />
            <span style={{ flex: '1', 'min-width': '0', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' }}>
              Tap a time for “{t().title || 'New To-Do'}”
            </span>
            <button
              class="pressable"
              onClick={() => setArmed(null)}
              style={{ padding: '4px 10px', 'border-radius': '999px', background: 'var(--bg-card)', color: 'var(--text)', 'font-weight': 'var(--fw-600)' }}
            >
              Cancel
            </button>
          </div>
          </Portal>
        )}
      </Show>

      {/* Day headers */}
      <Show when={props.headers}>
        <div data-tl-nodrag style={{
          display: 'flex', 'padding-left': `${GUTTER}px`, 'border-bottom': '1px solid var(--separator)',
        }}>
          <For each={props.dates}>
            {(d) => (
              <button
                data-testid="tl-day-header"
                onClick={() => props.onHeaderTap?.(d)}
                style={{
                  flex: '1', 'min-width': '0', padding: '6px 0', 'font-size': multi() && props.dates.length > 3 ? 'calc(12px * var(--ts))' : 'calc(14px * var(--ts))',
                  'font-weight': d === today() ? 'var(--fw-700)' : 'var(--fw-500)',
                  color: d === today() ? 'var(--blue)' : 'var(--text-secondary)',
                  overflow: 'hidden', 'white-space': 'nowrap', 'text-overflow': 'ellipsis',
                }}
              >
                {dayLabel(d)}
              </button>
            )}
          </For>
        </div>
      </Show>

      {/* All-day row: all-day events and deadlines */}
      <Show when={hasAllDay()}>
        <div style={{ display: 'flex', 'padding-left': `${GUTTER}px`, 'border-bottom': '1px solid var(--separator)' }}>
          <For each={props.dates}>
            {(d) => (
              <div data-testid="tl-allday" style={{ flex: '1', 'min-width': '0', display: 'flex', 'flex-direction': 'column', gap: '2px', padding: '4px 2px' }}>
                <For each={allDay(d).events}>
                  {(e) => (
                    <div data-tl-nodrag onClick={() => setSheetEvent(e.id)} style={{ ...allDayChip(calendarColor(e.calendarUrl)), cursor: 'pointer' }}>
                      {e.title}
                    </div>
                  )}
                </For>
                <For each={allDay(d).spans}>
                  {(t) => (
                    <div
                      data-tl-nodrag
                      data-testid="tl-span"
                      onClick={() => setSheetTask(t.id)}
                      title={`Due ${t.deadline}`}
                      style={{ ...allDayChip('var(--blue)'), cursor: 'pointer', opacity: '0.8' }}
                    >
                      ↦ {t.title}
                    </div>
                  )}
                </For>
                <For each={allDay(d).deadlines}>
                  {(t) => (
                    <div
                      data-tl-nodrag
                      data-testid="tl-deadline"
                      onClick={() => setSheetTask(t.id)}
                      style={{ ...allDayChip('var(--red)'), cursor: 'pointer' }}
                    >
                      ⚑ {t.title}{parseHHMM(t.deadlineTime) !== null ? ` · ${formatClock(parseHHMM(t.deadlineTime)!)}` : ''}
                    </div>
                  )}
                </For>
              </div>
            )}
          </For>
        </div>
      </Show>

      </div>

      {/* The hour grid */}
      <div ref={gridEl} style={{ position: 'relative', height: `${GRID_PX}px`, display: 'flex', 'padding-left': `${GUTTER}px`, 'margin-top': '8px' }}>
        <For each={Array.from({ length: 24 }, (_, h) => h)}>
          {(h) => (
            <div style={{
              position: 'absolute', left: '0', width: `${GUTTER - 6}px`, top: `${h * HOUR_PX - 7}px`,
              'text-align': 'right', 'font-size': 'calc(11px * var(--ts))', color: 'var(--text-tertiary)', 'font-variant-numeric': 'tabular-nums',
              'pointer-events': 'none',
            }}>
              {h === 0 ? '' : formatClock(h * 60)}
            </div>
          )}
        </For>
        <For each={props.dates}>
          {(date) => (
            <div
              data-tl-col={date}
              data-testid="tl-col"
              style={{
                position: 'relative', flex: '1', 'min-width': '0', height: '100%',
                'border-left': '1px solid var(--separator)',
                background: `repeating-linear-gradient(to bottom, var(--separator) 0 1px, transparent 1px ${HOUR_PX}px)`,
                'touch-action': 'pan-y',
                cursor: 'cell',
              }}
            >
              {/* Past hours of today are dimmed */}
              <Show when={date === today()}>
                <div style={{
                  position: 'absolute', left: '0', right: '0', top: '0', height: `${nowMin() * PX_PER_MIN}px`,
                  background: 'color-mix(in srgb, var(--text) 3%, transparent)', 'pointer-events': 'none',
                }} />
              </Show>
              <Show when={date < today()}>
                <div style={{ position: 'absolute', inset: '0', background: 'color-mix(in srgb, var(--text) 3%, transparent)', 'pointer-events': 'none' }} />
              </Show>

              {/* Keyed by block, not by object: a drag re-lays the day out on
                  every move, and the element under the finger must survive */}
              <Key each={placedFor(date)} by={(p) => p.block.key}>
                {(p) => (
                  <BlockView
                    block={p().block}
                    col={p().col}
                    cols={p().cols}
                    narrow={props.dates.length > 3}
                    selected={selected() === p().block.key}
                    dragging={drag()?.kind === 'edit' && (drag() as { key: string }).key === p().block.key}
                    task={p().block.kind === 'task' ? taskById().get(p().block.refId) : undefined}
                    color={p().block.kind === 'event' ? calendarColor(eventById().get(p().block.refId)?.calendarUrl ?? '') : undefined}
                  />
                )}
              </Key>

              {/* A to-do from the drawer hovering here, or just dropped */}
              <Show when={traySpan(drag(), landing(), date)}>
                {(p) => (
                  <div data-testid="tl-ghost" class="tl-drop" style={{
                    position: 'absolute', left: '2px', right: '2px', top: '0', translate: `0 ${p().span.startMin * PX_PER_MIN}px`,
                    height: `${Math.max(18, (p().span.endMin - p().span.startMin) * PX_PER_MIN - 2)}px`,
                    'border-radius': '6px', 'border-left': '3px solid var(--blue)',
                    background: 'color-mix(in srgb, var(--blue) 22%, var(--bg-card))',
                    'box-shadow': p().landed ? 'none' : 'var(--shadow-drag)',
                    'font-size': 'calc(12px * var(--ts))', color: 'var(--text)', padding: '3px 6px',
                    'pointer-events': 'none', 'z-index': '4', overflow: 'hidden',
                  }}>
                    <div style={{ 'font-weight': 'var(--fw-600)', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' }}>{p().title}</div>
                    <div style={{ 'font-size': 'calc(11px * var(--ts))', color: 'var(--blue)', 'font-weight': 'var(--fw-600)', 'font-variant-numeric': 'tabular-nums' }}>
                      {formatRange(p().span.startMin, p().span.endMin)}
                    </div>
                  </div>
                )}
              </Show>

              {/* New block being drawn */}
              <Show when={ghostSpan(drag(), date)}>
                {(span) => (
                  <div data-testid="tl-ghost" style={{
                    position: 'absolute', left: '2px', right: '2px', top: `${span().startMin * PX_PER_MIN}px`,
                    height: `${Math.max(16, (span().endMin - span().startMin) * PX_PER_MIN - 2)}px`,
                    'border-radius': '6px', border: '2px dashed var(--blue)',
                    background: 'color-mix(in srgb, var(--blue) 10%, transparent)',
                    'font-size': 'calc(12px * var(--ts))', 'font-weight': 'var(--fw-600)', color: 'var(--blue)', padding: '2px 6px',
                    'pointer-events': 'none', 'z-index': '3',
                  }}>
                    {formatRange(span().startMin, span().endMin)}
                  </div>
                )}
              </Show>

              <Show when={date === today()}>
                <div data-testid="tl-now" style={{
                  position: 'absolute', left: '-4px', right: '0', top: `${nowMin() * PX_PER_MIN - 1}px`, height: '2px',
                  background: 'var(--red)', 'pointer-events': 'none', 'z-index': '2',
                }}>
                  <div style={{ position: 'absolute', left: '-1px', top: '-3px', width: '8px', height: '8px', 'border-radius': '50%', background: 'var(--red)' }} />
                </div>
              </Show>
            </div>
          )}
        </For>
      </div>

      {/* The card under the finger while a drawer to-do is carried */}
      <Show when={drag()?.kind === 'tray' ? (drag() as { title: string }).title : null}>
        {(title) => (
          <Portal>
            <div ref={(el) => { ghostEl = el; moveGhost(); }} class="tl-ghost" data-testid="tl-carry">
              <span class="tl-ghost-inner">{title()}</span>
            </div>
          </Portal>
        )}
      </Show>

      {/* Unscheduled drawer */}
      <Portal>
        <div
          class="tl-drawer-backdrop"
          onClick={closeDrawer}
          style={{
            opacity: drawerOpen() && !drawerTucked() ? '1' : '0',
            'pointer-events': drawerOpen() && !drawerTucked() ? 'auto' : 'none',
          }}
        />
        <div
          class="tl-drawer"
          classList={{ 'tl-drawer-open': drawerOpen() && !drawerTucked() }}
          data-testid="tl-tray"
          role="dialog"
          aria-label="Unscheduled to-dos"
          aria-hidden={!drawerOpen()}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onContextMenu={(e) => e.preventDefault()}
        >
          <div class="tl-drawer-grip" ref={drawerGrip}><div /></div>
          <div class="tl-drawer-head" ref={drawerGrip}>
            <span style={{ 'font-size': 'calc(18px * var(--ts))', 'font-weight': 'var(--fw-700)' }}>Unscheduled</span>
            <span style={{ 'font-size': 'calc(13px * var(--ts))', color: 'var(--text-tertiary)', flex: '1' }}>
              {trayFiltered().length === trayTasks().length ? trayTasks().length : `${trayFiltered().length} of ${trayTasks().length}`}
            </span>
            <button
              class="pressable"
              aria-label="Close"
              onClick={closeDrawer}
              style={{ padding: '6px', 'border-radius': '50%', background: 'var(--bg-inset)', color: 'var(--text-secondary)', display: 'flex' }}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
          <label class="tl-drawer-search">
            <Icon name="search" size={16} />
            <input
              ref={(el) => (searchEl = el)}
              data-testid="tl-tray-search"
              type="search"
              placeholder="Search unscheduled"
              enterkeyhint="search"
              value={query()}
              onInput={(e) => setQuery(e.currentTarget.value)}
            />
            <Show when={query()}>
              <button aria-label="Clear search" onClick={() => { setQuery(''); searchEl?.focus(); }} style={{ display: 'flex', color: 'var(--text-tertiary)' }}>
                <Icon name="close" size={14} />
              </button>
            </Show>
          </label>
          <div style={{ 'font-size': 'calc(12px * var(--ts))', color: 'var(--text-tertiary)', padding: '0 20px 4px', flex: 'none' }}>
            Hold and drag onto the grid, or tap and then tap a time
          </div>
          <div class="tl-drawer-list">
            <For each={trayGroups()}>
              {(g) => (
                <>
                  <div class="tl-drawer-group">{g.label} · {g.tasks.length}</div>
                  <For each={g.tasks}>
                    {(t) => (
                      <div
                        data-tl-chip={t.id}
                        data-testid="tl-chip"
                        role="button"
                        aria-pressed={armed() === t.id}
                        class="tl-item"
                        classList={{
                          'tl-item-pressing': pressing() === t.id,
                          'tl-item-lifted': drag()?.kind === 'tray' && (drag() as { taskId: string }).taskId === t.id,
                          'tl-item-armed': armed() === t.id,
                        }}
                        onClick={() => {
                          if (suppressClick) return;
                          haptic('tick');
                          setArmed(t.id);
                          closeDrawer();
                        }}
                      >
                        <Show when={isMit(t, today())} fallback={<span style={{ width: '10px', height: '10px', 'border-radius': '50%', border: '1.5px solid var(--check-border)', flex: 'none' }} />}>
                          <Icon name="star" size={12} color="var(--yellow-deep)" />
                        </Show>
                        <span class="tl-item-title">{t.title || 'New To-Do'}</span>
                        <span class="tl-item-len">{taskDuration(t)}m</span>
                        <Show when={suggestionFor(t)}>
                          {(sg) => (
                            <button
                              data-tl-nodrag
                              data-testid="tl-suggest"
                              class="pressable"
                              title={sg().basis}
                              aria-label={`Schedule at ${formatClock(sg().start)}. ${sg().basis}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                haptic('tick');
                                closeDrawer();
                                void place(t.id, sg().date, sg().start);
                              }}
                              style={{
                                display: 'flex', 'align-items': 'center', gap: '3px', padding: '3px 8px', 'border-radius': '999px',
                                background: 'rgba(182, 120, 224, 0.14)', color: 'var(--purple)', flex: 'none',
                                'font-size': 'calc(12px * var(--ts))', 'font-weight': 'var(--fw-600)', 'font-variant-numeric': 'tabular-nums',
                              }}
                            >
                              <Icon name="sparkle" size={11} color="var(--purple)" />
                              {formatClock(sg().start)}
                            </button>
                          )}
                        </Show>
                        <span class="tl-item-grip"><Icon name="grip" size={14} /></span>
                      </div>
                    )}
                  </For>
                </>
              )}
            </For>
            <Show when={trayFiltered().length === 0}>
              <div style={{ 'text-align': 'center', padding: '28px 0', color: 'var(--text-tertiary)', 'font-size': 'calc(14px * var(--ts))' }}>
                {query() ? `Nothing matches “${query()}”` : 'Everything has a time'}
              </div>
            </Show>
          </div>
        </div>
      </Portal>

      <Show when={sheetEvent() ? eventById().get(sheetEvent()!) : undefined}>
        {(e) => <EventSheet event={e()} onClose={() => setSheetEvent(null)} />}
      </Show>

      <Show when={sheetTask() ? taskById().get(sheetTask()!) : undefined}>
        {(t) => (
          <Sheet onClose={() => setSheetTask(null)}>
            <div data-testid="tl-task-sheet" style={{ 'max-height': '78vh', 'overflow-y': 'auto', 'padding-bottom': '8px' }}>
              <TaskCard task={t()} inSheet onCollapse={() => setSheetTask(null)} />
            </div>
          </Sheet>
        )}
      </Show>
    </div>
  );
}

function ghostSpan(d: DragState | null, date: DateStr): Span | null {
  if (d?.kind === 'create' && d.date === date) return d.span;
  return null;
}

function traySpan(
  d: DragState | null,
  landing: { title: string; date: DateStr; span: Span } | null,
  date: DateStr,
): { title: string; span: Span; landed: boolean } | null {
  if (d?.kind === 'tray' && d.date === date && d.span) return { title: d.title, span: d.span, landed: false };
  if (!d && landing && landing.date === date) return { title: landing.title, span: landing.span, landed: true };
  return null;
}

function BlockView(props: {
  block: TimeBlock;
  col: number;
  cols: number;
  narrow: boolean;
  selected: boolean;
  dragging: boolean;
  task?: Task;
  /** Calendar colour for event blocks. */
  color?: string;
}): JSX.Element {
  const b = () => props.block;
  const height = () => Math.max(16, (b().endMin - b().startMin) * PX_PER_MIN - 2);
  const roomy = () => height() >= 34;
  const accent = () =>
    b().kind === 'event' ? (props.color ?? 'var(--text-tertiary)')
    : b().kind === 'sprint' ? 'var(--purple)'
    : props.task && isMit(props.task, currentDate()) ? 'var(--yellow-deep)'
    : 'var(--blue)';
  const handle = (edge: 'start' | 'end') => (
    <div
      data-tl-handle={edge}
      data-tl-key={b().key}
      data-testid={`tl-handle-${edge}`}
      style={{
        position: 'absolute', left: '0', right: '0', height: '14px', [edge === 'start' ? 'top' : 'bottom']: '-6px',
        cursor: 'ns-resize', 'touch-action': 'none', display: 'flex', 'justify-content': 'center', 'align-items': 'center',
        'z-index': '2',
      }}
    >
      <div style={{ width: '22px', height: '5px', 'border-radius': '3px', background: accent(), 'box-shadow': '0 0 0 2px var(--bg-card)' }} />
    </div>
  );
  return (
    <div
      data-tl-block={b().key}
      data-testid="tl-block"
      data-kind={b().kind}
      data-title={b().title}
      data-start-min={b().startMin}
      class="tl-block"
      classList={{ 'tl-block-dragging': props.dragging }}
      style={{
        position: 'absolute',
        // Placed with `translate`, not `top`: moving between snap steps then
        // glides on the compositor instead of re-laying the column out
        top: '0',
        translate: `0 ${b().startMin * PX_PER_MIN}px`,
        height: `${height()}px`,
        left: `calc(${(props.col / props.cols) * 100}% + 2px)`,
        width: `calc(${100 / props.cols}% - 4px)`,
        'border-radius': '6px',
        'border-left': `3px solid ${accent()}`,
        background: b().kind === 'event'
          ? `color-mix(in srgb, ${accent()} 10%, var(--bg-inset))`
          : `color-mix(in srgb, ${accent()} 16%, var(--bg-card))`,
        color: 'var(--text)',
        padding: roomy() ? '3px 6px' : '0 6px',
        'font-size': props.narrow ? 'calc(11px * var(--ts))' : 'calc(13px * var(--ts))',
        'line-height': 'calc(1.25 * var(--lh))',
        overflow: props.selected ? 'visible' : 'hidden',
        opacity: b().done ? '0.55' : '1',
        cursor: b().editable ? 'grab' : 'pointer',
        'touch-action': 'pan-y',
        'z-index': props.dragging || props.selected ? '3' : '1',
        'box-shadow': props.dragging ? 'var(--shadow-card)' : props.selected ? `0 0 0 2px ${accent()}` : 'none',
        display: 'flex',
        gap: '5px',
        'align-items': roomy() ? 'flex-start' : 'center',
      }}
    >
      <Show when={props.task && b().kind === 'task' && !props.narrow}>
        <div data-tl-nodrag data-testid="tl-check" style={{ 'flex-shrink': '0', 'margin-top': roomy() ? '1px' : '0', display: 'flex' }}>
          <Checkbox size={15} checked={b().done} onToggle={() => toggleComplete(props.task!)} />
        </div>
      </Show>
      <div style={{ 'min-width': '0', flex: '1', overflow: 'hidden' }}>
        <div style={{
          'font-weight': 'var(--fw-600)', overflow: 'hidden', 'text-overflow': 'ellipsis',
          'white-space': roomy() && !props.narrow ? 'normal' : 'nowrap',
          'text-decoration': b().done ? 'line-through' : 'none',
          display: '-webkit-box', '-webkit-line-clamp': roomy() ? '2' : '1', '-webkit-box-orient': 'vertical',
        }}>
          {b().title || 'New To-Do'}
        </div>
        <Show when={roomy() && !props.narrow}>
          <div style={{ 'font-size': 'calc(11px * var(--ts))', color: 'var(--text-secondary)', 'font-variant-numeric': 'tabular-nums', display: 'flex', 'align-items': 'center', gap: '4px' }}>
            {formatRange(b().startMin, b().endMin)}{b().running ? ' · now' : ''}
            <Show when={props.task && !b().done && effectiveAlerts(props.task, defaultAlert()).some((a) => a.anchor === 'start')}>
              <span data-testid="tl-bell" style={{ display: 'inline-flex', color: alertState(props.task!, defaultAlert()) === 'sent' ? 'var(--green)' : 'var(--text-tertiary)' }}>
                <Icon name="bell" size={10} />
              </span>
            </Show>
          </div>
        </Show>
      </div>
      <Show when={props.selected && b().editable}>
        {handle('start')}
        {handle('end')}
      </Show>
    </div>
  );
}

const pill = (active: boolean) => ({
  display: 'inline-flex', 'align-items': 'center', gap: '5px', padding: '4px 10px',
  'border-radius': '999px', 'font-size': 'calc(13px * var(--ts))', 'font-weight': 'var(--fw-600)',
  background: active ? 'var(--blue)' : 'var(--bg-inset)',
  color: active ? 'var(--text-invert)' : 'var(--text)',
}) as const;

const allDayChip = (color: string) => ({
  'font-size': 'calc(11px * var(--ts))', 'font-weight': 'var(--fw-600)', padding: '2px 6px', 'border-radius': '4px',
  background: `color-mix(in srgb, ${color} 14%, transparent)`, color: color === 'var(--text-tertiary)' ? 'var(--text-secondary)' : color,
  overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap',
}) as const;
