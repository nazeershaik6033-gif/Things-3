import { db } from '../db/db';
import { markStickyReminded } from '../db/stickyMutations';
import { dueReminders, stickyTitle } from '../domain/stickies';
import { showToast } from './focusState';
import { haptic } from './motion';
import { push } from './navigation';

/** Sticky note reminders while the app is open: a toast you can tap to open
 *  the note, and a system notification when allowed. Each fires once. A
 *  reminder that came due while the app was closed shows when it next opens,
 *  if it was within the last 12 hours — a note is still worth seeing late.
 *  For a ring while closed, the Remind sheet hands it to iOS Calendar. */
const CATCH_UP_MS = 12 * 60 * 60_000;

export function startStickyReminders(): () => void {
  let last = Date.now() - CATCH_UP_MS;
  const tick = async () => {
    const now = Date.now();
    const from = last;
    last = now;
    const open = await db.stickyNotes.where('status').equals('open').toArray();
    for (const n of dueReminders(open, from, now)) {
      await markStickyReminded(n.id);
      const title = stickyTitle(n.text) || 'Sticky note';
      haptic('success');
      showToast(`📝 ${title}`, 7000, { label: 'Open', run: () => push({ name: 'stickies', focus: n.id }) });
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        try {
          new Notification(title, { body: n.text.split('\n').slice(1).join(' ').trim() || 'Sticky note reminder', tag: `sticky-${n.id}` });
        } catch {
          /* some platforms only allow notifications from a service worker */
        }
      }
    }
  };
  void tick();
  const id = setInterval(() => void tick(), 20_000);
  return () => clearInterval(id);
}
