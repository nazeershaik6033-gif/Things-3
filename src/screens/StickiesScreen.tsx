import {
  batch, createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack, type JSX,
} from 'solid-js';
import { Key } from '@solid-primitives/keyed';
import { db } from '../db/db';
import { createLiveQuery } from '../db/liveQuery';
import type { StickyColor, StickyNote } from '../db/models';
import { keyAtIndex, keyAtStart, sortByOrderKey } from '../db/ordering';
import {
  completeSticky, deleteSticky, insertSticky, newSticky, stickyToTodo, updateSticky,
} from '../db/stickyMutations';
import { getSetting, setSetting } from '../db/mutations';
import {
  fontRatio, freeWallSpot, isStickyColor, isStickyLayout, masonry, nextColor, randomTilt, STICKY_COLORS,
  STICKY_COLOR_LABEL, stickyTitle, toggleChecklist, toggleLine, wallPxToX, wallXToPx, type Rect, type StickyLayout,
} from '../domain/stickies';
import { back } from '../app/navigation';
import { haptic, motionLevel } from '../app/motion';
import { undoable } from '../app/undo';
import { release, tryClaim } from '../gestures/arbiter';
import { rubberband } from '../gestures/springs';
import { Icon } from '../ui/Icon';
import { createKeyboardInset } from '../ui/Sheet';
import { StickyFace } from '../components/sticky/StickyFace';
import { NoteMotion, noteSpring, wait, type NoteRect } from '../components/sticky/noteMotion';
import { DonePileSheet, RemindSheet } from '../components/sticky/StickySheets';

/** The sticky notes board.
 *
 *  Three layouts of the same notes — a free Wall, a tidy masonry Grid and a
 *  swipeable Stack — and switching between them flies every note from where
 *  it is to where it goes. New notes tear off a pad. A finished note peels off
 *  into the Done pile, or folds into a to-do. Tapping a note lifts it to the
 *  middle of the screen to write on, then puts it back.
 *
 *  Motion: each note owns a NoteMotion (springs for x, y, size, tilt, scale
 *  and curl). This component only decides where notes should be and aims the
 *  springs; any motion can be interrupted by the next. */

const LAYOUT_LABEL: Record<StickyLayout, string> = { wall: 'Wall', grid: 'Grid', stack: 'Stack' };
type DockTarget = 'today' | 'inbox' | 'done';

