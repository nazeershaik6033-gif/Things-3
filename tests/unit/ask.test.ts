/**
 * @vitest-environment happy-dom
 * The app half (askHistory) uses fetch and toasts.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/db';
import { newTask } from '../../src/db/mutations';
import type { DateStr, Task } from '../../src/db/models';
import {
  askMessages, contextRows, dateRange, keywords, looksLikeQuestion, parseAnswer, retrieve, type AskData,
} from '../../src/domain/insights/ask';
import { askHistory, planAsk } from '../../src/app/ask';
import { startCoach, updateCoach } from '../../src/app/coach';
import { updateAiConfig } from '../../src/app/settings';

const TODAY = '2026-12-17'; // a Thursday
const at = (d: DateStr, hhmm = '12:00') => new Date(`${d}T${hhmm}:00`).getTime();

function data(tasks: Task[], p: Partial<AskData> = {}): AskData {
  return {
    tasks,
    projects: [{ id: 'p', title: 'Taxes 2026' } as AskData['projects'][number]],
    areas: [],
    tags: [{ id: 'fin', title: 'finance', orderKey: 'a', parentId: null }],
    sprints: [],
    events: [],
    dayNotes: [],
    ...p,
  };
}

const taxReturn = newTask({
  id: 'tax', title: 'File the tax return', status: 'completed', completedAt: at('2026-11-20'), createdAt: at('2026-11-01'),
  projectId: 'p', tagIds: ['fin'], timeEstimateMin: 60, notes: 'Used the accountant’s checklist',
  timeSpent: { '2026-11-18': 45 * 60, '2026-11-20': 75 * 60 },
});
const receipts = newTask({ id: 'rec', title: 'Collect receipts', status: 'completed', completedAt: at('2026-11-10'), createdAt: at('2026-11-01'), projectId: 'p' });
const groceries = newTask({ id: 'gro', title: 'Buy groceries', status: 'completed', completedAt: at('2026-12-15'), createdAt: at('2026-12-15') });
const gym = newTask({ id: 'gym', title: 'Gym session', status: 'open', createdAt: at('2026-12-10'), startDate: '2026-12-18' });

describe('ask: understanding the question', () => {
  it('keeps the words that matter, lightly stemmed', () => {
    expect(keywords('When did I last work on the tax returns, and how long did it take?')).toEqual(['tax', 'return']);
    expect(keywords('What did I finish last week?')).toEqual([]);
  });

  it('reads the dates a question names', () => {
    expect(dateRange('what did I do yesterday', TODAY)).toEqual({ from: '2026-12-16', to: '2026-12-16', label: 'yesterday' });
    expect(dateRange('what did I finish last week?', TODAY)).toEqual({ from: '2026-12-07', to: '2026-12-13', label: 'last week' });
    expect(dateRange('this month', TODAY)).toEqual({ from: '2026-12-01', to: TODAY, label: 'this month' });
    expect(dateRange('last month', TODAY)).toEqual({ from: '2026-11-01', to: '2026-11-30', label: 'last month' });
    expect(dateRange('in the past 10 days', TODAY)).toEqual({ from: '2026-12-08', to: TODAY, label: 'the last 10 days' });
    expect(dateRange('what happened in november', TODAY)).toMatchObject({ from: '2026-11-01', to: '2026-11-30' });
    expect(dateRange('what happened in december', '2026-03-05')).toMatchObject({ from: '2025-12-01', to: '2025-12-31' });
    expect(dateRange('tax return', TODAY)).toBeNull();
  });

  it('knows a question from a search', () => {
    expect(looksLikeQuestion('tax')).toBe(false);
    expect(looksLikeQuestion('tax return?')).toBe(true);
    expect(looksLikeQuestion('when did I do taxes')).toBe(true);
  });
});

describe('ask: finding the rows', () => {
  it('ranks title matches over tags, projects and notes', () => {
    const notesOnly = newTask({ id: 'n', title: 'Call Sam', notes: 'about the tax thing', status: 'completed', completedAt: at('2026-12-01') });
    const found = retrieve('how long did the tax return take?', data([groceries, receipts, notesOnly, taxReturn]), TODAY, false);
    expect(found.tasks.map((t) => t.id)).toEqual(['tax', 'rec', 'n']); // rec matches via its project, "Taxes 2026"
  });

  it('a question only about a time brings what happened then', () => {
    const found = retrieve('what did I get done in november?', data([taxReturn, receipts, groceries, gym]), TODAY, false);
    expect(found.tasks.map((t) => t.id)).toEqual(['tax', 'rec']);
    expect(found.range!.label).toBe('November');
    expect(retrieve('hmm what about it', data([taxReturn]), TODAY, false).tasks).toEqual([]);
  });

  it('sends titles, dates and time, but notes only when allowed, under refs', () => {
    const d = data([taxReturn], {
      events: [{ id: 'e', taskId: 'tax', at: at('2026-11-05'), kind: 'rescheduled', from: '2026-11-05', to: '2026-11-12' }],
      dayNotes: [{ key: '2026-11-20', text: 'Tax return finally filed!', updatedAt: 0 }],
    });
    const plain = contextRows(retrieve('tax return', d, TODAY, false), d, false);
    expect(plain.rows).toEqual([{
      ref: 'r1', title: 'File the tax return', status: 'done', created: '2026-11-01', finished: '2026-11-20', in: 'Taxes 2026',
      tags: ['finance'], estimateMin: 60, trackedMin: 120, workedOn: ['2026-11-18', '2026-11-20'], postponed: 1,
    }]);
    expect(plain.notes).toEqual([]);
    expect(JSON.stringify(plain)).not.toContain('checklist');
    expect(plain.refs.get('r1')).toBe('tax');

    const withNotes = contextRows(retrieve('tax return', d, TODAY, true), d, true);
    expect(withNotes.rows[0]!.notes).toBe('Used the accountant’s checklist');
    expect(withNotes.notes).toEqual([{ ref: 'n1', date: '2026-11-20', text: 'Tax return finally filed!' }]);
    expect(withNotes.refs.get('n1')).toBe('note:2026-11-20');

    const noTitles = contextRows(retrieve('tax return', d, TODAY, false), d, false, false);
    expect(noTitles.rows[0]!.title).toBeUndefined();
    expect(noTitles.rows[0]).toMatchObject({ ref: 'r1', finished: '2026-11-20', trackedMin: 120 });
    expect(JSON.stringify(noTitles)).not.toContain('File the tax return');
  });

  it('the prompt asks for citations and carries only the rows', () => {
    const d = data([taxReturn, groceries]);
    const ctx = contextRows(retrieve('tax return', d, TODAY, false), d, false);
    const [sys, user] = askMessages('When did I file it?', TODAY, ctx);
    expect(sys!.content).toContain('[r3]');
    expect(user!.content).toContain('Today is 2026-12-17');
    expect(user!.content).toContain('File the tax return');
    expect(user!.content).not.toContain('Buy groceries');
  });
});

describe('ask: reading the answer', () => {
  const refs = new Map([['r1', 'tax'], ['r2', 'rec'], ['n1', 'note:2026-11-20']]);

  it('turns citations into links, and drops refs that were never sent', () => {
    const { parts, cited } = parseAnswer('You filed it on Nov 20 [r1], after the receipts [r2, n1]. Also [r9].', refs);
    expect(parts).toEqual([
      { kind: 'text', text: 'You filed it on Nov 20 ' },
      { kind: 'ref', ref: 'r1', id: 'tax' },
      { kind: 'text', text: ', after the receipts ' },
      { kind: 'ref', ref: 'r2', id: 'rec' },
      { kind: 'ref', ref: 'n1', id: 'note:2026-11-20' },
      { kind: 'text', text: '. Also.' },
    ]);
    expect(cited).toEqual(['tax', 'rec', 'note:2026-11-20']);
    expect(parseAnswer('No idea.', refs)).toEqual({ parts: [{ kind: 'text', text: 'No idea.' }], cited: [] });
  });
});

describe('ask: end to end with a stubbed provider', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    await updateAiConfig({ provider: 'gemini', geminiKey: 'k' });
    await updateCoach({ enabled: true, titles: false, notes: false });
    await startCoach();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('sends only the matching rows, without titles by default, and links the answer back', async () => {
    let body = '';
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => {
      body = String(init.body);
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'You filed it on 2026-11-20 [r1].' }] } }] }), { status: 200 });
    }));
    const plan = planAsk('when did I file the tax return?', data([taxReturn, groceries, gym]), TODAY);
    expect(plan.rows.map((r) => r.ref)).toEqual(['r1']);
    expect(plan.withTitles).toBe(false);
    const a = await askHistory(plan, undefined, TODAY);
    expect(body).toContain('2026-11-20');
    expect(body).not.toContain('File the tax return'); // titles are off
    expect(body).not.toContain('Buy groceries');
    expect(body).not.toContain('Gym session');
    expect(body).not.toContain('checklist'); // notes are off
    expect(a!.cited).toEqual(['tax']);
    expect(a!.provider).toBe('Gemini 2.5 Flash');

    await updateCoach({ titles: true });
    await askHistory(planAsk('when did I file the tax return?', data([taxReturn]), TODAY), undefined, TODAY);
    expect(body).toContain('File the tax return');
  });
});
