import { createMemo, createResource, createSignal, For, Show, type JSX } from 'solid-js';
import { db } from '../db/db';
import { createLiveQuery } from '../db/liveQuery';
import type { Task } from '../db/models';
import {
  applyDayPlan, cachedWeekly, coach, coachInApp, runWeeklyCoach, suggestDayPlan, updateCoach, weekSnapshot,
  type DayPlan, type WeeklyResult,
} from '../app/coach';
import { aiConfig } from '../app/settings';
import { providerLabel } from '../net/ai';
import { push } from '../app/navigation';
import { haptic } from '../app/motion';
import { showToast } from '../app/focusState';
import { formatClock, parseHHMM } from '../domain/timeline';
import { Icon } from '../ui/Icon';
import { Sheet, SheetTitle } from '../ui/Sheet';

/** The AI coach's surfaces (docs/storypad-ai-rea.md, phase 3): the weekly
 *  coaching in Weekly Review, "Suggest a plan" in the Planner, and its
 *  privacy switches in Settings. Off until turned on. */

const small = { 'font-size': 'calc(12px * var(--ts))' } as const;

function Switch(props: { on: boolean; label: string; testid: string; onToggle: () => void; hint?: string }): JSX.Element {
  return (
    <button
      data-testid={props.testid}
      aria-pressed={props.on}
      onClick={props.onToggle}
      style={{ display: 'flex', 'align-items': 'center', gap: '12px', width: '100%', padding: '11px 0', 'text-align': 'left' }}
    >
      <span style={{ flex: '1' }}>
        <span style={{ display: 'block', 'font-size': 'calc(15px * var(--ts))' }}>{props.label}</span>
        <Show when={props.hint}>
          <span style={{ display: 'block', ...small, color: 'var(--text-tertiary)', 'margin-top': '2px' }}>{props.hint}</span>
        </Show>
      </span>
      <span
        style={{
          width: '46px', height: '28px', 'border-radius': '999px', position: 'relative', flex: 'none',
          background: props.on ? 'var(--green)' : 'var(--check-border)', transition: 'background 160ms ease',
        }}
      >
        <span
          style={{
            position: 'absolute', top: '2px', left: '2px', width: '24px', height: '24px', 'border-radius': '50%',
            background: '#fff', 'box-shadow': '0 1px 3px rgba(0,0,0,0.3)',
            transform: props.on ? 'translateX(18px)' : 'none',
            transition: 'transform 160ms cubic-bezier(0.22, 0.9, 0.28, 1)',
          }}
        />
      </span>
    </button>
  );
}

/** Exactly what the coach would send, before it is sent. */
export function SentPreviewSheet(props: { onClose: () => void }): JSX.Element {
  const [snap] = createResource(() => weekSnapshot());
  return (
    <Sheet onClose={props.onClose}>
      <SheetTitle>What the coach sends</SheetTitle>
      <div style={{ padding: '0 16px 14px' }}>
        <div style={{ ...small, color: 'var(--text-secondary)', 'line-height': 'calc(1.5 * var(--lh))', 'margin-bottom': '8px' }}>
          This summary of your last 7 days goes to {providerLabel(aiConfig())}, and nothing else.
          {coach().titles ? ' To-do titles are included.' : ' No to-do titles.'}
          {coach().notes ? ' Notes and reflections are included.' : ' No notes.'}
        </div>
        <pre
          data-testid="coach-preview"
          style={{
            margin: '0', padding: '10px', 'border-radius': '10px', background: 'var(--bg-inset)', 'max-height': '50vh', overflow: 'auto',
            'font-size': 'calc(11px * var(--ts))', 'white-space': 'pre-wrap', 'word-break': 'break-word', color: 'var(--text-secondary)',
          }}
        >
          {snap() ? JSON.stringify(snap(), null, 2) : 'Building…'}
        </pre>
      </div>
    </Sheet>
  );
}

