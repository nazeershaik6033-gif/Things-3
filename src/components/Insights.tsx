import { createMemo, For, Show, type JSX } from 'solid-js';
import { db } from '../db/db';
import { createLiveQuery } from '../db/liveQuery';
import type { InsightFeedback, Task, TaskEvent } from '../db/models';
import { setTaskWhen, trashTask, updateTask } from '../db/mutations';
import { currentDate } from '../app/currentDate';
import { haptic, staggerDelay } from '../app/motion';
import {
  acceptInsight, dismissInsight, insightsEnabled, setInsightsEnabled, setStaleReview, snoozeInsight, staleReview,
} from '../app/insights';
import { forgetLearning } from '../db/insightMutations';
import { showToast } from '../app/focusState';
import { recommendations, isHidden } from '../domain/insights/rank';
import { overcommitment } from '../domain/insights/overcommit';
import type { Insight } from '../domain/insights/types';
import { formatRelative, dateStrOf } from '../domain/dates';
import { Icon } from '../ui/Icon';
import { Sheet, SheetTitle } from '../ui/Sheet';

/** The visible half of the insights engine (docs/storypad-ai-rea.md): the
 *  "For you" card on Home, the heavy-day chip in Today and the review sheet
 *  for to-dos that have gone quiet. Everything is worked out on the device. */

function useFeedback() {
  return createLiveQuery(() => db.insightFeedback.toArray(), [] as InsightFeedback[]);
}

const small = { 'font-size': 'calc(12px * var(--ts))' } as const;

function InsightItem(props: { insight: Insight; index: number }): JSX.Element {
  const i = () => props.insight;
  return (
    <div
      data-testid="insight"
      data-insight-kind={i().kind}
      class="rise"
      style={{
        padding: '12px 0',
        'border-top': props.index === 0 ? 'none' : '1px solid var(--separator)',
        'animation-delay': staggerDelay(props.index),
      }}
    >
      <div data-testid="insight-title" style={{ 'font-size': 'calc(15px * var(--ts))', 'font-weight': 'var(--fw-600)', 'line-height': 'calc(1.3 * var(--lh))' }}>
        {i().title}
      </div>
      <div style={{ 'margin-top': '3px', 'font-size': 'calc(14px * var(--ts))', color: 'var(--text-secondary)', 'line-height': 'calc(1.4 * var(--lh))' }}>
        {i().body}
      </div>
      <div data-testid="insight-basis" style={{ ...small, 'margin-top': '4px', color: 'var(--text-tertiary)' }}>
        {i().basis}
      </div>
      <div style={{ display: 'flex', 'flex-wrap': 'wrap', gap: '2px', 'margin-top': '10px', 'align-items': 'center' }}>
        <Show when={i().action}>
          <button
            class="pressable"
            data-testid="insight-accept"
            onClick={() => { haptic('select'); void acceptInsight(i(), currentDate()); }}
            style={{
              padding: '6px 12px', 'margin-right': '4px', 'border-radius': '999px', background: 'var(--blue)', color: 'var(--text-invert)',
              'font-size': 'calc(13px * var(--ts))', 'font-weight': 'var(--fw-600)',
            }}
          >
            {i().action!.label}
          </button>
        </Show>
        <button
          class="pressable"
          data-testid="insight-snooze"
          onClick={() => { haptic('select'); void snoozeInsight(i()); }}
          style={{ padding: '6px 8px', color: 'var(--blue)', 'font-size': 'calc(13px * var(--ts))', 'font-weight': 'var(--fw-600)' }}
        >
          Later
        </button>
        <button
          class="pressable"
          data-testid="insight-dismiss"
          onClick={() => { haptic('select'); void dismissInsight(i()); }}
          style={{ padding: '6px 8px', color: 'var(--text-tertiary)', 'font-size': 'calc(13px * var(--ts))' }}
        >
          Not useful
        </button>
      </div>
    </div>
  );
}

/** Home → "For you": the top few recommendations. Absent when there is
 *  nothing worth saying, never a card of filler. */
