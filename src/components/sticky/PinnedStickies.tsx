import { createMemo, For, Show, type JSX } from 'solid-js';
import { db } from '../../db/db';
import { createLiveQuery } from '../../db/liveQuery';
import type { StickyNote } from '../../db/models';
import { push } from '../../app/navigation';
import { haptic, staggerDelay } from '../../app/motion';
import { Icon } from '../../ui/Icon';
import { StickyChip } from './StickyFace';
import { stickyTitle } from '../../domain/stickies';

/** Live list of pinned, open notes — the Home strip and its "is there
 *  anything to show" check share it. */
export function createPinnedStickies() {
  const open = createLiveQuery(() => db.stickyNotes.where('status').equals('open').toArray(), [] as StickyNote[]);
  return createMemo(() => open().filter((n) => n.pinned).sort((a, b) => b.touchedAt - a.touchedAt));
}

/** Pinned notes on Home: a little fanned row of paper you can scroll
 *  through. Tapping one opens the board with that note lifted to write on. */
export function PinnedStickies(props: { notes: StickyNote[]; index: number }): JSX.Element {
  // Each note keeps the same tilt every time you look, from its id
  const tilt = (id: string, i: number) => {
    const h = [...id].reduce((a, c) => a + c.charCodeAt(0), 0);
    return ((h % 50) / 10 - 2.5) + (i % 2 === 0 ? -0.6 : 0.6);
  };
  return (
    <Show when={props.notes.length > 0}>
      <div class="rise" data-testid="home-sticky-pins" style={{ margin: '0 0 6px', 'animation-delay': staggerDelay(props.index) }}>
        <div style={{ display: 'flex', 'align-items': 'center', padding: '2px 18px 0' }}>
          <span style={{
            flex: '1', 'font-size': 'calc(12px * var(--ts))', 'font-weight': 'var(--fw-700)', 'letter-spacing': '0.05em',
            'text-transform': 'uppercase', color: 'var(--text-tertiary)',
          }}>
            Pinned notes
          </span>
          <button
            class="pressable"
            data-testid="home-sticky-all"
            onClick={() => {
              haptic('tick');
              push({ name: 'stickies' });
            }}
            style={{ display: 'flex', 'align-items': 'center', gap: '2px', color: 'var(--blue)', 'font-size': 'calc(14px * var(--ts))', padding: '4px 0' }}
          >
            All
            <Icon name="chevron-right" size={13} />
          </button>
        </div>
        <div class="sticky-home-row">
          <For each={props.notes}>
            {(n, i) => (
              <button
                data-testid="home-sticky-pin"
                aria-label={stickyTitle(n.text) || 'Pinned note'}
                style={{ transform: `rotate(${tilt(n.id, i())}deg)` }}
                onClick={() => {
                  haptic('select');
                  push({ name: 'stickies', focus: n.id });
                }}
              >
                <StickyChip note={n} size={108} />
              </button>
            )}
          </For>
        </div>
      </div>
    </Show>
  );
}
