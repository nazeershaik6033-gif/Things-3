import { createMemo, createSignal, For, Show, type JSX } from 'solid-js';
import { db } from '../../db/db';
import { createLiveQuery } from '../../db/liveQuery';
import type { StickyNote } from '../../db/models';
import { clearDoneStickies, deleteSticky, restoreSticky, updateSticky } from '../../db/stickyMutations';
import { formatRemind, presetTime, stickyReminderCalendar, type RemindPreset } from '../../domain/stickies';
import { Sheet, SheetTitle } from '../../ui/Sheet';
import { Icon } from '../../ui/Icon';
import { StickyChip } from './StickyFace';
import { undoable } from '../../app/undo';
import { haptic } from '../../app/motion';
import { deliverFile } from '../../app/deliverFile';
import { showToast } from '../../app/focusState';
import { requestReminderPermission } from '../../app/reminders';

const PRESETS: { id: RemindPreset; label: string }[] = [
  { id: 'hour', label: 'In an hour' },
  { id: 'evening', label: 'This evening' },
  { id: 'tomorrow', label: 'Tomorrow morning' },
  { id: 'weekend', label: 'This weekend' },
];

function localInputValue(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

const rowStyle: JSX.CSSProperties = {
  display: 'flex',
  'align-items': 'center',
  gap: '12px',
  width: '100%',
  padding: '13px 16px',
  'font-size': 'calc(16px * var(--ts))',
  color: 'var(--text)',
  'text-align': 'left',
  'border-bottom': '1px solid var(--separator)',
};

/** When should this note come back to you? Quick times, or any time. While
 *  the app is open it shows the note; "Add to Calendar" makes iOS ring even
 *  when it is closed. */
export function RemindSheet(props: { note: StickyNote; onClose: () => void }): JSX.Element {
  let close: () => void = props.onClose;
  const [custom, setCustom] = createSignal(localInputValue(props.note.remindAt ?? presetTime('hour')));

  const set = async (at: number | null) => {
    haptic('select');
    await updateSticky(props.note.id, { remindAt: at });
    if (at !== null) {
      void requestReminderPermission();
      showToast(`Reminder · ${formatRemind(at)}`);
    }
    close();
  };

  const toCalendar = async () => {
    const at = props.note.remindAt;
    if (at === null) return;
    const r = await deliverFile('clarity-sticky.ics', stickyReminderCalendar(props.note), 'text/calendar');
    if (r !== 'cancelled') {
      showToast(r === 'shared' ? 'Open the file and tap Add to Calendar' : 'Downloaded · open it to add the alert', 3600);
    }
  };

  return (
    <Sheet onClose={props.onClose} closeRef={(c) => (close = c)} maxWidth={480}>
      <SheetTitle>Remind me</SheetTitle>
      <div data-testid="sticky-remind-sheet" style={{ 'padding-bottom': 'calc(12px + var(--safe-bottom))' }}>
        <For each={PRESETS}>
          {(p) => (
            <button
              data-testid={`sticky-remind-${p.id}`}
              class="pressable"
              style={rowStyle}
              onClick={() => void set(presetTime(p.id))}
            >
              <Icon name="bell" size={18} color="var(--blue)" />
              <span style={{ flex: '1' }}>{p.label}</span>
              <span style={{ color: 'var(--text-secondary)', 'font-size': 'calc(14px * var(--ts))' }}>
                {formatRemind(presetTime(p.id))}
              </span>
            </button>
          )}
        </For>
        <div style={{ ...rowStyle, gap: '10px' }}>
          <Icon name="calendar" size={18} color="var(--blue)" />
          <input
            type="datetime-local"
            data-testid="sticky-remind-custom"
            value={custom()}
            onInput={(e) => setCustom(e.currentTarget.value)}
            style={{
              flex: '1', 'min-width': '0', background: 'var(--bg-inset)', 'border-radius': '10px',
              padding: '8px 10px', color: 'var(--text)', 'font-size': 'calc(15px * var(--ts))',
            }}
          />
          <button
            data-testid="sticky-remind-set"
            class="pressable"
            onClick={() => {
              const at = new Date(custom()).getTime();
              if (Number.isFinite(at)) void set(at);
            }}
            style={{ color: 'var(--blue)', 'font-weight': 'var(--fw-600)', padding: '6px 4px' }}
          >
            Set
          </button>
        </div>
        <Show when={props.note.remindAt !== null}>
          <button class="pressable" style={rowStyle} data-testid="sticky-remind-calendar" onClick={() => void toCalendar()}>
            <Icon name="export" size={18} color="var(--blue)" />
            <span style={{ flex: '1' }}>Add to iPhone Calendar</span>
            <span style={{ color: 'var(--text-secondary)', 'font-size': 'calc(13px * var(--ts))' }}>rings when closed</span>
          </button>
          <button class="pressable" style={{ ...rowStyle, color: 'var(--red)' }} data-testid="sticky-remind-clear" onClick={() => void set(null)}>
            <Icon name="close" size={18} />
            Remove reminder
          </button>
        </Show>
      </div>
    </Sheet>
  );
}

/** The Done pile: notes you peeled off, newest first. Stick one back, or
 *  throw them away. */
export function DonePileSheet(props: { onClose: () => void }): JSX.Element {
  const done = createLiveQuery(() => db.stickyNotes.where('status').equals('done').toArray(), [] as StickyNote[]);
  const sorted = createMemo(() => [...done()].sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0)));
  const tilt = (id: string) => ((id.charCodeAt(0) + id.charCodeAt(id.length - 1)) % 7) - 3;

  const when = (n: StickyNote) => {
    if (!n.doneAt) return '';
    const d = new Date(n.doneAt);
    const today = new Date();
    if (d.toDateString() === today.toDateString()) return 'Today';
    return d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
  };

  return (
    <Sheet onClose={props.onClose} maxWidth={560}>
      <div style={{ display: 'flex', 'align-items': 'center', padding: '0 16px' }}>
        <div style={{ flex: '1' }}>
          <SheetTitle>Done pile</SheetTitle>
        </div>
      </div>
      <div data-testid="sticky-done-sheet" style={{ padding: '0 16px calc(16px + var(--safe-bottom))', 'max-height': '70vh', overflow: 'auto' }}>
        <Show
          when={sorted().length > 0}
          fallback={
            <div style={{ padding: '30px 10px 40px', 'text-align': 'center', color: 'var(--text-secondary)', 'font-size': 'calc(15px * var(--ts))', 'line-height': '1.5' }}>
              Nothing here yet.
              <br />
              Swipe a note up, drag it onto <b>Done</b>, or tap <b>Done</b> while it's open, and it peels off into this pile.
            </div>
          }
        >
          <div class="sticky-done-grid">
            <For each={sorted()}>
              {(n) => (
                <div class="sticky-done-item" data-testid="sticky-done-item">
                  <StickyChip note={n} size={100} tilt={tilt(n.id)} />
                  <div style={{ 'font-size': '11.5px', color: 'var(--text-secondary)', display: 'flex', gap: '4px', 'align-items': 'center' }}>
                    <Show when={n.todoId} fallback={when(n)}>
                      <Icon name="checklist" size={12} color="var(--blue)" />
                      Made a to-do
                    </Show>
                  </div>
                  <div>
                    <button
                      data-testid="sticky-restore"
                      class="pressable"
                      onClick={() => {
                        haptic('select');
                        void undoable('Stick back', () => restoreSticky(n.id), 'Stuck back on the board');
                      }}
                    >
                      Stick back
                    </button>
                    <button
                      data-tone="red"
                      aria-label="Delete"
                      class="pressable"
                      onClick={() => void undoable('Delete note', () => deleteSticky(n.id), 'Note deleted')}
                    >
                      <Icon name="trash" size={14} />
                    </button>
                  </div>
                </div>
              )}
            </For>
          </div>
          <button
            data-testid="sticky-clear-done"
            class="pressable"
            onClick={() => void undoable('Clear Done pile', () => clearDoneStickies(), 'Done pile cleared')}
            style={{
              display: 'block', margin: '6px auto 0', padding: '10px 18px', 'border-radius': '999px',
              background: 'var(--bg-inset)', color: 'var(--red)', 'font-weight': 'var(--fw-600)', 'font-size': 'calc(14px * var(--ts))',
            }}
          >
            Clear the pile
          </button>
        </Show>
      </div>
    </Sheet>
  );
}
