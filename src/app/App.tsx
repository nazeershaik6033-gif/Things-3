import { createEffect, For, on, onCleanup, onMount, Show, type JSX } from 'solid-js';
import {
  edgeBack, registerScreen, startNavigation, stack, unregisterScreen,
  type Route, type StackEntry,
} from './navigation';
import { startDateTicker } from './currentDate';
import { startTheme } from './theme';
import { startCalendarSync } from './calendar';
import { startMotion } from './motion';
import { startSettings } from './settings';
import { startInsights } from './insights';
import { startCoach } from './coach';
import { startHomeLayout } from './homeLayout';
import { startTextPrefs } from './textPrefs';
import { startFocusClock } from './pomodoro';
import { FocusTimerMiniBar, FocusTimerOverlay } from '../components/PomodoroTimer';
import { startReminders } from './reminders';
import { startRoutineReminders } from './routineReminders';
import { createPan } from '../gestures/createPan';
import { closeOpenRow } from '../gestures/arbiter';
import { endSelecting, setExpandedTaskId, expandedTaskId } from './uiState';
import { HomeScreen } from '../screens/HomeScreen';
import { SmartListScreen } from '../screens/SmartListScreen';
import { ProjectScreen } from '../screens/ProjectScreen';
import { AreaScreen } from '../screens/AreaScreen';
import { TagScreen } from '../screens/TagScreen';
import { LogbookScreen } from '../screens/LogbookScreen';
import { TrashScreen } from '../screens/TrashScreen';
import { CalendarScreen } from '../screens/CalendarScreen';
import { RoutineScreen } from '../screens/RoutineScreen';
import { MyRoutineScreen } from '../screens/MyRoutineScreen';
import { BeliefsScreen } from '../screens/BeliefsScreen';
import { TargetScreen } from '../screens/TargetScreen';
import { SettingsScreen } from '../screens/SettingsScreen';
import { BoardsScreen } from '../screens/BoardsScreen';
import { BoardScreen } from '../screens/BoardScreen';
import { BoardCalendarScreen } from '../screens/BoardCalendarScreen';
import { CardScreen } from '../screens/CardScreen';
import { FocusScreen } from '../screens/FocusScreen';
import { WorklogScreen } from '../screens/WorklogScreen';
import { FinishDayScreen } from '../screens/FinishDayScreen';
import { CountersScreen } from '../screens/CountersScreen';
import { PlannerScreen } from '../screens/PlannerScreen';
import { CanDoNowScreen, DayNoteScreen, SavedViewScreen, WeeklyReviewScreen } from '../screens/WorkflowScreens';
import { TrackerBar } from '../components/TimeControls';
import { startRepeats, startTimeTracking } from './timeTracking';
import { startUndoKeys } from './undo';
import { startAlertSettings, startCalendarViewSettings, startPlannerSettings } from './planner';
import { startTaskNudges } from './taskAlerts';
import { startStickyReminders } from './stickyReminders';
import { startWorkflow } from './workflow';
import { FocusSprint } from '../components/FocusSprint';
import { Toast } from '../ui/Toast';
import { SelectionBar } from '../components/Selection';
import { SearchOverlay } from '../screens/SearchOverlay';
import { QuickEntry } from '../components/QuickEntry';
import { StickiesScreen } from '../screens/StickiesScreen';
import { InstallCoachMark } from '../components/InstallCoachMark';
import { CompletionPromptHost } from '../components/CompletionDatePrompt';
import { ScreenKeyContext } from './screenContext';

