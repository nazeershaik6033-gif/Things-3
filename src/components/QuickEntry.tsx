import { createMemo, createSignal, Show, type JSX } from 'solid-js';
import { nanoid } from 'nanoid';
import { FullScreenSheet } from '../ui/FullScreenSheet';
import { Icon } from '../ui/Icon';
import { TagPill } from '../ui/TagPill';
import { Sheet, SheetTitle } from '../ui/Sheet';
import { AutoTextarea, SyncedInput } from '../ui/TextField';
import { haptic } from '../app/motion';
import { quickEntry, setQuickEntry, type QuickEntryState } from '../app/uiState';
import { DEFAULT_BLOCK_MIN, formatRange, parseHHMM } from '../domain/timeline';
import { parseNatural } from '../domain/naturalLanguage';
import { makeRepeating } from '../db/superMutations';
import { TokenSuggestions } from './TokenSuggestions';
import { createTask, createTag, updateTask, type TaskDestination, type When } from '../db/mutations';
import { db } from '../db/db';
import { createLiveQuery } from '../db/liveQuery';
import { currentDate } from '../app/currentDate';
import { addDays, formatRelative } from '../domain/dates';
import type { ChecklistItem, DateStr } from '../db/models';
import {
  DeadlineSheet, DestinationSheet, MonthGrid, destinationOptions,
} from './Pickers';
import { ChecklistEditor } from './ChecklistEditor';
import { hasShortSyntax, parseShortSyntax } from '../domain/shortSyntax';
import { formatDuration } from '../domain/timeTracking';
import { typicalMinutesForTags } from '../domain/insights/estimate';
import { insightsEnabled } from '../app/insights';

type SubSheet = 'date' | 'deadline' | 'dest' | null;

/** The Magic-Plus / toolbar quick entry: a near-full-height compose panel that
 *  tracks the keyboard, so the title, notes and checklist are all visible and
 *  editable at once instead of fighting over ~100px above the keyboard.
 *
 *  Every new to-do starts on Today. A segmented Today · Tomorrow · date row
 *  sits right above the keyboard, so re-planning is one tap that never closes
 *  it; the calendar segment opens a month grid for any other day. Notes and
 *  the checklist are always laid out, with a live "add a sub-item" field at
 *  the end of the list, so nothing has to be revealed first. */
export function QuickEntry(): JSX.Element {
  return (
    <Show when={quickEntry()} keyed>
      {(state) => <QuickEntryInner init={state} />}
    </Show>
  );
}

/** Keeps focus (and the iOS keyboard) where it is when a control is tapped. */
const keepFocus = (e: PointerEvent) => e.preventDefault();

