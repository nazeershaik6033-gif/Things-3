import { createMemo, createSignal, For, Show, type JSX } from 'solid-js';
import { db } from '../db/db';
import { createLiveQuery } from '../db/liveQuery';
import type { DayNote, Sprint, Task, TaskEvent } from '../db/models';
import { coach, coachInApp } from '../app/coach';
import { aiConfig } from '../app/settings';
import { askHistory, planAsk, type AskAnswer } from '../app/ask';
import { currentDate } from '../app/currentDate';
import { haptic } from '../app/motion';
import { providerLabel } from '../net/ai';
import { looksLikeQuestion } from '../domain/insights/ask';
import { Icon } from '../ui/Icon';

/** Quick Find → Ask: a question about your own history, answered from the
 *  to-dos that match it, with each claim linked to its to-do. Nothing is
 *  sent until you press Ask, and the row says how much would be. */
export function AskPanel(props: {
  query: string;
  onOpenTask: (id: string) => void;
  onOpenNote: (key: string) => void;
  onSetup: () => void;
}): JSX.Element {
  const tasks = createLiveQuery(() => db.tasks.toArray(), [] as Task[]);
  const projects = createLiveQuery(() => db.projects.toArray(), []);
  const areas = createLiveQuery(() => db.areas.toArray(), []);
  const tags = createLiveQuery(() => db.tags.toArray(), []);
  const sprints = createLiveQuery(() => db.sprints.toArray(), [] as Sprint[]);
  const events = createLiveQuery(() => db.taskEvents.toArray(), [] as TaskEvent[]);
  const dayNotes = createLiveQuery(() => db.dayNotes.toArray(), [] as DayNote[]);

  const question = () => props.query.trim();
  const plan = createMemo(() =>
    coach().enabled && looksLikeQuestion(question())
      ? planAsk(question(), {
        tasks: tasks(), projects: projects(), areas: areas(), tags: tags(), sprints: sprints(), events: events(), dayNotes: dayNotes(),
      }, currentDate())
      : null,
  );
  const titleOf = createMemo(() => new Map(tasks().map((t) => [t.id, t.title || 'Untitled'])));

  const [answer, setAnswer] = createSignal<{ q: string; a: AskAnswer } | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [status, setStatus] = createSignal('');
  const [error, setError] = createSignal('');
  const [preview, setPreview] = createSignal(false);
  const current = () => (answer()?.q === question() ? answer()!.a : null);

  const ask = async () => {
    const p = plan();
    if (!p || p.rows.length + p.notes.length === 0) return;
    haptic('select');
    setBusy(true);
    setError('');
    try {
      const a = await askHistory(p, setStatus);
      if (a) setAnswer({ q: p.question, a });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not get an answer right now');
    } finally {
      setBusy(false);
      setStatus('');
    }
  };

  const count = () => (plan()?.rows.length ?? 0) + (plan()?.notes.length ?? 0);
  const small = { 'font-size': 'calc(12px * var(--ts))' } as const;

  return (
    <Show when={looksLikeQuestion(question())}>
      <div data-testid="ask-panel" style={{ margin: '0 12px 8px', padding: '10px 12px', 'border-radius': '12px', background: 'rgba(182, 120, 224, 0.08)' }}>
        <Show
          when={coach().enabled}
          fallback={
            <button data-testid="ask-setup" onClick={props.onSetup} style={{ display: 'flex', 'align-items': 'center', gap: '10px', width: '100%', 'text-align': 'left' }}>
              <Icon name="sparkle" size={16} color="var(--purple)" />
              <span style={{ flex: '1' }}>
                <span style={{ display: 'block', 'font-size': 'calc(15px * var(--ts))', color: 'var(--text)' }}>Ask your history</span>
                <span style={{ display: 'block', ...small, color: 'var(--text-secondary)' }}>Turn on the AI coach to ask questions about your to-dos</span>
              </span>
              <Icon name="chevron-right" size={14} color="var(--text-tertiary)" />
            </button>
          }
        >
          <div style={{ display: 'flex', 'align-items': 'center', gap: '10px' }}>
            <Icon name="sparkle" size={16} color="var(--purple)" />
            <span style={{ flex: '1', 'min-width': '0' }}>
              <span style={{ display: 'block', 'font-size': 'calc(15px * var(--ts))' }}>Ask your history</span>
              <span data-testid="ask-scope" style={{ display: 'block', ...small, color: 'var(--text-secondary)' }}>
                <Show when={count() > 0} fallback="Nothing in your to-dos matches this yet">
                  {coachInApp() ? 'Sends' : 'Copies'} {count()} matching {count() === 1 ? 'item' : 'items'}
                  {plan()?.rangeLabel ? ` from ${plan()!.rangeLabel}` : ''}{plan()?.withTitles ? '' : ' (no titles)'} {coachInApp() ? `to ${providerLabel(aiConfig())}` : 'for the Claude app'}
                  {' · '}
                  <span
                    role="button"
                    data-testid="ask-preview-toggle"
                    onClick={(e) => { e.stopPropagation(); setPreview(!preview()); }}
                    style={{ color: 'var(--blue)' }}
                  >
                    {preview() ? 'Hide' : 'Preview'}
                  </span>
                </Show>
              </span>
            </span>
            <button
              class="pressable"
              data-testid="ask-go"
              disabled={busy() || count() === 0}
              onClick={() => void ask()}
              style={{
                padding: '6px 14px', 'border-radius': '999px', background: 'var(--purple)', color: '#fff', flex: 'none',
                'font-size': 'calc(14px * var(--ts))', 'font-weight': 'var(--fw-600)', opacity: busy() || count() === 0 ? '0.5' : '1',
              }}
            >
              {busy() ? status() || 'Asking…' : 'Ask'}
            </button>
          </div>
          <Show when={preview() && plan()}>
            <pre
              data-testid="ask-preview"
              style={{ margin: '8px 0 0', padding: '8px', 'border-radius': '8px', background: 'var(--bg-inset)', 'max-height': '30vh', overflow: 'auto', 'font-size': 'calc(11px * var(--ts))', 'white-space': 'pre-wrap', 'word-break': 'break-word', color: 'var(--text-secondary)' }}
            >
              {JSON.stringify({ rows: plan()!.rows, ...(plan()!.notes.length ? { notes: plan()!.notes } : {}) }, null, 2)}
            </pre>
          </Show>
          <Show when={error()}>
            <div data-testid="ask-error" style={{ ...small, color: 'var(--red)', 'margin-top': '6px' }}>{error()}</div>
          </Show>
          <Show when={current()}>
            {(a) => (
              <div data-testid="ask-answer" style={{ 'margin-top': '10px', 'font-size': 'calc(15px * var(--ts))', 'line-height': 'calc(1.45 * var(--lh))' }}>
                <For each={a().parts}>
                  {(p) => p.kind === 'text' ? <span>{p.text}</span> : (
                    <button
                      data-testid="ask-cite"
                      onClick={() => (p.id.startsWith('note:') ? props.onOpenNote(p.id.slice(5)) : props.onOpenTask(p.id))}
                      title={p.id.startsWith('note:') ? `Daily Note ${p.id.slice(5)}` : titleOf().get(p.id)}
                      style={{
                        display: 'inline', padding: '0 6px', margin: '0 2px', 'border-radius': '6px', 'vertical-align': 'baseline',
                        background: 'rgba(47, 124, 246, 0.12)', color: 'var(--blue)', 'font-size': 'calc(13px * var(--ts))', 'font-weight': 'var(--fw-600)',
                      }}
                    >
                      {p.id.startsWith('note:') ? `Note ${p.id.slice(5)}` : titleOf().get(p.id) ?? p.ref}
                    </button>
                  )}
                </For>
                <div style={{ ...small, color: 'var(--text-tertiary)', 'margin-top': '6px' }}>By {a().provider} · from your own to-dos</div>
              </div>
            )}
          </Show>
        </Show>
      </div>
    </Show>
  );
}
