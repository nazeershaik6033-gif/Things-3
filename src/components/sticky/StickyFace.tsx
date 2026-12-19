import { For, Show, type JSX } from 'solid-js';
import type { StickyNote } from '../../db/models';
import { checklistProgress, fontRatio, formatRemind, parseLines, stickyTitle } from '../../domain/stickies';
import { Icon } from '../../ui/Icon';

/** What a note looks like inside its paper: the writing (with tickable
 *  checklist lines), the push-pin, the reminder and checklist badges, the
 *  curling corner used by the peel, and the to-do face it folds into.
 *  Shared by the board, the Home strip, the Done pile and the quick note. */
export function StickyFace(props: {
  note: Pick<StickyNote, 'text' | 'pinned' | 'remindAt' | 'remindedAt'>;
  /** When set, checklist boxes are tappable. */
  onToggleLine?: (index: number) => void;
  /** Replaces the writing with an editor (focus mode). A function, so the
   *  editor is built once when editing starts, not on every read. */
  editor?: () => JSX.Element;
  editing?: boolean;
  /** Show the badges row (off for tiny chips). */
  meta?: boolean;
  placeholder?: string;
}): JSX.Element {
  const lines = () => parseLines(props.note.text);
  const progress = () => checklistProgress(props.note.text);
  return (
    <>
      <div class="sticky-paper">
        <Show
          when={props.editing && props.editor}
          fallback={
            <div class="sticky-body" style={{ '--ratio': String(fontRatio(props.note.text)) }}>
              <Show
                when={props.note.text.trim()}
                fallback={<span style={{ opacity: '0.4' }}>{props.placeholder ?? ''}</span>}
              >
                <For each={lines()}>
                  {(l) => l.kind === 'check'
                    ? (
                      <div class="sticky-line sticky-check" data-done={l.done ? 'true' : 'false'}>
                        <span
                          class="sticky-box"
                          role={props.onToggleLine ? 'checkbox' : undefined}
                          aria-checked={props.onToggleLine ? l.done : undefined}
                          aria-label={props.onToggleLine ? l.text || 'Checklist item' : undefined}
                          data-testid="sticky-box"
                          onPointerDown={(e) => {
                            // Keep the tap from also starting a drag or opening the note
                            if (props.onToggleLine) e.stopPropagation();
                          }}
                          onClick={(e) => {
                            if (!props.onToggleLine) return;
                            e.stopPropagation();
                            props.onToggleLine(l.index);
                          }}
                        >
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M5 12.5 10 17.5 19.5 6.5" />
                          </svg>
                        </span>
                        <span class="sticky-check-text">{l.text}</span>
                      </div>
                    )
                    : <div class="sticky-line">{l.text}</div>}
                </For>
              </Show>
            </div>
          }
        >
          {props.editor!()}
        </Show>
        <Show when={props.meta !== false}>
          <div class="sticky-meta">
            <Show when={progress()}>
              {(p) => (
                <span data-testid="sticky-progress">
                  <Icon name="checklist" size={12} />
                  {p().done}/{p().total}
                </span>
              )}
            </Show>
            <Show when={props.note.remindAt !== null}>
              <span data-testid="sticky-remind-badge" style={{ opacity: props.note.remindedAt ? '0.6' : '1' }}>
                <Icon name="bell" size={12} />
                {formatRemind(props.note.remindAt!)}
              </span>
            </Show>
          </div>
        </Show>
      </div>
      <div class="sticky-curl" aria-hidden="true" />
      <Show when={props.note.pinned}>
        <div class="sticky-pin" aria-hidden="true" data-testid="sticky-pin" />
      </Show>
      <div class="sticky-row" aria-hidden="true">
        <i />
        <span>{stickyTitle(props.note.text) || 'New To-Do'}</span>
      </div>
    </>
  );
}

/** A small static note (Home, Done pile). */
export function StickyChip(props: {
  note: StickyNote;
  size?: number;
  tilt?: number;
  meta?: boolean;
}): JSX.Element {
  return (
    <div
      class="sticky-chip"
      data-color={props.note.color}
      style={{
        '--w': `${props.size ?? 110}px`,
        transform: props.tilt ? `rotate(${props.tilt}deg)` : undefined,
      }}
    >
      <StickyFace note={props.note} meta={props.meta ?? false} />
    </div>
  );
}