export function StickiesScreen(props: { focus?: string }): JSX.Element {
  const dbNotes = createLiveQuery(
    () => db.stickyNotes.where('status').equals('open').toArray(),
    null as StickyNote[] | null,
  );
  const doneCount = createLiveQuery(() => db.stickyNotes.where('status').equals('done').count(), 0);

  // Notes made on screen before their write lands, and edits not yet read
  // back: both keep the board from flickering while IndexedDB catches up.
  const [local, setLocal] = createSignal<StickyNote[]>([]);
  const [patches, setPatches] = createSignal<Record<string, { p: Partial<StickyNote>; at: number }>>({});

  const notes = createMemo<StickyNote[]>(() => {
    const fromDb = dbNotes() ?? [];
    const ids = new Set(fromDb.map((n) => n.id));
    const ps = patches();
    const merged = fromDb.map((n) => {
      const patch = ps[n.id];
      return patch && n.modifiedAt < patch.at ? { ...n, ...patch.p } : n;
    });
    for (const n of local()) if (!ids.has(n.id)) merged.push(n);
    return sortByOrderKey(merged);
  });

  const [layout, setLayoutSig] = createSignal<StickyLayout>('wall');
  const [padColor, setPadColor] = createSignal<StickyColor>('yellow');
  const [focusId, setFocusId] = createSignal<string | null>(null);
  const [draft, setDraft] = createSignal('');
  const [dock, setDock] = createSignal(false);
  const [dockHot, setDockHot] = createSignal<DockTarget | null>(null);
  const [stackIndex, setStackIndex] = createSignal(0);
  const [pileOpen, setPileOpen] = createSignal(false);
  const [remindFor, setRemindFor] = createSignal<string | null>(null);
  const [todoMenu, setTodoMenu] = createSignal(false);
  const [toolsLeaving, setToolsLeaving] = createSignal(false);
  const [boardHeight, setBoardHeight] = createSignal(0);
  const [ready, setReady] = createSignal(false);
  const keyboard = createKeyboardInset();

  const focused = createMemo(() => notes().find((n) => n.id === focusId()) ?? null);
  /** The note the tools panel shows: the open one, or the one just closed
   *  while the panel slides away. */
  let lastFocused: StickyNote | null = null;
  const toolsNote = createMemo(() => {
    const f = focused();
    if (f) {
      lastFocused = f;
      return f;
    }
    return toolsLeaving() ? lastFocused : null;
  });

  let scrollEl!: HTMLDivElement;
  let boardEl!: HTMLDivElement;
  let pileEl!: HTMLButtonElement;
  let padEl!: HTMLDivElement;
  let padTopEl!: HTMLDivElement;
  let measureEl!: HTMLDivElement;
  let segEl!: HTMLDivElement;
  let segPill!: HTMLDivElement;

  const handles = new Map<string, NoteMotion>();
  /** Writes of notes made on screen; later writes to them wait for these. */
  const inserting = new Map<string, Promise<void>>();
  const afterInsert = (id: string, fn: () => Promise<void>) => {
    const pending = inserting.get(id);
    return pending ? pending.then(fn) : fn();
  };
  const editors = new Map<string, HTMLTextAreaElement>();
  /** Notes animating out (peeled, folded, deleted): layout leaves them be. */
  const leaving = new Set<string>();
  /** The note under the finger: layout leaves it be too. */
  let dragId: string | null = null;
  /** Grid order while a note is dragged over it. */
  let previewOrder: string[] | null = null;

  // ───────────────────────────────────────────────── measurements ────

  const W = () => scrollEl?.clientWidth || window.innerWidth;
  const viewH = () => scrollEl?.clientHeight || window.innerHeight - 60;
  const wallSize = () => (W() < 480 ? 142 : 170);
  const gridCols = () => (W() < 560 ? 2 : W() < 900 ? 3 : 4);
  const GRID_PAD = 14;
  const GRID_GAP = 12;
  const colWidth = () => (W() - GRID_PAD * 2 - GRID_GAP * (gridCols() - 1)) / gridCols();

  const stackGeom = () => {
    const w = Math.min(W() - 56, 400);
    const h = Math.max(200, Math.min(w * 1.06, viewH() - 170));
    return { w, h, cx: (W() - w) / 2, cy: Math.max(20, (viewH() - h) / 2 - 36) };
  };

  /** How tall a note's writing runs at a given width. Since text size is a
   *  fraction of width, one measurement per text holds at every size. */
  const ratioCache = new Map<string, number>();
  const heightRatio = (text: string): number => {
    const hit = ratioCache.get(text);
    if (hit !== undefined) return hit;
    const body = measureEl.firstElementChild as HTMLElement;
    body.style.setProperty('--ratio', String(fontRatio(text)));
    body.textContent = text || ' ';
    const r = body.scrollHeight / 200;
    if (ratioCache.size > 400) ratioCache.clear();
    ratioCache.set(text, r);
    return r;
  };

  const gridHeight = (n: StickyNote, w: number) =>
    Math.max(w * 0.78, Math.min(w * 1.7, w * heightRatio(n.text) + w * 0.1));

  /** Board coordinates of a point on screen. */
  const toBoard = (clientX: number, clientY: number) => {
    const r = boardEl.getBoundingClientRect();
    return { x: clientX - r.left, y: clientY - r.top };
  };

  const focusRect = (): NoteRect => {
    const w = Math.min(W() - 40, 380);
    const vv = window.visualViewport;
    const visible = (vv?.height ?? window.innerHeight) - (scrollEl.getBoundingClientRect().top);
    const tools = 150;
    const h = Math.max(150, Math.min(w * 0.98, visible - tools - 30));
    return { x: (W() - w) / 2, y: scrollEl.scrollTop + 16, w, h, rot: 0, scale: 1 };
  };

  // ───────────────────────────────────────────────────── layouts ────

  const orderFor = (list: StickyNote[]) => {
    if (!previewOrder) return list;
    const byId = new Map(list.map((n) => [n.id, n]));
    const out = previewOrder.map((id) => byId.get(id)).filter((n): n is StickyNote => !!n);
    for (const n of list) if (!previewOrder.includes(n.id)) out.push(n);
    return out;
  };

  /** Where every note should be in the current layout. */
  const targets = (): { rects: Map<string, NoteRect & { z: number; hidden?: boolean }>; height: number } => {
    const list = notes();
    const rects = new Map<string, NoteRect & { z: number; hidden?: boolean }>();
    const L = layout();
    if (L === 'wall') {
      const S = wallSize();
      const byTouch = [...list].sort((a, b) => a.touchedAt - b.touchedAt);
      let maxY = 0;
      byTouch.forEach((n, i) => {
        const x = wallXToPx(n.x, W(), S);
        rects.set(n.id, { x, y: n.y, w: S, h: S, rot: n.rot, scale: 1, z: i + 1 });
        maxY = Math.max(maxY, n.y + S);
      });
      return { rects, height: Math.max(viewH(), maxY + 150) };
    }
    if (L === 'grid') {
      const ordered = orderFor(list);
      const cw = colWidth();
      const { rects: rs, height } = masonry(ordered.map((n) => gridHeight(n, cw)), gridCols(), cw, GRID_GAP);
      ordered.forEach((n, i) => {
        const r = rs[i]!;
        // A whisper of tilt keeps the grid feeling like paper, not tiles
        const tilt = Math.max(-1.2, Math.min(1.2, n.rot * 0.35));
        rects.set(n.id, { x: r.x + GRID_PAD, y: r.y + GRID_PAD, w: r.w, h: r.h, rot: tilt, scale: 1, z: i + 1 });
      });
      return { rects, height: Math.max(viewH(), height + GRID_PAD + 130) };
    }
    // Stack
    const { w, h, cx, cy } = stackGeom();
    const cur = Math.min(stackIndex(), Math.max(0, list.length - 1));
    list.forEach((n, i) => {
      const k = i - cur;
      const tilt = Math.max(-2.5, Math.min(2.5, n.rot));
      if (k < 0) {
        rects.set(n.id, { x: -w - 60, y: cy + 10, w, h, rot: -14, scale: 0.92, z: 1, hidden: true });
      } else {
        const depth = Math.min(k, 3);
        rects.set(n.id, {
          x: cx,
          y: cy + depth * 13,
          w,
          h,
          rot: k === 0 ? tilt * 0.3 : tilt * (0.6 + depth * 0.25),
          scale: 1 - depth * 0.05,
          z: 500 - k,
          hidden: k > 3,
        });
      }
    });
    return { rects, height: viewH() };
  };

  let firstLayout = true;
  /** Aim every note at its place. `stagger` cascades a layout switch. */
  const layoutAll = (opts: { stagger?: boolean } = {}) => {
    if (!boardEl) return;
    const { rects, height } = targets();
    setBoardHeight(height);
    const rich = motionLevel() !== 'off';
    const entering = firstLayout;
    firstLayout = false;
    let i = 0;
    for (const n of notes()) {
      const h = handles.get(n.id);
      const r = rects.get(n.id);
      if (!h || !r) continue;
      h.el.dataset.layout = layout();
      if (n.id === dragId || n.id === focusId() || leaving.has(n.id)) continue;
      h.el.style.zIndex = String(r.z);
      h.el.style.opacity = r.hidden ? '0' : '1';
      h.el.style.pointerEvents = r.hidden ? 'none' : '';
      if (!h.placed) {
        // First sight of a note: it drops onto the board with a soft landing
        if (rich) {
          h.set({ ...r, y: r.y - 18, scale: 0.86, rot: r.rot * 2 });
          h.el.style.opacity = '0';
          const el = h.el;
          const delay = entering ? Math.min(i, 14) * 28 : 0;
          setTimeout(() => {
            el.style.opacity = r.hidden ? '0' : '1';
            h.to(r);
          }, delay + 16);
        } else {
          h.set(r);
        }
      } else {
        h.to(r, { delay: opts.stagger && rich ? Math.min(i, 12) * 22 : 0 });
      }
      i++;
    }
  };

  // Re-layout whenever the notes or the layout change
  createEffect(on([notes, layout, stackIndex], () => {
    if (!ready()) return;
    queueMicrotask(() => layoutAll());
  }));

  const setLayout = (L: StickyLayout) => {
    if (L === layout()) return;
    haptic('select');
    closeFocus();
    batch(() => {
      setLayoutSig(L);
      if (L === 'stack') setStackIndex(0);
    });
    void setSetting('stickyLayout', L);
    if (L === 'stack') scrollEl.scrollTop = 0;
    placePill();
    queueMicrotask(() => layoutAll({ stagger: true }));
  };

  const placePill = () => {
    const btn = segEl?.querySelector<HTMLElement>(`[data-layout="${layout()}"]`);
    if (!btn) return;
    segPill.style.width = `${btn.offsetWidth}px`;
    segPill.style.transform = `translateX(${btn.offsetLeft}px)`;
  };

  // ────────────────────────────────────────────────────── writes ────

  /** Change a note now on screen and in the database. */
  const patch = (id: string, p: Partial<StickyNote>) => {
    const at = Date.now();
    setPatches((all) => ({ ...all, [id]: { p: { ...(all[id]?.p ?? {}), ...p }, at } }));
    if (local().some((n) => n.id === id)) setLocal((l) => l.map((n) => (n.id === id ? { ...n, ...p } : n)));
    void afterInsert(id, () => updateSticky(id, p));
  };

  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const flushDraft = () => {
    clearTimeout(saveTimer);
    const id = focusId();
    const n = focused();
    if (id && n && draft() !== n.text) patch(id, { text: draft() });
  };

  // ──────────────────────────────────────────────── focus (write) ────

  const openNote = (id: string, opts: { keyboard?: boolean; from?: NoteRect } = {}) => {
    const h = handles.get(id);
    const n = notes().find((x) => x.id === id);
    if (!h || !n) return;
    if (focusId() && focusId() !== id) closeFocus();
    haptic('select');
    if (opts.from) h.set(opts.from);
    batch(() => {
      setDraft(n.text);
      setFocusId(id);
      setTodoMenu(false);
      setToolsLeaving(false);
    });
    h.el.classList.add('focused');
    h.el.classList.remove('lifted');
    h.el.style.opacity = '1';
    h.el.style.pointerEvents = '';
    h.to(focusRect(), { spring: motionLevel() === 'off' ? null : (motionLevel() === 'rich' ? { stiffness: 300, damping: 24 } : noteSpring()) });
    if (opts.keyboard !== false) {
      // Same tap as the user's: focus now, or iOS won't open the keyboard
      const ed = editors.get(id);
      ed?.focus({ preventScroll: true });
      if (ed) ed.selectionStart = ed.selectionEnd = ed.value.length;
    }
  };

  const closeFocus = (opts: { then?: 'keep' | 'away' } = {}) => {
    const id = focusId();
    if (!id) return;
    flushDraft();
    const text = draft();
    const h = handles.get(id);
    editors.get(id)?.blur();
    setToolsLeaving(true);
    batch(() => {
      setFocusId(null);
      setTodoMenu(false);
    });
    if (!h) return;
    if (opts.then === 'away') return; // the caller animates it off
    if (!text.trim()) {
      // An empty note just evaporates
      leaving.add(id);
      h.el.style.opacity = '0';
      h.to({ ...h.rect, scale: 0.5, rot: h.rect.rot - 12 });
      setTimeout(() => {
        setLocal((l) => l.filter((n) => n.id !== id));
        void afterInsert(id, () => deleteSticky(id));
        leaving.delete(id);
      }, 240);
      return;
    }
    const el = h.el;
    setTimeout(() => {
      if (focusId() !== id) el.classList.remove('focused');
    }, 520);
    layoutAll();
  };

  // Follow the keyboard while writing
  createEffect(on(keyboard, () => {
    const id = focusId();
    if (!id) return;
    handles.get(id)?.to(focusRect());
  }, { defer: true }));

  // ─────────────────────────────────────────── leaving animations ────

  const pileCenter = () => {
    const r = pileEl.getBoundingClientRect();
    return toBoard(r.left + r.width / 2, r.top + r.height / 2);
  };

  const bumpPile = () => {
    if (motionLevel() === 'off') return;
    pileEl.animate(
      [{ transform: 'scale(1)' }, { transform: 'scale(1.28) rotate(-6deg)' }, { transform: 'scale(1)' }],
      { duration: 420, easing: 'cubic-bezier(0.2, 1.4, 0.4, 1)' },
    );
  };

  /** The corner curls, the note peels off and flutters into the Done pile. */
  const peelAway = async (id: string, velocity?: { x: number; y: number }) => {
    const h = handles.get(id);
    if (!h) return;
    if (focusId() === id) closeFocus({ then: 'away' });
    leaving.add(id);
    haptic('success');
    const level = motionLevel();
    if (level !== 'off') {
      const r = h.rect;
      h.el.classList.remove('lifted');
      h.el.style.zIndex = '700';
      h.peel.tune({ stiffness: 220, damping: 22 });
      h.peel.to(r.w * 0.5);
      h.to({ ...r, rot: r.rot + 5, scale: 1.04, y: r.y - 8 }, { spring: { stiffness: 300, damping: 26 } });
      await wait(level === 'rich' ? 260 : 140);
      const c = pileCenter();
      const sign = (velocity?.x ?? 1) >= 0 ? 1 : -1;
      h.to(
        { x: c.x - r.w / 2, y: c.y - r.h / 2, w: r.w, h: r.h, rot: r.rot + 38 * sign, scale: 0.1 },
        { spring: { stiffness: 170, damping: 22 }, velocity },
      );
      setTimeout(() => (h.el.style.opacity = '0'), 260);
      await wait(level === 'rich' ? 430 : 260);
    }
    bumpPile();
    await undoable('Done', () => completeSticky(id), 'Peeled off · in the Done pile');
    leaving.delete(id);
  };

  /** The note folds flat into a to-do row and drops away to its list. */
  const foldToTodo = async (id: string, where: 'inbox' | 'today') => {
    const h = handles.get(id);
    if (!h) return;
    if (focusId() === id) closeFocus({ then: 'away' });
    leaving.add(id);
    haptic('success');
    const level = motionLevel();
    if (level !== 'off') {
      const r = h.rect;
      const w = Math.min(W() - 40, 340);
      h.el.style.zIndex = '700';
      h.el.classList.remove('lifted');
      h.el.classList.add('as-row');
      h.to({ x: (W() - w) / 2, y: r.y + r.h / 2 - 24, w, h: 48, rot: 0, scale: 1 }, { spring: { stiffness: 380, damping: 30 } });
      await wait(level === 'rich' ? 380 : 220);
      h.to(
        { x: (W() - w) / 2, y: scrollEl.scrollTop + viewH() + 30, w, h: 48, rot: 0, scale: 0.86 },
        { spring: { stiffness: 220, damping: 26 } },
      );
      setTimeout(() => (h.el.style.opacity = '0'), 140);
      await wait(level === 'rich' ? 300 : 180);
    }
    await undoable('Make to-do', () => stickyToTodo(id, where), where === 'today' ? 'Added to Today' : 'Added to Inbox');
    leaving.delete(id);
  };

  const removeNote = async (id: string) => {
    const h = handles.get(id);
    if (!h) return;
    if (focusId() === id) closeFocus({ then: 'away' });
    leaving.add(id);
    if (motionLevel() !== 'off') {
      const r = h.rect;
      h.to({ ...r, scale: 0.3, rot: r.rot + 25, y: r.y + 40 }, { spring: { stiffness: 260, damping: 24 } });
      h.el.style.opacity = '0';
      await wait(240);
    }
    await undoable('Delete note', () => deleteSticky(id), 'Note deleted');
    leaving.delete(id);
  };

  const dockAction = (id: string, target: DockTarget, velocity?: { x: number; y: number }) => {
    if (target === 'done') void peelAway(id, velocity);
    else void foldToTodo(id, target);
  };

  // ────────────────────────────────────────────────────── drag ────

  const dockTargets = (): { id: DockTarget; x: number; y: number }[] =>
    [...document.querySelectorAll<HTMLElement>('[data-dock]')].map((el) => {
      const r = el.getBoundingClientRect();
      return { id: el.dataset.dock as DockTarget, x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });

  const hotTarget = (clientX: number, clientY: number): DockTarget | null => {
    let best: DockTarget | null = null;
    let bestD = 64;
    for (const t of dockTargets()) {
      const d = Math.hypot(t.x - clientX, t.y - clientY);
      if (d < bestD) {
        bestD = d;
        best = t.id;
      }
    }
    return best;
  };

  /** Scroll while a note is held near the top or bottom edge. */
  let autoScrollRaf = 0;
  let lastPointer = { x: 0, y: 0 };
  let onAutoScroll: (() => void) | null = null;
  const autoScroll = () => {
    autoScrollRaf = 0;
    if (!dragId || layout() === 'stack') return;
    const r = scrollEl.getBoundingClientRect();
    const edge = 70;
    let v = 0;
    if (lastPointer.y > r.bottom - edge && !dockHot()) v = ((lastPointer.y - (r.bottom - edge)) / edge) * 14;
    else if (lastPointer.y < r.top + edge) v = -((r.top + edge - lastPointer.y) / edge) * 14;
    if (v !== 0) {
      const before = scrollEl.scrollTop;
      if (v > 0) setBoardHeight((h) => Math.max(h, scrollEl.scrollTop + viewH() + 60));
      scrollEl.scrollTop += v;
      if (scrollEl.scrollTop !== before) onAutoScroll?.();
    }
    autoScrollRaf = requestAnimationFrame(autoScroll);
  };

  /** Pointer handling for one note: tap to write, drag to move (wall),
   *  hold and drag to reorder (grid), swipe through (stack). */
  const attachGestures = (id: string, el: HTMLElement) => {
    let pid: number | null = null;
    let sx = 0;
    let sy = 0;
    let started = false;
    let holdTimer: ReturnType<typeof setTimeout> | undefined;
    let suppressClick = false;
    let offX = 0;
    let offY = 0;
    let mode: StickyLayout = 'wall';
    const samples: { t: number; x: number; y: number }[] = [];

    const velocity = () => {
      const now = performance.now();
      const recent = samples.filter((s) => now - s.t < 90);
      if (recent.length < 2) return { x: 0, y: 0 };
      const a = recent[0]!;
      const b = recent[recent.length - 1]!;
      const dt = (b.t - a.t) / 1000;
      return dt > 0 ? { x: (b.x - a.x) / dt, y: (b.y - a.y) / dt } : { x: 0, y: 0 };
    };

    const blockScroll = (e: TouchEvent) => {
      if (started && e.cancelable) e.preventDefault();
    };

    const lift = (e: PointerEvent) => {
      if (!tryClaim('sticky')) return false;
      const h = handles.get(id)!;
      started = true;
      dragId = id;
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        /* pointer already gone */
      }
      document.addEventListener('touchmove', blockScroll, { passive: false });
      haptic('select');
      const p = toBoard(e.clientX, e.clientY);
      offX = p.x - h.x.value;
      offY = p.y - h.y.value;
      if (mode !== 'stack') {
        el.classList.add('lifted');
        el.style.zIndex = '800';
        h.scale.tune(noteSpring('lift') ?? {});
        h.rot.tune(noteSpring('lift') ?? {});
        if (motionLevel() === 'off') {
          h.scale.set(1.06);
          h.rot.set(0);
        } else {
          h.scale.to(1.06);
          h.rot.to(0);
        }
        setDock(true);
        if (mode === 'grid') previewOrder = notes().map((n) => n.id);
        onAutoScroll = () => follow(lastPointer.x, lastPointer.y);
        autoScrollRaf ||= requestAnimationFrame(autoScroll);
      }
      return true;
    };

    const follow = (clientX: number, clientY: number) => {
      const h = handles.get(id);
      if (!h) return;
      const p = toBoard(clientX, clientY);
      h.x.set(p.x - offX);
      h.y.set(p.y - offY);
      const hot = hotTarget(clientX, clientY);
      if (hot !== dockHot()) {
        if (hot) haptic('tick');
        setDockHot(hot);
        const s = hot ? 0.62 : 1.06;
        if (motionLevel() === 'off') h.scale.set(s);
        else h.scale.to(s);
      }
      if (mode === 'grid' && !hot) reorderPreview(p.x, p.y);
    };

    const reorderPreview = (px: number, py: number) => {
      if (!previewOrder) return;
      const { rects } = targets();
      let best: string | null = null;
      let bestD = Infinity;
      for (const [nid, r] of rects) {
        if (nid === id) continue;
        const d = Math.hypot(r.x + r.w / 2 - px, r.y + r.h / 2 - py);
        if (d < bestD) {
          bestD = d;
          best = nid;
        }
      }
      if (!best) return;
      const r = rects.get(best)!;
      const others = previewOrder.filter((x) => x !== id);
      let at = others.indexOf(best);
      if (py > r.y + r.h / 2 || (Math.abs(py - (r.y + r.h / 2)) < r.h * 0.2 && px > r.x + r.w / 2)) at += 1;
      const next = [...others.slice(0, at), id, ...others.slice(at)];
      if (next.join() !== previewOrder.join()) {
        previewOrder = next;
        haptic('tick');
        layoutAll();
      }
    };

    const end = (e: PointerEvent | null) => {
      clearTimeout(holdTimer);
      document.removeEventListener('touchmove', blockScroll);
      const was = started;
      started = false;
      pid = null;
      if (!was) return;
      suppressClick = true;
      setTimeout(() => (suppressClick = false), 0);
      release('sticky');
      cancelAnimationFrame(autoScrollRaf);
      autoScrollRaf = 0;
      onAutoScroll = null;
      const h = handles.get(id);
      const v = velocity();
      const hot = dockHot();
      batch(() => {
        setDock(false);
        setDockHot(null);
      });
      el.classList.remove('lifted');
      dragId = null;
      if (!h) return;

      if (mode === 'stack') {
        endStackSwipe(h, e, v);
        return;
      }
      if (hot) {
        previewOrder = null;
        dockAction(id, hot, v);
        return;
      }
      if (mode === 'wall') {
        const S = wallSize();
        const glide = motionLevel() === 'off' ? 0 : 0.07;
        const x = Math.max(8, Math.min(W() - S - 8, h.x.value + v.x * glide));
        const y = Math.max(8, h.y.value + v.y * glide);
        const rot = randomTilt();
        h.el.style.zIndex = String(notes().length + 1);
        h.to({ x, y, w: S, h: S, rot, scale: 1 }, { velocity: { x: v.x * 0.4, y: v.y * 0.4 } });
        patch(id, { x: wallPxToX(x, W(), S), y, rot, touchedAt: Date.now() });
        return;
      }
      // Grid: commit the new order
      const order = previewOrder ?? [];
      previewOrder = null;
      const others = notes().filter((n) => n.id !== id);
      const at = order.filter((x) => x !== id).length === others.length ? order.indexOf(id) : -1;
      if (at >= 0) {
        const sortedOthers = order.filter((x) => x !== id).map((x) => others.find((n) => n.id === x)!);
        const key = keyAtIndex(sortedOthers, at);
        const n = notes().find((x) => x.id === id);
        if (n && key !== n.orderKey) patch(id, { orderKey: key });
      }
      layoutAll();
    };

    // ── Stack: swipe left/right to page, up to peel ──
    const moveStack = (dx: number, dy: number) => {
      const h = handles.get(id)!;
      const { rects } = targets();
      const base = rects.get(id)!;
      const list = notes();
      const i = list.findIndex((n) => n.id === id);
      const atEdge = (dx > 0 && i === 0) || (dx < 0 && i === list.length - 1);
      const x = atEdge ? rubberband(dx, 220) : dx;
      const y = dy < 0 ? dy : rubberband(dy, 160);
      h.x.set(base.x + x);
      h.y.set(base.y + y);
      h.rot.set(base.rot + x * 0.06);
      // A swipe up starts to lift the corner, as a hint
      h.peel.set(dy < -20 ? Math.min(base.w * 0.25, (-dy - 20) * 0.35) : 0);
      h.paint();
    };

    const endStackSwipe = (h: NoteMotion, _e: PointerEvent | null, v: { x: number; y: number }) => {
      const { rects } = targets();
      const base = rects.get(id)!;
      const dx = h.x.value - base.x;
      const dy = h.y.value - base.y;
      const list = notes();
      const i = list.findIndex((n) => n.id === id);
      h.peel.to(0);
      if (dy < -viewH() * 0.16 || (v.y < -700 && Math.abs(v.y) > Math.abs(v.x))) {
        void peelAway(id, v);
        return;
      }
      const far = Math.abs(dx) > W() * 0.26 || Math.abs(v.x) > 650;
      if (far && dx < 0 && i < list.length - 1) {
        haptic('tick');
        setStackIndex(i + 1);
        h.to({ ...rects.get(id)!, x: -base.w - 60, rot: -14, scale: 0.92 }, { velocity: { x: v.x } });
        h.el.style.opacity = '0';
        return;
      }
      if (far && dx > 0 && i > 0) {
        haptic('tick');
        setStackIndex(i - 1);
        return;
      }
      h.to(base, { velocity: { x: v.x, y: v.y } });
    };

    const onDown = (e: PointerEvent) => {
      if (pid !== null || !e.isPrimary || focusId() === id) return;
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      if ((e.target as HTMLElement).closest('.sticky-box')) return;
      mode = layout();
      if (mode === 'stack') {
        const cur = notes()[Math.min(stackIndex(), notes().length - 1)];
        if (cur?.id !== id) return;
      }
      pid = e.pointerId;
      sx = e.clientX;
      sy = e.clientY;
      started = false;
      samples.length = 0;
      samples.push({ t: performance.now(), x: e.clientX, y: e.clientY });
      if (mode === 'grid' && e.pointerType !== 'mouse') {
        // Touch in the grid: hold to lift, so a plain swipe still scrolls
        holdTimer = setTimeout(() => {
          if (pid === null) return;
          if (lift(e)) follow(e.clientX, e.clientY);
        }, 300);
      }
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== pid) return;
      samples.push({ t: performance.now(), x: e.clientX, y: e.clientY });
      if (samples.length > 14) samples.shift();
      lastPointer = { x: e.clientX, y: e.clientY };
      const dx = e.clientX - sx;
      const dy = e.clientY - sy;
      if (!started) {
        const dist = Math.hypot(dx, dy);
        if (mode === 'grid' && e.pointerType !== 'mouse') {
          if (dist > 9) {
            clearTimeout(holdTimer);
            pid = null; // it's a scroll
          }
          return;
        }
        if (dist < 5) return;
        if (!lift(e)) {
          pid = null;
          return;
        }
      }
      if (mode === 'stack') moveStack(dx, dy);
      else follow(e.clientX, e.clientY);
    };

    const onUp = (e: PointerEvent) => {
      if (e.pointerId !== pid) return;
      end(e);
      pid = null;
    };
    const onCancel = (e: PointerEvent) => {
      if (e.pointerId !== pid) return;
      end(null);
      pid = null;
    };
    const onClick = (e: MouseEvent) => {
      if (suppressClick || focusId() === id) return;
      if ((e.target as HTMLElement).closest('.sticky-box')) return;
      if (layout() === 'stack') {
        const cur = notes()[Math.min(stackIndex(), notes().length - 1)];
        if (cur && cur.id !== id) {
          // Tapping a card peeking from behind brings it forward
          setStackIndex(notes().findIndex((n) => n.id === id));
          return;
        }
      }
      openNote(id);
    };

    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onCancel);
    el.addEventListener('click', onClick);
    onCleanup(() => {
      clearTimeout(holdTimer);
      document.removeEventListener('touchmove', blockScroll);
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onCancel);
      el.removeEventListener('click', onClick);
      if (dragId === id) {
        dragId = null;
        release('sticky');
      }
    });
  };

  // ─────────────────────────────────────────────────────── the pad ────

  const padRect = (): NoteRect => {
    const r = padTopEl.getBoundingClientRect();
    const p = toBoard(r.left, r.top);
    return { x: p.x, y: p.y, w: r.width, h: r.height, rot: -4, scale: 1 };
  };

  /** Make a note on screen, then in the database. */
  const spawn = (partial: Partial<StickyNote>): StickyNote => {
    const color = padColor();
    const list = notes();
    const L = layout();
    let x = 0.5;
    let y = 16;
    if (L === 'wall') {
      const S = wallSize();
      const rects: Rect[] = list.map((n) => ({ x: wallXToPx(n.x, W(), S), y: n.y, w: S, h: S }));
      const spot = freeWallSpot(rects, S, W(), scrollEl.scrollTop, viewH());
      x = wallPxToX(spot.x, W(), S);
      y = spot.y;
    }
    const n = newSticky({
      color,
      x,
      y,
      rot: randomTilt(),
      orderKey: L === 'stack' ? keyAtIndex(list, Math.min(stackIndex(), list.length)) : keyAtStart(list),
      touchedAt: Date.now(),
      ...partial,
    });
    const next = nextColor(color);
    setPadColor(next);
    void setSetting('stickyPadColor', next);
    setLocal((l) => [...l, n]);
    const write = insertSticky(n).finally(() => inserting.delete(n.id));
    inserting.set(n.id, write);
    return n;
  };

  /** The top sheet tears off: a little lift-and-twist on the pad. */
  const tearPad = () => {
    if (motionLevel() === 'off') return;
    padTopEl.animate(
      [
        { transform: 'rotate(0) translate(0,0)', opacity: 1 },
        { transform: 'rotate(-14deg) translate(-6px,-10px)', opacity: 1, offset: 0.45 },
        { transform: 'rotate(-6deg) translate(0,-2px) scale(0.92)', opacity: 0, offset: 0.46 },
        { transform: 'rotate(0) translate(0,0) scale(1)', opacity: 1 },
      ],
      { duration: 420, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)' },
    );
  };

  const newFromPad = () => {
    if (focusId()) closeFocus();
    tearPad();
    const from = padRect();
    const n = spawn({});
    // The note is on the board now: start it on the pad, fly it up to write
    const h = handles.get(n.id);
    if (!h) return;
    h.set(from);
    h.el.style.opacity = '1';
    openNote(n.id, { from });
  };

  // Drag a sheet off the pad to put it exactly where you want
  const padGestures = () => {
    let pid: number | null = null;
    let sx = 0;
    let sy = 0;
    let noteId: string | null = null;
    let dragging = false;
    let suppress = false;
    const [pressed, setPressed] = createSignal(false);
    createEffect(() => (padEl.dataset.pressed = String(pressed())));

    const onDown = (e: PointerEvent) => {
      if (!e.isPrimary || pid !== null) return;
      pid = e.pointerId;
      sx = e.clientX;
      sy = e.clientY;
      dragging = false;
      setPressed(true);
      try {
        padEl.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== pid) return;
      lastPointer = { x: e.clientX, y: e.clientY };
      if (!dragging) {
        if (Math.hypot(e.clientX - sx, e.clientY - sy) < 8 || layout() === 'stack') return;
        if (!tryClaim('sticky')) return;
        dragging = true;
        if (focusId()) closeFocus();
        tearPad();
        const from = padRect();
        const n = spawn({});
        noteId = n.id;
        dragId = n.id;
        const h = handles.get(n.id);
        if (h) {
          h.set(from);
          h.el.style.opacity = '1';
          h.el.style.zIndex = '800';
          h.el.classList.add('lifted');
          const S = layout() === 'wall' ? wallSize() : colWidth();
          h.w.to(S);
          h.h.to(S);
          h.scale.to(1.06);
          h.rot.to(0);
        }
        if (layout() === 'grid') previewOrder = notes().map((x) => x.id);
        onAutoScroll = () => followPad(lastPointer.x, lastPointer.y);
        autoScrollRaf ||= requestAnimationFrame(autoScroll);
      }
      followPad(e.clientX, e.clientY);
    };
    const followPad = (cx: number, cy: number) => {
      const h = noteId ? handles.get(noteId) : null;
      if (!h) return;
      const p = toBoard(cx, cy);
      const S = h.w.target;
      h.x.set(p.x - S / 2);
      h.y.set(p.y - S * 0.25);
      if (layout() === 'grid' && previewOrder && noteId) {
        const { rects } = targets();
        let best: string | null = null;
        let bestD = Infinity;
        for (const [nid, r] of rects) {
          if (nid === noteId) continue;
          const d = Math.hypot(r.x + r.w / 2 - p.x, r.y + r.h / 2 - p.y);
          if (d < bestD) {
            bestD = d;
            best = nid;
          }
        }
        if (best) {
          const r = rects.get(best)!;
          const others = previewOrder.filter((x) => x !== noteId);
          let at = others.indexOf(best);
          if (p.y > r.y + r.h / 2) at += 1;
          const next = [...others.slice(0, at), noteId, ...others.slice(at)];
          if (next.join() !== previewOrder.join()) {
            previewOrder = next;
            layoutAll();
          }
        }
      }
    };
    const onUp = (e: PointerEvent) => {
      if (e.pointerId !== pid) return;
      pid = null;
      setPressed(false);
      if (!dragging) return;
      suppress = true;
      setTimeout(() => (suppress = false), 0);
      release('sticky');
      cancelAnimationFrame(autoScrollRaf);
      autoScrollRaf = 0;
      onAutoScroll = null;
      const id = noteId!;
      noteId = null;
      dragId = null;
      const h = handles.get(id);
      if (!h) return;
      h.el.classList.remove('lifted');
      if (layout() === 'wall') {
        const S = wallSize();
        const x = Math.max(8, Math.min(W() - S - 8, h.x.value));
        const y = Math.max(8, h.y.value);
        patch(id, { x: wallPxToX(x, W(), S), y });
        h.to({ x, y, w: S, h: S, rot: h.rot.value, scale: 1 });
      } else if (previewOrder) {
        const order = previewOrder;
        previewOrder = null;
        const others = order.filter((x) => x !== id).map((x) => notes().find((n) => n.id === x)!).filter(Boolean);
        patch(id, { orderKey: keyAtIndex(others, order.indexOf(id)) });
      }
      // Its place is saved where you let go; lift it up to write on now, in
      // this same gesture so the keyboard opens. Closing puts it back there.
      openNote(id);
    };
    const onCancel = (e: PointerEvent) => {
      if (e.pointerId !== pid) return;
      pid = null;
      setPressed(false);
      if (dragging) {
        release('sticky');
        dragging = false;
        dragId = null;
        layoutAll();
      }
    };
    const onClick = () => {
      if (suppress) return;
      newFromPad();
    };
    padEl.addEventListener('pointerdown', onDown);
    padEl.addEventListener('pointermove', onMove);
    padEl.addEventListener('pointerup', onUp);
    padEl.addEventListener('pointercancel', onCancel);
    padEl.addEventListener('click', onClick);
    onCleanup(() => {
      padEl.removeEventListener('pointerdown', onDown);
      padEl.removeEventListener('pointermove', onMove);
      padEl.removeEventListener('pointerup', onUp);
      padEl.removeEventListener('pointercancel', onCancel);
      padEl.removeEventListener('click', onClick);
    });
  };

  // ──────────────────────────────────────────────────── lifecycle ────

  onMount(() => {
    padGestures();
    void Promise.all([
      getSetting<StickyLayout>('stickyLayout', 'wall'),
      getSetting<StickyColor>('stickyPadColor', 'yellow'),
    ]).then(([L, c]) => {
      batch(() => {
        if (isStickyLayout(L)) setLayoutSig(L);
        if (isStickyColor(c)) setPadColor(c);
      });
      requestAnimationFrame(placePill);
    });

    const onResize = () => {
      ratioCache.clear();
      layoutAll();
      placePill();
    };
    window.addEventListener('resize', onResize);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && focusId()) closeFocus();
    };
    window.addEventListener('keydown', onKey);
    // Leaving the app (switching away, locking the phone) saves the note
    // being written right away rather than when the timer gets to it
    const onHide = () => {
      if (document.visibilityState === 'hidden') flushDraft();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', flushDraft);
    onCleanup(() => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', flushDraft);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKey);
      const open = focusId();
      if (open && !draft().trim()) void afterInsert(open, () => deleteSticky(open));
      else flushDraft();
      for (const h of handles.values()) h.stop();
    });
  });

  // First layout once the notes have loaded
  createEffect(on(dbNotes, (list) => {
    if (list === null || ready()) return;
    setReady(true);
    requestAnimationFrame(() => {
      placePill();
      layoutAll();
      if (props.focus) {
        const id = props.focus;
        setTimeout(() => {
          if (notes().some((n) => n.id === id)) {
            if (layout() === 'stack') setStackIndex(notes().findIndex((n) => n.id === id));
            openNote(id, { keyboard: false });
          }
        }, 380);
      }
    });
  }));

  // Drop finished patches once the database has caught up
  createEffect(on(dbNotes, (list) => {
    if (!list) return;
    const ps = untrack(patches);
    const stale = list.filter((n) => ps[n.id] && n.modifiedAt >= ps[n.id]!.at).map((n) => n.id);
    if (stale.length) {
      setPatches((all) => {
        const next = { ...all };
        for (const id of stale) delete next[id];
        return next;
      });
    }
    const ids = new Set(list.map((n) => n.id));
    if (untrack(local).some((n) => ids.has(n.id))) setLocal((l) => l.filter((n) => !ids.has(n.id)));
  }));

  // Keep the stack index inside the deck
  createEffect(() => {
    const max = Math.max(0, notes().length - 1);
    if (stackIndex() > max) setStackIndex(max);
  });

  // ────────────────────────────────────────────────────── render ────

  const NoteView = (p: { note: () => StickyNote }) => {
    let el!: HTMLDivElement;
    const id = untrack(() => p.note().id);
    const isFocused = () => focusId() === id;
    onMount(() => {
      const motion = new NoteMotion(el);
      handles.set(id, motion);
      attachGestures(id, el);
      onCleanup(() => {
        motion.stop();
        handles.delete(id);
        editors.delete(id);
      });
    });
    return (
      <div
        ref={el}
        class="sticky"
        data-color={p.note().color}
        data-testid="sticky-note"
        data-id={id}
        role="button"
        aria-label={stickyTitle(p.note().text) || 'Empty note'}
        style={{ opacity: '0' }}
      >
        <StickyFace
          note={isFocused() ? { ...p.note(), text: draft() } : p.note()}
          placeholder="Empty"
          onToggleLine={(i) => {
            haptic('tick');
            patch(id, { text: toggleLine(p.note().text, i) });
          }}
          editing={isFocused()}
          editor={() => (
            <textarea
              ref={(ta) => editors.set(id, ta)}
              class="sticky-editor"
              data-testid="sticky-editor"
              placeholder="Write something…"
              value={untrack(draft)}
              style={{ '--ratio': String(fontRatio(draft())) }}
              onInput={(e) => {
                setDraft(e.currentTarget.value);
                clearTimeout(saveTimer);
                saveTimer = setTimeout(flushDraft, 400);
              }}
            />
          )}
        />
      </div>
    );
  };

  const stackPos = () => Math.min(stackIndex(), Math.max(0, notes().length - 1));

  return (
    <>
      <header class="sticky-header">
        <button
          onClick={() => {
            closeFocus();
            back();
          }}
          aria-label="Back"
          data-testid="back-button"
          style={{ display: 'flex', 'align-items': 'center', color: 'var(--blue)', padding: '8px 6px' }}
        >
          <Icon name="chevron-left" size={20} />
        </button>
        <div style={{ flex: '1', display: 'flex', 'justify-content': 'center' }}>
          <div ref={segEl} class="sticky-seg" role="group" aria-label="Layout">
            <div ref={segPill} class="sticky-seg-pill" aria-hidden="true" />
            <For each={['wall', 'grid', 'stack'] as StickyLayout[]}>
              {(L) => (
                <button
                  data-layout={L}
                  data-testid={`sticky-layout-${L}`}
                  aria-pressed={layout() === L}
                  onClick={() => setLayout(L)}
                >
                  {LAYOUT_LABEL[L]}
                </button>
              )}
            </For>
          </div>
        </div>
        <button
          ref={pileEl}
          class="sticky-pile pressable"
          data-testid="sticky-pile"
          aria-label={`Done pile, ${doneCount()} notes`}
          onClick={() => {
            closeFocus();
            setPileOpen(true);
          }}
        >
          <span class="sticky-pile-paper" />
          <span class="sticky-pile-paper" />
          <span class="sticky-pile-paper"><Icon name="check" size={12} /></span>
          <Show when={doneCount() > 0}>
            <span class="sticky-pile-count" data-testid="sticky-pile-count">{doneCount()}</span>
          </Show>
        </button>
      </header>

      <div ref={scrollEl} class="sticky-scroll" data-layout={layout()} data-testid="sticky-scroll">
        <div ref={boardEl} class="sticky-board" data-testid="sticky-board" style={{ height: `${boardHeight()}px` }}>
          <Key each={notes()} by={(n) => n.id}>
            {(n) => <NoteView note={n} />}
          </Key>
          <Show when={layout() === 'stack' && notes().length > 1}>
            <div class="sticky-dots" style={{ top: `${stackGeom().cy + stackGeom().h + 64}px` }}>
              <Show when={notes().length <= 12} fallback={<span>{stackPos() + 1} / {notes().length}</span>}>
                <For each={notes()}>{(_n, i) => <i data-on={i() === stackPos()} />}</For>
              </Show>
            </div>
          </Show>
        </div>
      </div>

      {/* Off-screen copy for measuring text height */}
      <div ref={measureEl} class="sticky-measure sticky" style={{ '--w': '200px', width: '200px' }} aria-hidden="true">
        <div class="sticky-body" />
      </div>

      <Show when={ready() && notes().length === 0 && !focusId()}>
        <div class="sticky-hint" data-testid="sticky-empty">
          Tap the pad for a new note, or drag one off it
          <svg width="46" height="26" viewBox="0 0 46 26" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
            <path d="M2 4c10 14 24 18 38 16" />
            <path d="M34 14l7 6-8 3" />
          </svg>
        </div>
      </Show>

      <div
        ref={padEl}
        class="sticky-pad"
        data-testid="sticky-pad"
        role="button"
        aria-label="New sticky note"
        style={{ display: focusId() ? 'none' : undefined }}
      >
        <div class="sticky-pad-sheet" data-color={nextColor(nextColor(padColor()))} />
        <div class="sticky-pad-sheet" data-color={nextColor(padColor())} />
        <div ref={padTopEl} class="sticky-pad-sheet sticky-pad-top" data-color={padColor()}>
          <Icon name="plus" size={22} />
        </div>
      </div>

      <Show when={dock()}>
        <div class="sticky-dock" data-testid="sticky-dock">
          {([
            ['today', 'star', 'Today', 'var(--yellow-deep)'],
            ['inbox', 'inbox', 'Inbox', 'var(--blue)'],
            ['done', 'check', 'Done', 'var(--green)'],
          ] as const).map(([target, icon, label, color]) => (
            <div class="sticky-dock-target" data-dock={target} data-hot={dockHot() === target} style={{ '--dock-color': color }}>
              <span><Icon name={icon} size={22} /></span>
              {label}
            </div>
          ))}
        </div>
      </Show>

      <div
        class="sticky-veil"
        data-on={focusId() ? 'true' : 'false'}
        style={{ 'pointer-events': focusId() ? 'auto' : 'none' }}
        onClick={() => closeFocus()}
        data-testid="sticky-veil"
      />

      <Show when={toolsNote()}>
        {(n) => (
          <div
            class="sticky-tools"
            classList={{ leaving: toolsLeaving() && !focusId() }}
            data-testid="sticky-tools"
            style={{
              bottom: `calc(${keyboard()}px + 12px + ${keyboard() > 0 ? '0px' : 'var(--safe-bottom)'})`,
              'pointer-events': focusId() ? 'auto' : 'none',
            }}
            onAnimationEnd={(e) => {
              if (e.target === e.currentTarget && toolsLeaving() && !focusId()) setToolsLeaving(false);
            }}
          >
            <div class="sticky-swatches">
              <For each={STICKY_COLORS}>
                {(c) => (
                  <button
                    class="sticky-swatch"
                    data-color={c}
                    data-testid={`sticky-color-${c}`}
                    aria-label={STICKY_COLOR_LABEL[c]}
                    aria-pressed={n().color === c}
                    onClick={() => {
                      haptic('tick');
                      patch(n().id, { color: c });
                    }}
                  />
                )}
              </For>
            </div>
            <div class="sticky-actions">
              <button
                class="sticky-action"
                data-testid="sticky-checklist"
                onClick={() => {
                  const next = toggleChecklist(draft());
                  setDraft(next);
                  const ed = editors.get(n().id);
                  if (ed) {
                    ed.value = next;
                    ed.focus({ preventScroll: true });
                  }
                  patch(n().id, { text: next });
                }}
              >
                <Icon name="checklist" size={20} />
                Checklist
              </button>
              <button
                class="sticky-action"
                data-testid="sticky-pin-toggle"
                aria-pressed={n().pinned}
                onClick={() => {
                  haptic('select');
                  patch(n().id, { pinned: !n().pinned });
                }}
              >
                <Icon name="pin" size={20} />
                {n().pinned ? 'Pinned' : 'Pin'}
              </button>
              <button
                class="sticky-action"
                data-testid="sticky-remind"
                aria-pressed={n().remindAt !== null}
                onClick={() => {
                  flushDraft();
                  setRemindFor(n().id);
                }}
              >
                <Icon name="bell" size={20} />
                Remind
              </button>
              <div style={{ position: 'relative', flex: '1', display: 'flex' }}>
                <button class="sticky-action" data-testid="sticky-todo" onClick={() => setTodoMenu((o) => !o)}>
                  <Icon name="send" size={20} />
                  To-do
                </button>
                <Show when={todoMenu()}>
                  <div class="sticky-popover" style={{ left: '50%', 'margin-left': '-85px' }} data-testid="sticky-todo-menu">
                    <button data-testid="sticky-todo-today" onClick={() => { flushDraft(); void foldToTodo(n().id, 'today'); }}>
                      <Icon name="star" size={18} color="var(--yellow-deep)" />
                      Add to Today
                    </button>
                    <button data-testid="sticky-todo-inbox" onClick={() => { flushDraft(); void foldToTodo(n().id, 'inbox'); }}>
                      <Icon name="inbox" size={18} color="var(--blue)" />
                      Add to Inbox
                    </button>
                  </div>
                </Show>
              </div>
              <button class="sticky-action" data-tone="green" data-testid="sticky-done" onClick={() => { flushDraft(); void peelAway(n().id); }}>
                <Icon name="check" size={20} />
                Done
              </button>
              <button class="sticky-action" data-tone="red" data-testid="sticky-delete" onClick={() => void removeNote(n().id)}>
                <Icon name="trash" size={20} />
                Delete
              </button>
            </div>
          </div>
        )}
      </Show>

      <Show when={pileOpen()}>
        <DonePileSheet onClose={() => setPileOpen(false)} />
      </Show>
      <Show when={remindFor() ? notes().find((n) => n.id === remindFor()) : null}>
        {(n) => <RemindSheet note={n()} onClose={() => setRemindFor(null)} />}
      </Show>
    </>
  );
}