/** Settings → AI → Recommendations: the coach and what it may send. */
export function CoachSettings(): JSX.Element {
  const [preview, setPreview] = createSignal(false);
  return (
    <div style={{ padding: '4px 0 10px', 'border-top': '1px solid var(--separator)' }}>
      <Switch
        testid="toggle-coach"
        on={coach().enabled}
        label="AI coach"
        hint="A weekly recap in Weekly Review, “Plan” in the Planner, and questions about your history in Quick Find"
        onToggle={() => void updateCoach({ enabled: !coach().enabled })}
      />
      <Show when={coach().enabled}>
        <div style={{ ...small, color: 'var(--text-tertiary)', 'line-height': 'calc(1.6 * var(--lh))', padding: '0 0 6px' }}>
          Uses the provider below ({providerLabel(aiConfig())}). It sends a short summary of numbers (counts, minutes, tag
          names), never your database. With the Claude app, nothing is sent until you paste it yourself.
        </div>
        <Switch testid="toggle-coach-titles" on={coach().titles} label="Include to-do titles" hint="Lets it name what you did and what is overdue" onToggle={() => void updateCoach({ titles: !coach().titles })} />
        <Switch testid="toggle-coach-notes" on={coach().notes} label="Include notes and reflections" hint="Target reflections, Finish Day notes, Daily Notes" onToggle={() => void updateCoach({ notes: !coach().notes })} />
        <button data-testid="coach-preview-open" onClick={() => setPreview(true)} style={{ padding: '8px 0', color: 'var(--blue)', 'font-size': 'calc(15px * var(--ts))' }}>
          See what will be sent
        </button>
      </Show>
      <Show when={preview()}>
        <SentPreviewSheet onClose={() => setPreview(false)} />
      </Show>
    </div>
  );
}

/** Weekly Review → Coach me. */
export function WeeklyCoachCard(): JSX.Element {
  const [result, setResult] = createSignal<WeeklyResult | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [status, setStatus] = createSignal('');
  const [error, setError] = createSignal('');
  const [preview, setPreview] = createSignal(false);
  void cachedWeekly().then(setResult);

  const ask = async () => {
    haptic('select');
    setBusy(true);
    setError('');
    setStatus('');
    try {
      const r = await runWeeklyCoach(setStatus);
      if (r) setResult(r);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not reach the coach right now');
    } finally {
      setBusy(false);
      setStatus('');
    }
  };

  return (
    <div data-testid="coach-card" style={{ margin: '6px 16px 0', padding: '12px 14px', 'border-radius': '14px', background: 'var(--bg-inset)' }}>
      <Show
        when={coach().enabled}
        fallback={
          <div style={{ display: 'flex', 'align-items': 'center', gap: '10px', 'font-size': 'calc(14px * var(--ts))', color: 'var(--text-secondary)' }}>
            <Icon name="sparkle" size={14} color="var(--purple)" />
            <span style={{ flex: '1' }}>An AI coach can recap the week and suggest what to change.</span>
            <button data-testid="coach-turn-on" onClick={() => push({ name: 'settings', group: 'ai', section: 'recommendations' })} style={{ color: 'var(--blue)', 'font-weight': 'var(--fw-600)' }}>
              Set up
            </button>
          </div>
        }
      >
        <Show when={result()?.reply} fallback={
          <Show when={result()?.note.text}>
            <div data-testid="coach-raw" style={{ 'font-size': 'calc(14px * var(--ts))', 'white-space': 'pre-wrap', 'line-height': 'calc(1.45 * var(--lh))', 'margin-bottom': '10px' }}>
              {result()!.note.text}
            </div>
          </Show>
        }>
          {(reply) => (
            <div data-testid="coach-reply" style={{ 'font-size': 'calc(14px * var(--ts))', 'line-height': 'calc(1.45 * var(--lh))' }}>
              <div data-testid="coach-recap" style={{ 'font-size': 'calc(15px * var(--ts))' }}>{reply().recap}</div>
              <Show when={reply().wins.length}>
                <div style={{ 'font-weight': 'var(--fw-700)', 'margin-top': '10px' }}>Wins</div>
                <For each={reply().wins}>{(w) => <div style={{ color: 'var(--text-secondary)' }}>✓ {w}</div>}</For>
              </Show>
              <Show when={reply().pattern}>
                <div style={{ 'font-weight': 'var(--fw-700)', 'margin-top': '10px' }}>A pattern</div>
                <div style={{ color: 'var(--text-secondary)' }}>{reply().pattern}</div>
              </Show>
              <div style={{ 'font-weight': 'var(--fw-700)', 'margin-top': '10px' }}>Try next week</div>
              <For each={reply().changes}>{(c, i) => <div data-testid="coach-change" style={{ color: 'var(--text-secondary)' }}>{i() + 1}. {c.text}</div>}</For>
            </div>
          )}
        </Show>
        <Show when={result()}>
          <div style={{ ...small, color: 'var(--text-tertiary)', 'margin-top': '8px' }}>
            By {result()!.note.provider}
            <Show when={result()!.stale}> · <span data-testid="coach-stale">your week has changed since</span></Show>
          </div>
        </Show>
        <Show when={error()}>
          <div data-testid="coach-error" style={{ ...small, color: 'var(--red)', 'margin-top': '8px' }}>{error()}</div>
        </Show>
        <div style={{ display: 'flex', 'align-items': 'center', gap: '12px', 'margin-top': '10px' }}>
          <button
            class="pressable"
            data-testid="coach-ask"
            disabled={busy()}
            onClick={() => void ask()}
            style={{ display: 'flex', 'align-items': 'center', gap: '6px', padding: '7px 14px', 'border-radius': '999px', background: 'var(--purple)', color: '#fff', 'font-size': 'calc(14px * var(--ts))', 'font-weight': 'var(--fw-600)', opacity: busy() ? '0.6' : '1' }}
          >
            <Icon name="sparkle" size={13} color="#fff" />
            {busy() ? status() || 'Thinking…' : !coachInApp() ? 'Ask Claude' : result() ? 'Ask again' : 'Coach me'}
          </button>
          <button data-testid="coach-preview-open" onClick={() => setPreview(true)} style={{ ...small, color: 'var(--blue)' }}>
            What's sent?
          </button>
        </div>
      </Show>
      <Show when={preview()}>
        <SentPreviewSheet onClose={() => setPreview(false)} />
      </Show>
    </div>
  );
}