export function ForYouCard(): JSX.Element {
  const tasks = createLiveQuery(() => db.tasks.toArray(), [] as Task[]);
  const sprints = createLiveQuery(() => db.sprints.toArray(), []);
  const tags = createLiveQuery(() => db.tags.toArray(), []);
  const projects = createLiveQuery(() => db.projects.toArray(), []);
  // Postponing only looks back 60 days, so only those events are read
  const events = createLiveQuery(
    () => db.taskEvents.where('at').above(Date.now() - 61 * 86_400_000).toArray(), [] as TaskEvent[],
  );
  const habits = createLiveQuery(() => db.routineItems.toArray(), []);
  const habitLogs = createLiveQuery(() => db.routineLogs.toArray(), []);
  const targets = createLiveQuery(() => db.dailyTargets.toArray(), []);
  const dayNotes = createLiveQuery(() => db.dayNotes.toArray(), []);
  const evidence = createLiveQuery(() => db.beliefEvidence.toArray(), []);
  const healthDays = createLiveQuery(() => db.healthDays.toArray(), []);
  const feedback = useFeedback();
  const items = createMemo(() =>
    insightsEnabled()
      ? recommendations(
        {
          tasks: tasks(), sprints: sprints(), tags: tags(), projects: projects(), events: events(),
          habits: habits(), habitLogs: habitLogs(), targets: targets(), dayNotes: dayNotes(), evidence: evidence(),
          healthDays: healthDays(),
        },
        feedback(), currentDate(), Date.now(),
      )
      : [],
  );

  return (
    <>
      <Show when={items().length > 0}>
        <div
          data-testid="for-you"
          class="rise"
          style={{
            margin: '6px 16px 10px',
            padding: '12px 14px 2px',
            'border-radius': '16px',
            background: 'var(--bg-list)',
            border: '1px solid var(--separator)',
            'box-shadow': 'inset 0 0 0 100px rgba(182, 120, 224, 0.05)',
          }}
        >
          <div
            style={{
              display: 'flex', 'align-items': 'center', gap: '6px',
              ...small, 'font-weight': 'var(--fw-700)', 'letter-spacing': '0.05em',
              'text-transform': 'uppercase', color: 'var(--text-secondary)',
            }}
          >
            <Icon name="sparkle" size={13} color="var(--purple)" />
            For you
          </div>
          <For each={items()}>{(insight, idx) => <InsightItem insight={insight} index={idx()} />}</For>
        </div>
      </Show>
      <StaleReviewSheet />
    </>
  );
}

/** Today → a one-line warning when the day holds more than you usually finish. */
export function OvercommitChip(props: { tasks: Task[] }): JSX.Element {
  const feedback = useFeedback();
  const insight = createMemo(() => {
    if (!insightsEnabled()) return null;
    const found = overcommitment({ tasks: props.tasks, today: currentDate() })[0];
    return found && !isHidden(found.key, feedback(), Date.now()) ? found : null;
  });
  return (
    <Show when={insight()}>
      <div
        data-testid="overcommit-chip"
        style={{
          display: 'flex', 'align-items': 'center', gap: '10px', margin: '0 12px 8px', padding: '8px 12px',
          'border-radius': '12px', background: 'rgba(255, 149, 0, 0.12)', 'font-size': 'calc(13px * var(--ts))',
        }}
      >
        <Icon name="flame" size={14} color="var(--yellow)" />
        <span style={{ flex: '1', color: 'var(--text-secondary)', 'line-height': 'calc(1.35 * var(--lh))' }}>
          {insight()!.body}
        </span>
        <Show when={insight()!.action}>
          <button
            data-testid="overcommit-accept"
            onClick={() => { haptic('select'); void acceptInsight(insight()!, currentDate()); }}
            style={{ color: 'var(--blue)', 'font-weight': 'var(--fw-600)', 'white-space': 'nowrap' }}
          >
            Lighten
          </button>
        </Show>
        <button
          aria-label="Dismiss"
          data-testid="overcommit-dismiss"
          onClick={() => { haptic('select'); void dismissInsight(insight()!); }}
          style={{ display: 'flex', color: 'var(--text-tertiary)' }}
        >
          <Icon name="close" size={14} />
        </button>
      </div>
    </Show>
  );
}

/** Decide about quiet to-dos one by one: keep (it counts as touched), park
 *  in Someday, or let go to the Trash. */