function QuickEntryInner(props: { init: QuickEntryState }): JSX.Element {
  const init = props.init;
  const [title, setTitle] = createSignal('');
  const [notes, setNotes] = createSignal('');
  const [checklist, setChecklist] = createSignal<ChecklistItem[]>([]);
  const [draft, setDraft] = createSignal('');
  const [tagDraft, setTagDraft] = createSignal('');
  const [showTagInput, setShowTagInput] = createSignal(false);
  const [tagIds, setTagIds] = createSignal<string[]>([]);
  // Magic Plus dropped at a spot in the Inbox or Someday is an explicit "put
  // it here": that one keeps the list. Every other new to-do starts on Today,
  // unless the caller brought a day (a timeline slot, an Upcoming date).
  const placedInList = !!init.orderKey && (init.destination.bucket === 'inbox' || init.destination.bucket === 'someday')
    && !init.startDate ? init.destination.bucket! : null;
  const [startDate, setStartDate] = createSignal<DateStr | null>(
    placedInList ? null : (init.startDate ?? currentDate()),
  );
  const [evening, setEvening] = createSignal(init.evening ?? false);
  // A dated to-do is never in the Inbox; picking Inbox (or No date) undates it
  const [bucket, setBucket] = createSignal<'inbox' | 'anytime' | 'someday'>(placedInList ?? 'anytime');
  const [deadline, setDeadline] = createSignal<DateStr | null>(null);
  const [dest, setDest] = createSignal<TaskDestination>(init.destination);
  const [sub, setSub] = createSignal<SubSheet>(null);
  /** Natural-language parsing for this entry; "Keep as text" turns it off. */
  const [natural, setNatural] = createSignal(true);

  let titleEl: HTMLTextAreaElement | undefined;
  let notesEl: HTMLTextAreaElement | undefined;
  let draftEl: HTMLInputElement | undefined;

  const tags = createLiveQuery(() => db.tags.toArray(), []);
  const projects = createLiveQuery(() => db.projects.toArray(), []);
  const areas = createLiveQuery(() => db.areas.toArray(), []);
  const allTasks = createLiveQuery(() => db.tasks.toArray(), []);
  const sprints = createLiveQuery(() => db.sprints.toArray(), []);
  /** An estimate taken from the "usually takes" hint. Typed ~45m still wins. */
  const [hintEstimate, setHintEstimate] = createSignal<number | null>(null);
  /** How long to-dos with these tags usually take, when nothing is estimated yet. */
  const usual = createMemo(() => {
    if (!insightsEnabled() || hintEstimate() !== null) return null;
    const parsed = parseShortSyntax(title(), projects(), currentDate());
    if (parsed.estimateMin) return null;
    const ids = [...tagIds()];
    for (const name of parsed.tagTitles) {
      const hit = tags().find((x) => x.title.toLowerCase() === name.toLowerCase());
      if (hit && !ids.includes(hit.id)) ids.push(hit.id);
    }
    const found = typicalMinutesForTags({ tasks: allTasks(), sprints: sprints(), tagIds: ids, today: currentDate() });
    if (!found) return null;
    const tag = tags().find((x) => x.id === found.tagId);
    return tag ? { ...found, tag: tag.title } : null;
  });

  let closeRequested = false;
  const close = () => {
    if (closeRequested) return;
    closeRequested = true;
    setQuickEntry(null);
  };

  const applyWhen = (when: When) => {
    const dated = () => { if (bucket() !== 'anytime') setBucket('anytime'); };
    switch (when.type) {
      case 'today': case 'morning': case 'afternoon':
        setStartDate(currentDate()); setEvening(false); dated(); break;
      case 'evening': setStartDate(currentDate()); setEvening(true); dated(); break;
      case 'date': setStartDate(when.date); setEvening(false); dated(); break;
      case 'someday': setStartDate(null); setEvening(false); setBucket('someday'); break;
      case 'anytime': setStartDate(null); setEvening(false); setBucket('anytime'); break;
      case 'clear': setStartDate(null); setEvening(false); if (bucket() === 'someday') setBucket('anytime'); break;
    }
  };

  /** The checklist as it will be saved: typed rows plus a half-typed one. */
  const finalChecklist = (): ChecklistItem[] => {
    const rows = checklist().filter((c) => c.title.trim() !== '');
    const d = (draftEl?.value ?? draft()).trim();
    return d ? [...rows, { id: nanoid(), title: d, completed: false }] : rows;
  };

  const save = async () => {
    const items = finalChecklist();
    if (!title().trim() && !notes().trim() && items.length === 0) {
      close();
      return;
    }
    let d = dest();
    haptic('success');
    // Short syntax (#tag +project @when !deadline ~estimate), from Super
    // Productivity's add-task bar. Tokens override the toolbar choices.
    const parsed = parseShortSyntax(title().trim(), projects(), currentDate());
    const finalTags = [...tagIds()];
    for (const name of parsed.tagTitles) {
      const hit = tags().find((x) => x.title.toLowerCase() === name.toLowerCase());
      const id = hit?.id ?? (await createTag(name));
      if (!finalTags.includes(id)) finalTags.push(id);
    }
    let sd = startDate();
    let ev = evening();
    let bk = bucket();
    const w = parsed.when;
    if (w?.type === 'today') { sd = currentDate(); ev = false; bk = 'anytime'; }
    else if (w?.type === 'evening') { sd = currentDate(); ev = true; bk = 'anytime'; }
    else if (w?.type === 'date') { sd = w.date; ev = false; bk = 'anytime'; }
    else if (w?.type === 'someday') { sd = null; ev = false; bk = 'someday'; }
    else if (w?.type === 'anytime') { sd = null; ev = false; bk = 'anytime'; }
    if (parsed.projectId && parsed.projectId !== d.projectId) {
      d = { projectId: parsed.projectId, headingId: null, areaId: null };
      if (bk === 'inbox') bk = 'anytime';
    }
    // Plain words next (TaskNotes-style): "tomorrow 3pm", "tue thu 7am 1h".
    // Sigil tokens above win where both speak.
    const nat = natural() ? parseNatural(parsed.title || title().trim(), currentDate()) : null;
    let slotTime = init.startTime && sd && !ev && sd === (init.startDate ?? null) ? init.startTime : null;
    let slotLen = slotTime ? (init.durationMin ?? null) : null;
    if (nat) {
      if (nat.date && !w) { sd = nat.date; ev = nat.evening; bk = 'anytime'; }
      if (nat.startTime) {
        if (!sd) { sd = currentDate(); bk = 'anytime'; }
        slotTime = nat.startTime;
        slotLen = nat.durationMin;
        ev = false;
      }
    }
    const id = await createTask({
      title: (nat?.title || parsed.title) || title().trim(),
      notes: notes(),
      checklist: items,
      tagIds: finalTags,
      startDate: sd,
      evening: ev,
      deadline: parsed.deadline ?? deadline(),
      bucket: bk,
      projectId: d.projectId ?? null,
      headingId: d.headingId ?? null,
      areaId: d.areaId ?? null,
      timeEstimateMin: parsed.estimateMin ?? nat?.estimateMin ?? hintEstimate(),
      // A slot from the timeline holds while the to-do keeps that day
      startTime: slotTime,
      durationMin: slotLen,
      ...(init.orderKey ? { orderKey: init.orderKey } : {}),
    });
    if (nat?.repeat) await makeRepeating(id, nat.repeat, currentDate());
    close();
  };

  const destLabel = createMemo(() => {
    const d = dest();
    if (d.projectId) return projects().find((p) => p.id === d.projectId)?.title ?? 'Project';
    if (d.areaId) return areas().find((a) => a.id === d.areaId)?.title ?? 'Area';
    if (bucket() === 'inbox') return 'Inbox';
    return 'No project';
  });
  const destIcon = (): JSX.Element => {
    const d = dest();
    if (d.projectId) return <Icon name="pie" size={15} color="var(--blue)" />;
    if (d.areaId) return <Icon name="hexagon" size={15} color="var(--teal)" />;
    if (bucket() === 'inbox') return <Icon name="inbox" size={15} color="var(--blue)" />;
    return <Icon name="layers" size={15} color="var(--text-secondary)" />;
  };

  const slot = () => {
    const m = init.startTime && startDate() === (init.startDate ?? null) ? parseHHMM(init.startTime) : null;
    return m === null ? '' : formatRange(m, Math.min(1440, m + (init.durationMin ?? DEFAULT_BLOCK_MIN)));
  };

  // ------------------------------------------------------------ date row --
  const tomorrow = () => addDays(currentDate(), 1);
  /** 0 Today · 1 Tomorrow · 2 another day (or Someday) · -1 no date. */
  const segment = createMemo(() => {
    const sd = startDate();
    if (sd && sd <= currentDate()) return 0;
    if (sd === tomorrow()) return 1;
    if (sd || bucket() === 'someday') return 2;
    return -1;
  });
  const pickLabel = createMemo(() => {
    const sd = startDate();
    if (segment() === 2) return sd ? formatRelative(sd, currentDate()) : 'Someday';
    return 'Date';
  });

  const segBtn = (
    idx: number,
    testid: string,
    label: () => string,
    icon: () => JSX.Element,
    onTap: () => void,
    aria?: string,
  ) => (
    <button
      data-testid={testid}
      aria-pressed={segment() === idx}
      aria-label={aria}
      onPointerDown={keepFocus}
      onClick={() => {
        haptic('tick');
        onTap();
      }}
      class="qe-seg"
      classList={{ 'qe-seg-on': segment() === idx }}
    >
      {icon()}
      <span class="qe-seg-label">{label()}</span>
    </button>
  );

  /** Pickers that list choices close the keyboard first, so their whole grid
   *  is on screen instead of half of it hiding behind the keys. */
  const openSub = (s: SubSheet) => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    setSub(s);
  };

  /** Toolbar buttons act on pointerdown-prevented taps: the default would move
   *  focus off the textarea, and on iOS that collapses the keyboard mid-entry. */
  const toolbarBtn = (icon: JSX.Element, label: string, active: () => boolean, onTap: () => void) => (
    <button
      class="pressable qe-tool"
      classList={{ 'qe-tool-on': active() }}
      onPointerDown={keepFocus}
      onClick={() => {
        haptic('tick');
        onTap();
      }}
      aria-label={label}
    >
      {icon}
    </button>
  );

  const addTag = async () => {
    const t = tagDraft().trim();
    if (!t) return;
    setTagDraft('');
    const existing = tags().find((x) => x.title.toLowerCase() === t.toLowerCase());
    const id = existing ? existing.id : await createTag(t);
    if (!tagIds().includes(id)) setTagIds([...tagIds(), id]);
  };

  // ------------------------------------------------------------ checklist --
  const commitDraft = () => {
    const v = (draftEl?.value ?? '').trim();
    if (!v) return false;
    setChecklist([...checklist(), { id: nanoid(), title: v, completed: false }]);
    if (draftEl) draftEl.value = '';
    setDraft('');
    haptic('tick');
    return true;
  };
  const focusDraft = () => draftEl?.focus();
  const focusNotesEnd = () => {
    if (!notesEl) return;
    notesEl.focus();
    const n = notesEl.value.length;
    notesEl.setSelectionRange(n, n);
  };
  const doneCount = () => checklist().filter((c) => c.completed).length;

  return (
    <>
      <FullScreenSheet onClose={close} label="New To-Do">
        {/* Header ---------------------------------------------------------- */}
        <div class="qe-header">
          <button class="pressable qe-cancel" onClick={close}>Cancel</button>
          <div class="qe-header-title">New To-Do</div>
          <button
            class="pressable qe-save"
            classList={{ 'qe-save-ready': title().trim() !== '' }}
            data-testid="quick-entry-save"
            onPointerDown={keepFocus}
            onClick={() => void save()}
          >
            Save
          </button>
        </div>

        {/* Body ------------------------------------------------------------ */}
        <div data-quick-entry class="qe-body">
          <div class="qe-title-row">
            <span class="qe-title-check" aria-hidden="true" />
            <AutoTextarea
              ref={(el) => (titleEl = el)}
              value={title()}
              onInput={setTitle}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void save();
                }
              }}
              placeholder="New To-Do"
              enterkeyhint="done"
              autofocus
              class="qe-title"
            />
          </div>

          <TokenSuggestions
            title={title()}
            tags={tags()}
            projects={projects()}
            onPick={setTitle}
          />
          <Show when={hasShortSyntax(title()) || parseNatural(parseShortSyntax(title(), projects(), currentDate()).title, currentDate()).recognised.length > 0}>
            {(() => {
              const p = () => parseShortSyntax(title(), projects(), currentDate());
              const nat = () => parseNatural(p().title, currentDate());
              const bits = () => {
                const out: string[] = [];
                const x = p();
                for (const t of x.tagTitles) out.push(`#${t}`);
                if (x.projectId) out.push(`→ ${projects().find((pr) => pr.id === x.projectId)?.title ?? 'Project'}`);
                if (x.when) out.push(x.when.type === 'date' ? formatRelative(x.when.date, currentDate()) : x.when.type === 'evening' ? 'This Evening' : x.when.type[0]!.toUpperCase() + x.when.type.slice(1));
                if (x.deadline) out.push(`⚑ ${formatRelative(x.deadline, currentDate())}`);
                if (x.estimateMin) out.push(`⌛ ${formatDuration(x.estimateMin * 60)}`);
                return out;
              };
              const natBits = () => (natural() ? nat().recognised : []);
              return (
                <Show when={bits().length + nat().recognised.length > 0}>
                  <div style={{ display: 'flex', 'align-items': 'baseline', gap: '10px', padding: '0 0 8px 32px', 'flex-wrap': 'wrap' }}>
                    <div data-testid="short-syntax-preview" style={{ 'font-size': 'calc(13px * var(--ts))', color: 'var(--blue)', 'font-weight': 'var(--fw-500)', flex: '1', 'min-width': '0' }}>
                      {[...bits(), ...natBits()].join('  ·  ') || 'Kept as text'}
                    </div>
                    <Show when={nat().recognised.length > 0}>
                      <button
                        data-testid="nl-toggle"
                        aria-pressed={!natural()}
                        onPointerDown={keepFocus}
                        onClick={() => setNatural(!natural())}
                        style={{ 'font-size': 'calc(12px * var(--ts))', 'font-weight': 'var(--fw-600)', color: 'var(--text-secondary)', padding: '2px 0' }}
                      >
                        {natural() ? 'Keep as text' : 'Read the words'}
                      </button>
                    </Show>
                  </div>
                </Show>
              );
            })()}
          </Show>

          <Show when={usual()}>
            {(u) => (
              <div data-testid="qe-usual" class="rise" style={{ display: 'flex', 'align-items': 'center', gap: '8px', padding: '0 0 8px 32px', 'font-size': 'calc(13px * var(--ts))', color: 'var(--text-secondary)' }}>
                <Icon name="sparkle" size={12} color="var(--purple)" />
                <span style={{ flex: '1', 'min-width': '0' }}>#{u().tag} usually takes about {formatDuration(u().minutes * 60)}</span>
                <button
                  data-testid="qe-usual-use"
                  onPointerDown={keepFocus}
                  onClick={() => setHintEstimate(u().minutes)}
                  style={{ color: 'var(--blue)', 'font-weight': 'var(--fw-600)' }}
                >
                  Use
                </button>
              </div>
            )}
          </Show>

          <Show when={tagIds().length > 0 || deadline() || slot() || hintEstimate() !== null}>
            <div class="rise qe-chips">
              <Show when={hintEstimate() !== null}>
                <button class="pressable qe-chip" data-testid="qe-estimate" aria-label="Remove estimate" onClick={() => setHintEstimate(null)}>
                  <Icon name="hourglass" size={13} color="var(--blue)" />
                  {formatDuration(hintEstimate()! * 60)}
                </button>
              </Show>
              <Show when={slot()}>
                <span class="qe-chip" data-testid="qe-slot">
                  <Icon name="clock" size={13} color="var(--blue)" />
                  {slot()}
                </span>
              </Show>
              <Show when={deadline()}>
                <button class="pressable qe-chip" onClick={() => openSub('deadline')}>
                  <Icon name="flag" size={13} color="var(--red)" />
                  Due {formatRelative(deadline()!, currentDate())}
                </button>
              </Show>
              {tagIds().map((id) => {
                const tag = tags().find((t) => t.id === id);
                return tag ? (
                  <TagPill title={tag.title} onClick={() => setTagIds(tagIds().filter((x) => x !== id))} />
                ) : null;
              })}
            </div>
          </Show>

          <Show when={showTagInput()}>
            <div class="rise" style={{ display: 'flex', gap: '8px', padding: '0 0 10px 32px' }}>
              <SyncedInput
                value={tagDraft()}
                onInput={setTagDraft}
                onKeyDown={(e) => e.key === 'Enter' && void addTag()}
                placeholder="Add tag…"
                style={{ flex: '1', padding: '8px 12px', 'border-radius': '10px', background: 'var(--bg-inset)', 'font-size': 'calc(15px * var(--ts))' }}
              />
              <button class="pressable" onClick={() => void addTag()} style={{ color: 'var(--blue)', 'font-weight': 'var(--fw-600)' }}>
                Add
              </button>
            </div>
          </Show>

          {/* Notes: always there, and the whole empty area below the content
              also lands in it, so there is no small target to hunt for. */}
          <div class="qe-notes-wrap">
            <AutoTextarea
              ref={(el) => (notesEl = el)}
              class="notes-type qe-notes"
              value={notes()}
              onInput={setNotes}
              placeholder="Notes"
              rows={2}
            />
          </div>

          {/* Checklist: rows, then a live field for the next sub-item. Return
              adds it and stays put, so a list is typed in one go. */}
          <div class="qe-checklist" data-testid="qe-checklist">
            <div class="qe-checklist-head">
              <Icon name="checklist" size={14} />
              <span>Checklist</span>
              <Show when={checklist().length > 0}>
                <span class="qe-count">{doneCount()}/{checklist().length}</span>
              </Show>
            </div>
            <ChecklistEditor
              items={checklist()}
              onChange={setChecklist}
              hideAdd
              onExitEnd={focusDraft}
            />
            <label class="qe-add-row">
              <span class="qe-add-dot" aria-hidden="true">
                <Icon name="plus" size={11} strokeWidth={2.6} />
              </span>
              <input
                ref={(el) => (draftEl = el)}
                data-testid="qe-checklist-new"
                class="qe-add-input"
                placeholder={checklist().length ? 'Add another' : 'Add a sub-item'}
                enterkeyhint="next"
                onInput={(e) => setDraft(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitDraft();
                  } else if (e.key === 'Backspace' && e.currentTarget.value === '') {
                    const last = checklist()[checklist().length - 1];
                    if (last) {
                      e.preventDefault();
                      document.querySelector<HTMLInputElement>(`input[data-checklist-id="${last.id}"]`)?.focus();
                    }
                  }
                }}
                onBlur={() => commitDraft()}
              />
            </label>
          </div>

          <div class="qe-filler" onClick={focusNotesEnd} />
        </div>

        {/* Date row + list + tools ------------------------------------------- */}
        <div class="qe-dock">
          <div class="qe-segs" role="group" aria-label="When">
            <div
              class="qe-seg-pill"
              style={{
                transform: `translateX(${Math.max(0, segment()) * 100}%)`,
                opacity: segment() < 0 ? '0' : '1',
              }}
            />
            {segBtn(0, 'qe-when-today',
              () => (evening() && segment() === 0 ? 'Tonight' : 'Today'),
              () => (evening() && segment() === 0
                ? <Icon name="moon" size={15} color="var(--purple)" />
                : <Icon name="star" size={15} color="var(--yellow)" />),
              () => applyWhen({ type: 'today' }))}
            {segBtn(1, 'qe-when-tomorrow',
              () => 'Tomorrow',
              () => <Icon name="sunrise" size={15} color="var(--yellow-deep)" />,
              () => applyWhen({ type: 'date', date: tomorrow() }))}
            {segBtn(2, 'qe-when-pick',
              pickLabel,
              () => (segment() === 2 && !startDate()
                ? <Icon name="archive" size={15} color="var(--tan)" />
                : <Icon name="calendar" size={15} color="var(--red)" />),
              () => openSub('date'),
              'When')}
          </div>

          <div class="qe-toolbar">
            <button
              class="pressable qe-list"
              data-testid="qe-list"
              aria-label={`List: ${destLabel()}`}
              onPointerDown={keepFocus}
              onClick={() => openSub('dest')}
            >
              {destIcon()}
              <span class="qe-list-label">{destLabel()}</span>
              <Icon name="chevron-down" size={12} />
            </button>
            <div style={{ flex: '1' }} />
            {toolbarBtn(<Icon name="flag" size={20} />, 'Deadline', () => !!deadline(), () => openSub('deadline'))}
            {toolbarBtn(<Icon name="tag" size={20} />, 'Tags', () => tagIds().length > 0 || showTagInput(), () => setShowTagInput(!showTagInput()))}
            {toolbarBtn(<Icon name="checklist" size={20} />, 'Checklist', () => checklist().length > 0, focusDraft)}
            {toolbarBtn(<Icon name="notes" size={20} />, 'Notes', () => notes() !== '', focusNotesEnd)}
          </div>
        </div>
      </FullScreenSheet>

      <Show when={sub() === 'date'}>
        <DateSheet
          startDate={startDate()}
          evening={evening()}
          someday={bucket() === 'someday'}
          onPick={(w) => {
            applyWhen(w);
            haptic('tick');
          }}
          onClose={() => {
            setSub(null);
            titleEl && !title() && titleEl.focus();
          }}
        />
      </Show>
      <Show when={sub() === 'deadline'}>
        <DeadlineSheet value={deadline()} onChange={setDeadline} onClose={() => setSub(null)} />
      </Show>
      <Show when={sub() === 'dest'}>
        <DestinationSheet
          title="List"
          options={destinationOptions(projects(), areas(), allTasks())}
          isSelected={(d) =>
            d.projectId ? d.projectId === dest().projectId
            : d.areaId ? d.areaId === dest().areaId
            : d.bucket === 'inbox' ? bucket() === 'inbox' && !dest().projectId && !dest().areaId
            : !dest().projectId && !dest().areaId && bucket() !== 'inbox'}
          onPick={(d) => {
            setDest(d);
            if (d.bucket === 'inbox') {
              // The Inbox holds what is not planned yet
              setBucket('inbox');
              setStartDate(null);
              setEvening(false);
            } else if (bucket() === 'inbox') setBucket('anytime');
          }}
          onClose={() => setSub(null)}
        />
      </Show>
    </>
  );
}