/** Planner → Suggest a plan: proposed times for today's untimed to-dos, to
 *  look over and apply in one undoable step. */
export function PlanButton(): JSX.Element {
  const tasks = createLiveQuery(() => db.tasks.toArray(), [] as Task[]);
  const byId = createMemo(() => new Map(tasks().map((t) => [t.id, t])));
  const [busy, setBusy] = createSignal(false);
  const [plan, setPlan] = createSignal<DayPlan | null>(null);

  const ask = async () => {
    haptic('select');
    setBusy(true);
    try {
      const r = await suggestDayPlan();
      if (r === 'empty') showToast('Nothing on Today without a time');
      else if (r === 'unusable') showToast('The plan came back unusable — try again');
      else if (r !== 'handoff') setPlan(r);
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Could not reach the coach right now', 4000);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Show when={coach().enabled}>
      <button
        class="pressable"
        data-testid="plan-suggest"
        disabled={busy()}
        onClick={() => void ask()}
        aria-label="Suggest a plan for today"
        style={{ display: 'flex', 'align-items': 'center', gap: '4px', padding: '5px 10px', 'border-radius': '8px', background: 'rgba(182, 120, 224, 0.14)', color: 'var(--purple)', 'font-size': 'calc(13px * var(--ts))', 'font-weight': 'var(--fw-600)', opacity: busy() ? '0.6' : '1' }}
      >
        <Icon name="sparkle" size={12} color="var(--purple)" />
        {busy() ? 'Planning…' : 'Plan'}
      </button>
      <Show when={plan()}>
        {(p) => (
          <Sheet onClose={() => setPlan(null)}>
            <SheetTitle>A plan for today</SheetTitle>
            <div data-testid="plan-sheet" style={{ padding: '0 16px 14px' }}>
              <Show when={p().note}>
                <div style={{ 'font-size': 'calc(14px * var(--ts))', color: 'var(--text-secondary)', 'margin-bottom': '8px' }}>{p().note}</div>
              </Show>
              <For each={p().blocks}>
                {(b) => (
                  <div data-testid="plan-block" style={{ display: 'flex', gap: '10px', padding: '7px 0', 'border-bottom': '1px solid var(--separator)', 'font-size': 'calc(15px * var(--ts))' }}>
                    <span style={{ width: '72px', flex: 'none', color: 'var(--blue)', 'font-variant-numeric': 'tabular-nums' }}>{formatClock(parseHHMM(b.startTime)!)}</span>
                    <span style={{ flex: '1', 'min-width': '0', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' }}>{byId().get(b.taskId)?.title || 'To-do'}</span>
                    <span style={{ color: 'var(--text-tertiary)' }}>{b.durationMin}m</span>
                  </div>
                )}
              </For>
              <div style={{ display: 'flex', gap: '10px', 'margin-top': '12px' }}>
                <button data-testid="plan-cancel" onClick={() => setPlan(null)} style={{ flex: '1', padding: '11px', 'border-radius': '12px', background: 'var(--bg-inset)', 'font-weight': 'var(--fw-600)' }}>Not now</button>
                <button
                  data-testid="plan-apply"
                  onClick={() => { const cur = p(); setPlan(null); void applyDayPlan(cur); }}
                  style={{ flex: '1', padding: '11px', 'border-radius': '12px', background: 'var(--blue)', color: '#fff', 'font-weight': 'var(--fw-600)' }}
                >
                  Put it on the clock
                </button>
              </div>
            </div>
          </Sheet>
        )}
      </Show>
    </Show>
  );
}