function ScreenFor(props: { route: Route }): JSX.Element {
  const r = props.route;
  switch (r.name) {
    case 'home': return <HomeScreen />;
    case 'list':
      if (r.list === 'logbook') return <LogbookScreen />;
      if (r.list === 'trash') return <TrashScreen />;
      return <SmartListScreen list={r.list} />;
    case 'project': return <ProjectScreen id={r.id} />;
    case 'area': return <AreaScreen id={r.id} />;
    case 'tag': return <TagScreen id={r.id} />;
    case 'calendar': return <CalendarScreen />;
    case 'routine': return <RoutineScreen />;
    case 'myroutine': return <MyRoutineScreen />;
    case 'target': return <TargetScreen />;
    case 'beliefs': return <BeliefsScreen />;
    case 'settings': return <SettingsScreen group={r.group} section={r.section} />;
    case 'boards': return <BoardsScreen />;
    case 'board': return <BoardScreen id={r.id} />;
    case 'boardCalendar': return <BoardCalendarScreen id={r.id} />;
    case 'card': return <CardScreen id={r.id} />;
    case 'focus': return <FocusScreen />;
    case 'worklog': return <WorklogScreen />;
    case 'finishDay': return <FinishDayScreen />;
    case 'counters': return <CountersScreen />;
    case 'planner': return <PlannerScreen />;
    case 'cando': return <CanDoNowScreen />;
    case 'note': return <DayNoteScreen date={r.key} />;
    case 'review': return <WeeklyReviewScreen />;
    case 'view': return <SavedViewScreen id={r.id} />;
    case 'stickies': return <StickiesScreen focus={r.focus} />;
  }
}

function ScreenWrapper(props: { entry: StackEntry }): JSX.Element {
  let el!: HTMLDivElement;
  onMount(() => registerScreen(props.entry.key, el));
  onCleanup(() => unregisterScreen(props.entry.key));
  return (
    <ScreenKeyContext.Provider value={props.entry.key}>
      <div ref={el} class="screen" data-route={props.entry.route.name}>
        <ScreenFor route={props.entry.route} />
        <div class="screen-dim" aria-hidden="true" />
      </div>
    </ScreenKeyContext.Provider>
  );
}

export function App(): JSX.Element {
  let root!: HTMLDivElement;

  onMount(() => {
    startMotion();
    startTheme();
    startDateTicker();
    void startSettings();
    void startInsights();
    void startCoach();
    void startHomeLayout();
    void startTextPrefs();
    void startPlannerSettings();
    void startAlertSettings();
    void startCalendarViewSettings();
    onCleanup(startTaskNudges());
    onCleanup(startStickyReminders());
    onCleanup(startWorkflow());
    startNavigation();
    // Leaving a list ends a selection made in it
    createEffect(on(() => stack().length, () => endSelecting(), { defer: true }));
    startCalendarSync();
    startFocusClock();
    startReminders();
    startRoutineReminders();
    void startTimeTracking();
    startRepeats();
    onCleanup(startUndoKeys());
    void navigator.storage?.persist?.();

    // Left-edge swipe-back, scrubbing the same spring the back button uses
    const cleanup = createPan(root, {
      axis: 'x',
      leftEdge: 28,
      canStart: () => edgeBack.canStart(),
      onStart: () => {
        closeOpenRow();
        setExpandedTaskId(null);
      },
      onMove: (dx) => edgeBack.move(dx),
      onEnd: (vx, _vy, dx) => edgeBack.end(dx, vx),
      onCancel: () => edgeBack.end(0, 0),
    });
    onCleanup(cleanup);

    // Any tap outside an open swipe-row closes it
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('[data-task-card]') && expandedTaskId() !== null) {
        // backdrop handles its own click; this catches scroll starts etc.
      }
      if (!target.closest('.task-row')) closeOpenRow();
    };
    document.addEventListener('pointerdown', onPointerDown);
    onCleanup(() => document.removeEventListener('pointerdown', onPointerDown));
  });

  return (
    <div ref={root} style={{ height: '100%', position: 'relative', overflow: 'hidden' }}>
      <For each={stack()}>{(entry) => <ScreenWrapper entry={entry} />}</For>
      <SearchOverlay />
      <QuickEntry />
      <CompletionPromptHost />
      <FocusSprint />
      <SelectionBar />
      <Toast />
      <InstallCoachMark />
      <TrackerBar />
      <FocusTimerMiniBar />
      <FocusTimerOverlay />
    </div>
  );
}