function StaleReviewSheet(): JSX.Element {
  const tasks = createLiveQuery(() => db.tasks.toArray(), [] as Task[]);
  const rows = createMemo(() => {
    const ids = staleReview();
    if (!ids) return [];
    const byId = new Map(tasks().map((t) => [t.id, t]));
    const cutoff = Date.now() - 60_000; // just kept → touched seconds ago
    return ids
      .map((id) => byId.get(id))
      .filter((t): t is Task => !!t && t.status === 'open' && t.trashedAt === null && t.bucket !== 'someday' && t.modifiedAt < cutoff);
  });
  const btn = (color: string) => ({
    padding: '5px 9px', 'border-radius': '8px', 'font-size': 'calc(13px * var(--ts))',
    'font-weight': 'var(--fw-600)', color, background: 'var(--bg-inset)',
  });

  return (
    <Show when={staleReview()}>
      <Sheet onClose={() => setStaleReview(null)}>
        <SheetTitle>Quiet to-dos</SheetTitle>
        <div data-testid="stale-review" style={{ padding: '0 16px 12px', 'max-height': '60vh', overflow: 'auto' }}>
          <Show
            when={rows().length > 0}
            fallback={<div style={{ padding: '18px 0', 'text-align': 'center', color: 'var(--text-secondary)' }}>All decided. Nice.</div>}
          >
            <For each={rows()}>
              {(t) => (
                <div data-testid="stale-row" style={{ display: 'flex', 'align-items': 'center', gap: '8px', padding: '9px 0', 'border-bottom': '1px solid var(--separator)' }}>
                  <div style={{ flex: '1', 'min-width': '0' }}>
                    <div style={{ overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap', 'font-size': 'calc(15px * var(--ts))' }}>
                      {t.title || 'New To-Do'}
                    </div>
                    <div style={{ ...small, color: 'var(--text-tertiary)' }}>
                      Last touched {formatRelative(dateStrOf(t.modifiedAt), currentDate())}
                    </div>
                  </div>
                  <button data-testid="stale-keep" onClick={() => void updateTask(t.id, {})} style={btn('var(--text-secondary)')}>Keep</button>
                  <button data-testid="stale-someday" onClick={() => void setTaskWhen(t.id, { type: 'someday' })} style={btn('var(--blue)')}>Someday</button>
                  <button data-testid="stale-trash" aria-label="Move to Trash" onClick={() => void trashTask(t.id)} style={btn('var(--red)')}>
                    <Icon name="trash" size={14} />
                  </button>
                </div>
              )}
            </For>
            <button
              data-testid="stale-all-someday"
              onClick={() => {
                for (const t of rows()) void setTaskWhen(t.id, { type: 'someday' });
              }}
              style={{ display: 'block', margin: '12px auto 4px', color: 'var(--blue)', 'font-weight': 'var(--fw-600)' }}
            >
              Move all to Someday
            </button>
          </Show>
        </div>
      </Sheet>
    </Show>
  );
}

/** Settings → AI → Recommendations: the switch, what it does, and a way to
 *  make Clarity forget what it has learned. */
export function RecommendationsSettings(): JSX.Element {
  const on = () => insightsEnabled();
  return (
    <div style={{ padding: '4px 0 10px' }}>
      <button
        data-testid="toggle-insights"
        aria-pressed={on()}
        onClick={() => void setInsightsEnabled(!on())}
        style={{ display: 'flex', 'align-items': 'center', gap: '12px', width: '100%', padding: '11px 0', 'text-align': 'left' }}
      >
        <span style={{ flex: '1', 'font-size': 'calc(15px * var(--ts))' }}>Recommendations from your history</span>
        <span
          style={{
            width: '46px', height: '28px', 'border-radius': '999px', position: 'relative', flex: 'none',
            background: on() ? 'var(--green)' : 'var(--check-border)', transition: 'background 160ms ease',
          }}
        >
          <span
            style={{
              position: 'absolute', top: '2px', left: '2px', width: '24px', height: '24px', 'border-radius': '50%',
              background: '#fff', 'box-shadow': '0 1px 3px rgba(0,0,0,0.3)',
              transform: on() ? 'translateX(18px)' : 'none',
              transition: 'transform 160ms cubic-bezier(0.22, 0.9, 0.28, 1)',
            }}
          />
        </span>
      </button>
      <div style={{ ...small, color: 'var(--text-tertiary)', 'line-height': 'calc(1.6 * var(--lh))', padding: '2px 0 8px' }}>
        Clarity studies what you plan and what you finish, and suggests small changes in
        the <b>For you</b> card on Home and on Today: estimates that run long, days planned
        heavier than you usually manage, chores worth repeating, to-dos that have gone quiet
        or keep getting pushed back, and habits that slip on certain weekdays. It also looks
        back a year or a month, suggests times in the Planner's <b>Unscheduled</b> drawer, and
        says in Quick Entry how long a tag's to-dos usually take. It all happens on this
        device; nothing is sent anywhere. Tap <b>Not useful</b> on a suggestion and that kind
        shows up less.
      </div>
      <button
        data-testid="forget-learning"
        onClick={() => {
          if (!window.confirm('Forget what Clarity has learned? Your to-dos stay; the history of changes and your answers to suggestions are cleared.')) return;
          void forgetLearning().then(() => showToast('Forgotten'));
        }}
        style={{ padding: '8px 0', color: 'var(--red)', 'font-size': 'calc(15px * var(--ts))' }}
      >
        Forget what Clarity has learned
      </button>
    </div>
  );
}
