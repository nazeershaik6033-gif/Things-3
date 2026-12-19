import { createSignal, For, onCleanup, onMount, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { db } from '../../db/db';
import type { StickyColor } from '../../db/models';
import { createSticky } from '../../db/stickyMutations';
import { getSetting, setSetting } from '../../db/mutations';
import {
  fontRatio, freeWallSpot, isStickyColor, nextColor, randomTilt, STICKY_COLORS, STICKY_COLOR_LABEL,
  wallPxToX, wallXToPx,
} from '../../domain/stickies';
import { push } from '../../app/navigation';
import { haptic, motionLevel } from '../../app/motion';
import { showToast } from '../../app/focusState';
import { createKeyboardInset } from '../../ui/Sheet';
import { NoteMotion, wait } from './noteMotion';
import { StickyFace } from './StickyFace';

/** Hold the tab bar's + and a sticky note peels out of the button. Write on
 *  it, tap Stick it, and it flies off to your board. Tapping outside keeps
 *  what you wrote; an empty note shrinks back into the +. */
export function QuickSticky(props: {
  /** Where the + is on screen: the note grows out of it and returns to it. */
  origin: DOMRect;
  onClose: () => void;
  /** Hands the owner a way to focus the editor from its own gesture (iOS
   *  only opens the keyboard inside a user's tap). */
  focusRef?: (focus: () => void) => void;
}): JSX.Element {
  let el!: HTMLDivElement;
  let ta!: HTMLTextAreaElement;
  let motion!: NoteMotion;
  const [text, setText] = createSignal('');
  const [color, setColor] = createSignal<StickyColor>('yellow');
  const [on, setOn] = createSignal(false);
  const [rect, setRect] = createSignal({ x: 0, y: 0, w: 300, h: 280 });
  const keyboard = createKeyboardInset();
  let closing = false;

  const target = () => {
    const vw = window.innerWidth;
    const w = Math.min(vw - 48, 340);
    const vh = (window.visualViewport?.height ?? window.innerHeight);
    const h = Math.max(170, Math.min(w * 0.92, vh - 190));
    // Sit high, so the keyboard never covers it
    const top = Math.max(60, Math.min((vh - h) / 2 - 50, 140));
    return { x: (vw - w) / 2, y: top, w, h, rot: -1.2, scale: 1 };
  };

  const fromButton = () => {
    const o = props.origin;
    const s = 30;
    return { x: o.left + o.width / 2 - s / 2, y: o.top + o.height / 2 - s / 2, w: s, h: s, rot: -24, scale: 0.6 };
  };

  onMount(() => {
    motion = new NoteMotion(el);
    void getSetting<StickyColor>('stickyPadColor', 'yellow').then((c) => isStickyColor(c) && setColor(c));
    const t = target();
    setRect(t);
    if (motionLevel() === 'off') {
      motion.set(t);
    } else {
      motion.set(fromButton());
      motion.to(t, { spring: motionLevel() === 'rich' ? { stiffness: 300, damping: 20 } : { stiffness: 400, damping: 40 } });
    }
    requestAnimationFrame(() => setOn(true));
    props.focusRef?.(() => ta.focus({ preventScroll: true }));
    // With a mouse there's no keyboard to wait for: focus straight away
    if (matchMedia('(pointer: fine)').matches) ta.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') void dismiss();
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void save();
    };
    window.addEventListener('keydown', onKey);
    onCleanup(() => {
      window.removeEventListener('keydown', onKey);
      motion.stop();
    });
  });

  const shrinkBack = async () => {
    setOn(false);
    ta.blur();
    if (motionLevel() !== 'off') {
      motion.to(fromButton(), { spring: { stiffness: 360, damping: 30 } });
      el.style.opacity = '0';
      await wait(240);
    }
    props.onClose();
  };

  const save = async () => {
    if (closing) return;
    const body = text();
    if (!body.trim()) return shrinkBack();
    closing = true;
    haptic('success');
    ta.blur();
    // Find it a free spot on the wall, as the pad would
    const W = window.innerWidth;
    const S = W < 480 ? 142 : 170;
    const open = await db.stickyNotes.where('status').equals('open').toArray();
    const spot = freeWallSpot(open.map((n) => ({ x: wallXToPx(n.x, W, S), y: n.y, w: S, h: S })), S, W, 0, window.innerHeight - 140);
    const c = color();
    void setSetting('stickyPadColor', nextColor(c));
    await createSticky({ text: body, color: c, x: wallPxToX(spot.x, W, S), y: spot.y, rot: randomTilt(), touchedAt: Date.now() });
    setOn(false);
    if (motionLevel() !== 'off') {
      // Off it goes, toward the Sticky Notes row when it's on screen
      const row = document.querySelector<HTMLElement>('[data-testid="home-stickies"]');
      const r = row?.getBoundingClientRect();
      const dest = r && r.bottom > 0 && r.top < window.innerHeight
        ? { x: r.left + 18, y: r.top + r.height / 2 - 15 }
        : { x: W / 2 - 15, y: -60 };
      motion.to({ x: dest.x, y: dest.y, w: 30, h: 30, rot: 18, scale: 0.7 }, { spring: { stiffness: 200, damping: 24 } });
      setTimeout(() => (el.style.opacity = '0'), 200);
      await wait(380);
    }
    showToast('Stuck to your board', 3200, { label: 'Open', run: () => push({ name: 'stickies' }) });
    props.onClose();
  };

  const dismiss = () => (text().trim() ? save() : shrinkBack());

  const barTop = () => rect().y + rect().h + 18;

  return (
    <Portal>
      <div class="quick-sticky-veil" data-on={on() ? 'true' : 'false'} onClick={() => void dismiss()} data-testid="quick-sticky-veil" />
      <div ref={el} class="sticky quick-sticky" data-color={color()} data-testid="quick-sticky">
        <StickyFace
          note={{ text: text(), pinned: false, remindAt: null, remindedAt: null }}
          editing
          editor={() => (
            <textarea
              ref={ta}
              class="sticky-editor"
              data-testid="quick-sticky-editor"
              placeholder="Jot it down…"
              style={{ '--ratio': String(fontRatio(text())) }}
              onInput={(e) => setText(e.currentTarget.value)}
            />
          )}
        />
      </div>
      <div
        class="quick-sticky-bar"
        style={{ top: keyboard() > 0 ? undefined : `${barTop()}px`, bottom: keyboard() > 0 ? `${keyboard() + 12}px` : undefined }}
      >
        <For each={STICKY_COLORS}>
          {(c) => (
            <button
              class="sticky-swatch"
              data-color={c}
              aria-label={STICKY_COLOR_LABEL[c]}
              aria-pressed={color() === c}
              onClick={() => {
                haptic('tick');
                setColor(c);
                ta.focus({ preventScroll: true });
              }}
            />
          )}
        </For>
        <button class="quick-sticky-save pressable" data-testid="quick-sticky-save" onClick={() => void save()}>
          Stick it
        </button>
      </div>
    </Portal>
  );
}