/** The calendar behind the date segment: a month grid first, since picking a
 *  day is why it was opened, then the few choices that aren't a day. */
function DateSheet(props: {
  startDate: DateStr | null;
  evening: boolean;
  someday: boolean;
  onPick: (when: When) => void;
  onClose: () => void;
}): JSX.Element {
  let closeSheet: (() => void) | null = null;
  const pick = (w: When) => {
    props.onPick(w);
    // Let the selection show for a beat, then slide away
    setTimeout(() => (closeSheet ? closeSheet() : props.onClose()), 140);
  };
  const today = () => currentDate();
  const quick = (label: string, testid: string, icon: JSX.Element, on: boolean, w: When) => (
    <button
      class="pressable qe-date-quick"
      classList={{ 'qe-date-quick-on': on }}
      data-testid={testid}
      onClick={() => pick(w)}
    >
      {icon}
      {label}
    </button>
  );
  return (
    <Sheet onClose={props.onClose} dragAnywhere closeRef={(fn) => (closeSheet = fn)}>
      <SheetTitle>Choose a day</SheetTitle>
      <div data-testid="qe-date-sheet">
        <MonthGrid
          selected={props.startDate && !props.evening ? (props.startDate < today() ? today() : props.startDate) : null}
          initialMonth={props.startDate && props.startDate > today() ? props.startDate.slice(0, 7) : undefined}
          onSelect={(d) => pick(d <= today() ? { type: 'today' } : { type: 'date', date: d })}
        />
        <div class="qe-date-quicks">
          {quick('Tonight', 'qe-date-tonight', <Icon name="moon" size={15} color="var(--purple)" />, props.evening, { type: 'evening' })}
          {quick('Someday', 'qe-date-someday', <Icon name="archive" size={15} color="var(--tan)" />, props.someday, { type: 'someday' })}
          {quick('No date', 'qe-date-none', <Icon name="close" size={14} color="var(--text-secondary)" />, !props.startDate && !props.someday, { type: 'clear' })}
        </div>
      </div>
      <div style={{ height: '10px' }} />
    </Sheet>
  );
}

export { updateTask };
