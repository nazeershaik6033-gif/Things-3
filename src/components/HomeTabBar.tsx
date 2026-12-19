import { createEffect, createSignal, For, on, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { Icon } from '../ui/Icon';
import { haptic } from '../app/motion';
import { tabLabel, type HomeCategory } from '../domain/homeLayout';

/** The floating tab bar at the bottom of Home: one tab per category with the
 *  + button in the middle. A highlight glides to the selected tab (with a
 *  little squash-and-stretch on the "rich" motion level) and the selected icon
 *  pops. All of it is CSS (base.css → "Floating tab bar"), keyed off
 *  <html data-motion>.
 *
 *  The +: a tap makes a new to-do. Press and hold and a sticky note peels
 *  out of it instead; the + spins into × while that note is open. */
export function HomeTabBar(props: {
  categories: HomeCategory[];
  selected: string;
  onSelect: (id: string) => void;
  /** A sticky note is open from the +. */
  addOpen: boolean;
  /** Tap: a new to-do. */
  onAdd: () => void;
  /** Hold: a sticky note, growing out of the button at `rect`. */
  onHold: (rect: DOMRect) => void;
  /** The finger lifted after a hold: a real user gesture, so the note's
   *  editor can take focus and the keyboard opens. */
  onHoldRelease?: () => void;
}): JSX.Element {
  let barEl!: HTMLDivElement;
  let glideEl!: HTMLDivElement;
  let plusEl!: HTMLButtonElement;
  const [ready, setReady] = createSignal(false);

  const leftCount = () => Math.ceil(props.categories.length / 2);
  const left = () => props.categories.slice(0, leftCount());
  const right = () => props.categories.slice(leftCount());
  const tabWidth = () => (props.categories.length >= 5 ? 52 : 58);

  /** Slide the highlight under the selected tab. Measured from the DOM, so it
   *  stays right whatever the number of tabs or their order. */
  const place = () => {
    const tab = barEl.querySelector<HTMLElement>(`[data-tab="${CSS.escape(props.selected)}"]`);
    if (!tab) return;
    glideEl.style.transform = `translate3d(${tab.offsetLeft}px, 0, 0)`;
  };

  onMount(() => {
    // First placement without the glide, so the pill doesn't fly in from 0
    glideEl.style.transition = 'none';
    place();
    void glideEl.offsetWidth;
    glideEl.style.transition = '';
    setReady(true);
  });
  createEffect(on(() => [props.selected, props.categories.map((c) => c.id).join()], place, { defer: true }));

  // Tap vs. hold on the +
  onMount(() => {
    const HOLD_MS = 380;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let held = false;
    let pid: number | null = null;
    let sx = 0;
    let sy = 0;
    const down = (e: PointerEvent) => {
      if (!e.isPrimary || props.addOpen) return;
      pid = e.pointerId;
      sx = e.clientX;
      sy = e.clientY;
      held = false;
      timer = setTimeout(() => {
        held = true;
        haptic('select');
        // The note's backdrop is about to cover the button: keep the release
        // coming here, so it can focus the note's editor
        try {
          plusEl.setPointerCapture(e.pointerId);
        } catch {
          /* pointer already gone */
        }
        props.onHold(plusEl.getBoundingClientRect());
      }, HOLD_MS);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pid || held) return;
      if (Math.hypot(e.clientX - sx, e.clientY - sy) > 10) {
        clearTimeout(timer);
        pid = null;
      }
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== pid) return;
      clearTimeout(timer);
      pid = null;
      if (held) props.onHoldRelease?.();
    };
    const cancel = () => {
      clearTimeout(timer);
      pid = null;
    };
    const click = (e: MouseEvent) => {
      // The click that ends a hold belongs to the sticky note, not a to-do
      if (held) {
        held = false;
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    // Long-press on iOS would otherwise pop the callout menu
    const menu = (e: Event) => e.preventDefault();
    plusEl.addEventListener('pointerdown', down);
    plusEl.addEventListener('pointermove', move);
    plusEl.addEventListener('pointerup', up);
    plusEl.addEventListener('pointercancel', cancel);
    plusEl.addEventListener('click', click, true);
    plusEl.addEventListener('contextmenu', menu);
    onCleanup(() => {
      clearTimeout(timer);
      plusEl.removeEventListener('pointerdown', down);
      plusEl.removeEventListener('pointermove', move);
      plusEl.removeEventListener('pointerup', up);
      plusEl.removeEventListener('pointercancel', cancel);
      plusEl.removeEventListener('click', click, true);
      plusEl.removeEventListener('contextmenu', menu);
    });
  });

  const tab = (c: HomeCategory) => (
    <button
      role="tab"
      data-tab={c.id}
      data-testid={`home-tab-${c.id}`}
      aria-selected={props.selected === c.id}
      aria-label={c.title}
      class="tabbar-tab no-select"
      onClick={() => {
        if (props.selected !== c.id) haptic('select');
        props.onSelect(c.id);
      }}
    >
      <span class="tabbar-icon" style={{ display: 'flex' }}>
        <Icon name={c.icon} size={20} />
      </span>
      <span class="tabbar-tab-label">{tabLabel(c.title)}</span>
    </button>
  );

  return (
    <div
      ref={barEl}
      class="tabbar"
      role="tablist"
      aria-label="Home categories"
      data-testid="home-tabbar"
      style={{ '--tab-w': `${tabWidth()}px` }}
    >
      <div ref={glideEl} class="tabbar-glide" aria-hidden="true" style={{ visibility: ready() ? 'visible' : 'hidden' }}>
        {/* Re-created on every change so the squash-and-stretch replays */}
        <Show when={props.selected} keyed>
          {(_id) => <span class="tabbar-pill goo" />}
        </Show>
      </div>
      <For each={left()}>{tab}</For>
      <button
        ref={plusEl}
        class="tabbar-plus no-select"
        data-testid="home-add"
        aria-label="New To-Do (hold for a sticky note)"
        aria-expanded={props.addOpen}
        onClick={() => {
          haptic('tick');
          props.onAdd();
        }}
      >
        <span class="tabbar-plus-glyph">
          <Icon name="plus" size={24} />
        </span>
      </button>
      <For each={right()}>{tab}</For>
    </div>
  );
}
