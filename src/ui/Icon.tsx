import { type JSX, Show } from 'solid-js';

/** Hand-drawn icon set (original artwork, no third-party assets). All glyphs
 *  inherit currentColor so themes tint them for free. */

export type IconName =
  | 'inbox' | 'star' | 'calendar' | 'layers' | 'archive' | 'logbook' | 'trash'
  | 'hexagon' | 'pie' | 'search' | 'settings' | 'plus' | 'moon' | 'flag'
  | 'chevron-left' | 'chevron-right' | 'ellipsis' | 'tag' | 'checklist'
  | 'notes' | 'arrow-move' | 'close' | 'check' | 'restore' | 'heading'
  | 'export' | 'import' | 'link' | 'bell' | 'sunrise' | 'sun' | 'pencil'
  | 'board' | 'clock' | 'comment' | 'repeat' | 'flame' | 'grip'
  | 'chart' | 'sparkle' | 'send' | 'rss' | 'play' | 'snooze'
  | 'bolt' | 'battery' | 'mountain' | 'timer' | 'target' | 'chevron-down' | 'start'
  | 'pause' | 'resume' | 'tally' | 'hourglass' | 'sticky' | 'pin';

/** Factories, not elements: Solid JSX creates real DOM nodes, so a shared
 *  element would be MOVED between icons instead of rendered in each. */
const PATHS: Record<IconName, () => JSX.Element> = {
  inbox: () => (
    <>
      <path d="M4.5 5.5h15a1 1 0 0 1 .96.72l2 7.28v5a2 2 0 0 1-2 2h-17a2 2 0 0 1-2-2v-5l2.04-7.28a1 1 0 0 1 1-.72Z" fill="currentColor" opacity="0.25" stroke="none" />
      <path d="M2.5 13.5 4.54 6.22a1 1 0 0 1 .96-.72h13a1 1 0 0 1 .96.72l2.04 7.28v5a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2v-5Z" />
      <path d="M2.5 13.5h5.1a1 1 0 0 1 1 .88 3.4 3.4 0 0 0 6.8 0 1 1 0 0 1 1-.88h5.1" />
    </>
  ),
  star: () => (
    <path
      d="M12 2.8 14.7 8.6l6.3.8-4.6 4.3 1.2 6.2L12 16.9 6.4 19.9l1.2-6.2L3 9.4l6.3-.8L12 2.8Z"
      fill="currentColor"
      stroke="currentColor"
      stroke-linejoin="round"
    />
  ),
  bell: () => (
    <>
      <path d="M12 3a6 6 0 0 0-6 6v3.2c0 .9-.4 1.8-1 2.5l-1 1.1h16l-1-1.1c-.6-.7-1-1.6-1-2.5V9a6 6 0 0 0-6-6z" stroke-linejoin="round" />
      <path d="M9.5 18.8a2.6 2.6 0 0 0 5 0" stroke-linecap="round" />
    </>
  ),
  calendar: () => (
    <>
      <rect x="3" y="5" width="18" height="16" rx="2.5" fill="currentColor" opacity="0.22" stroke="none" />
      <rect x="3" y="5" width="18" height="16" rx="2.5" />
      <path d="M3 9.5h18" />
      <path d="M8 2.8v3.4M16 2.8v3.4" stroke-linecap="round" />
    </>
  ),
  layers: () => (
    <>
      <path d="m12 3.2 9 4.6-9 4.6-9-4.6 9-4.6Z" fill="currentColor" opacity="0.25" stroke="none" />
      <path d="m12 3.2 9 4.6-9 4.6-9-4.6 9-4.6Z" stroke-linejoin="round" />
      <path d="m4.4 11.5 7.6 3.9 7.6-3.9M4.4 15.6l7.6 3.9 7.6-3.9" stroke-linejoin="round" />
    </>
  ),
  archive: () => (
    <>
      <rect x="2.8" y="4" width="18.4" height="5" rx="1.4" fill="currentColor" opacity="0.25" stroke="none" />
      <rect x="2.8" y="4" width="18.4" height="5" rx="1.4" />
      <path d="M4.6 9v9a2 2 0 0 0 2 2h10.8a2 2 0 0 0 2-2V9" />
      <path d="M9.5 12.8h5" stroke-linecap="round" />
    </>
  ),
  logbook: () => (
    <>
      <path d="M5 4.5A2.5 2.5 0 0 1 7.5 2H19v17.5H7.5A2.5 2.5 0 0 0 5 22V4.5Z" fill="currentColor" opacity="0.22" stroke="none" />
      <path d="M5 19.5V4.5A2.5 2.5 0 0 1 7.5 2H19v17.5M5 19.5A2.5 2.5 0 0 1 7.5 17H19M5 19.5A2.5 2.5 0 0 0 7.5 22H19" />
      <path d="m9.2 9 2.2 2.2 4-4.4" stroke-linecap="round" stroke-linejoin="round" />
    </>
  ),
  trash: () => (
    <>
      <path d="M4 6.5h16M9.5 4h5M6 6.5l.9 13a2 2 0 0 0 2 1.9h6.2a2 2 0 0 0 2-1.9l.9-13" stroke-linecap="round" />
      <path d="M9.8 10.5v7M14.2 10.5v7" stroke-linecap="round" />
    </>
  ),
  hexagon: () => (
    <path d="M12 2.9 19.8 7.4v9.2L12 21.1 4.2 16.6V7.4L12 2.9Z" stroke-width="1.4" stroke-linejoin="round" />
  ),
  pie: () => <circle cx="12" cy="12" r="8.5" stroke-width="1.6" />,
  search: () => (
    <>
      <circle cx="10.5" cy="10.5" r="6.7" />
      <path d="m15.5 15.5 5.2 5.2" stroke-linecap="round" />
    </>
  ),
  settings: () => (
    <>
      <circle cx="12" cy="12" r="3.2" />
      <path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.5 5.5l2.1 2.1M16.4 16.4l2.1 2.1M18.5 5.5l-2.1 2.1M7.6 16.4l-2.1 2.1" stroke-linecap="round" />
    </>
  ),
  plus: () => <path d="M12 5v14M5 12h14" stroke-width="2.4" stroke-linecap="round" />,
  moon: () => (
    <path
      d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5Z"
      fill="currentColor"
      stroke="currentColor"
      stroke-linejoin="round"
    />
  ),
  flag: () => (
    <path d="M5.5 21V4.2c0-.4.3-.8.7-.9C7.5 3 9 2.8 10.5 3.4c2.2.9 4 1 6.9.2.5-.2 1.1.2 1.1.8v8.3c0 .4-.3.8-.7.9-2.6.7-4.6.5-6.6-.3-1.7-.7-3.5-.4-5.7.3" fill="currentColor" opacity="0.25" stroke-linecap="round" />
  ),
  'chevron-left': () => <path d="M15 4.5 7.5 12l7.5 7.5" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />,
  'chevron-right': () => <path d="m9 4.5 7.5 7.5L9 19.5" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />,
  ellipsis: () => (
    <>
      <circle cx="5" cy="12" r="1.7" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.7" fill="currentColor" stroke="none" />
    </>
  ),
  tag: () => (
    <>
      <path d="m12.7 3.5 7.4 7.4a2 2 0 0 1 0 2.8l-6.4 6.4a2 2 0 0 1-2.8 0l-7.4-7.4a1.5 1.5 0 0 1-.44-1.06V5a1.5 1.5 0 0 1 1.5-1.5h6.58c.4 0 .78.16 1.06.44Z" />
      <circle cx="7.6" cy="7.6" r="1.3" fill="currentColor" stroke="none" />
    </>
  ),
  checklist: () => (
    <>
      <path d="m3.5 6 1.6 1.6L8 4.7M3.5 13l1.6 1.6L8 11.7M3.5 20l1.6 1.6L8 18.7" stroke-linecap="round" stroke-linejoin="round" transform="translate(0,-1.6)" />
      <path d="M11 5.5h9.5M11 12.5h9.5M11 19.5h9.5" stroke-linecap="round" transform="translate(0,-1.6)" />
    </>
  ),
  notes: () => <path d="M4.5 6h15M4.5 11h15M4.5 16h9" stroke-linecap="round" />,
  'arrow-move': () => (
    <path d="M5 12h13M13.5 6.5 19 12l-5.5 5.5" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
  ),
  close: () => <path d="m6 6 12 12M18 6 6 18" stroke-width="2.2" stroke-linecap="round" />,
  check: () => <path d="m4.5 12.5 5 5L19.5 7" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />,
  restore: () => (
    <>
      <path d="M4 8.5A9 9 0 1 1 3.5 14" stroke-linecap="round" />
      <path d="M4 3.5v5h5" stroke-linecap="round" stroke-linejoin="round" />
    </>
  ),
  heading: () => <path d="M5 5.5v13M19 5.5v13M5 12h14" stroke-width="2.1" stroke-linecap="round" />,
  export: () => (
    <>
      <path d="M12 3.5v11M7.5 8 12 3.5 16.5 8" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M4.5 13.5v5a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-5" stroke-linecap="round" />
    </>
  ),
  import: () => (
    <>
      <path d="M12 14.5v-11M7.5 10l4.5 4.5L16.5 10" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M4.5 13.5v5a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-5" stroke-linecap="round" />
    </>
  ),
  bolt: () => (
    <path d="M13.2 2.5 4.8 13.4h6.1l-1.2 8.1 8.5-11h-6.2l1.2-8Z" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
  ),
  battery: () => (
    <>
      <rect x="2.8" y="7" width="16.4" height="10" rx="2.2" />
      <path d="M21.2 10.5v3" stroke-linecap="round" stroke-width="2" />
      <rect x="5" y="9.2" width="4.2" height="5.6" rx="0.8" fill="currentColor" stroke="none" />
    </>
  ),
  mountain: () => (
    <>
      <path d="m2.5 20 7-12.5 3.6 6.2 2.2-3.2L21.5 20h-19Z" fill="currentColor" opacity="0.22" stroke="none" />
      <path d="m2.5 20 7-12.5 3.6 6.2 2.2-3.2L21.5 20h-19Z" stroke-linejoin="round" />
      <path d="M9.5 7.5V3.2l3.3 1.3-3.3 1.4" stroke-linejoin="round" />
    </>
  ),
  timer: () => (
    <>
      <circle cx="12" cy="13.5" r="7.8" />
      <path d="M12 13.5V9.2M9.5 2.8h5" stroke-linecap="round" />
    </>
  ),
  target: () => (
    <>
      <circle cx="12" cy="12" r="8.6" />
      <circle cx="12" cy="12" r="5" />
      <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
    </>
  ),
  start: () => <path d="M7.5 4.8v14.4a.8.8 0 0 0 1.2.7l11.5-7.2a.8.8 0 0 0 0-1.4L8.7 4.1a.8.8 0 0 0-1.2.7Z" fill="currentColor" stroke="none" />,
  'chevron-down': () => <path d="m4.5 9 7.5 7.5L19.5 9" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />,
  link: () => (
    <path d="M10 14.5 14 10.5M8.5 12 6 14.5a3.5 3.5 0 0 0 5 5l2.5-2.5M15.5 12 18 9.5a3.5 3.5 0 0 0-5-5l-2.5 2.5" stroke-linecap="round" />
  ),
  sunrise: () => (
    <>
      <path d="M5 15.5a7 7 0 0 1 14 0" stroke-linecap="round" />
      <path d="M2.5 15.5h19" stroke-linecap="round" />
      <path d="M12 3v2.5M18.5 6.5l-1.7 1.7M21 12.5h-2.5M5.5 6.5l1.7 1.7M3 12.5h2.5" stroke-linecap="round" />
    </>
  ),
  sun: () => (
    <>
      <circle cx="12" cy="12" r="4" fill="currentColor" opacity="0.25" stroke="none" />
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4" stroke-linecap="round" />
    </>
  ),
  pencil: () => (
    <path d="M14.5 4 20 9.5 8 21.5l-5.5.5.5-5.5L14.5 4ZM17.5 6.5l-12 12" stroke-linecap="round" stroke-linejoin="round" />
  ),
  board: () => (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="2.5" fill="currentColor" opacity="0.18" stroke="none" />
      <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
      <path d="M8.5 8v8M15.5 8v5" stroke-linecap="round" />
    </>
  ),
  clock: () => (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" stroke-linecap="round" stroke-linejoin="round" />
    </>
  ),
  comment: () => (
    <path d="M4 5.5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H9l-4 3.5V16.5H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Z" stroke-linejoin="round" />
  ),
  repeat: () => (
    <>
      <path d="M4 12a8 8 0 0 1 13.7-5.6L20 8.5" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M20 3.6v5h-5" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M20 12a8 8 0 0 1-13.7 5.6L4 15.5" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M4 20.4v-5h5" stroke-linecap="round" stroke-linejoin="round" />
    </>
  ),
  flame: () => (
    <>
      <path d="M12 2.6c3.4 3.2 6.4 6 6.4 10.2A6.4 6.4 0 0 1 12 21.4a6.4 6.4 0 0 1-6.4-8.6c.3-2 1.3-3.3 2.4-4.6.4 1.2 1 2 1.9 2.5.5-3 1.5-5.6 4.1-8.1Z" fill="currentColor" opacity="0.25" stroke="none" />
      <path d="M12 2.6c3.4 3.2 6.4 6 6.4 10.2A6.4 6.4 0 0 1 12 21.4a6.4 6.4 0 0 1-6.4-8.6c.3-2 1.3-3.3 2.4-4.6.4 1.2 1 2 1.9 2.5.5-3 1.5-5.6 4.1-8.1Z" stroke-linejoin="round" />
    </>
  ),
  chart: () => (
    <>
      <rect x="4" y="13" width="3.6" height="7" rx="1" fill="currentColor" opacity="0.3" stroke="none" />
      <rect x="10.2" y="8.5" width="3.6" height="11.5" rx="1" fill="currentColor" opacity="0.3" stroke="none" />
      <rect x="16.4" y="4" width="3.6" height="16" rx="1" fill="currentColor" opacity="0.3" stroke="none" />
      <rect x="4" y="13" width="3.6" height="7" rx="1" />
      <rect x="10.2" y="8.5" width="3.6" height="11.5" rx="1" />
      <rect x="16.4" y="4" width="3.6" height="16" rx="1" />
    </>
  ),
  sparkle: () => (
    <>
      <path d="M12 2.6 13.7 8.3 19.4 10 13.7 11.7 12 17.4 10.3 11.7 4.6 10 10.3 8.3 12 2.6Z" fill="currentColor" opacity="0.3" stroke="none" />
      <path d="M12 2.6 13.7 8.3 19.4 10 13.7 11.7 12 17.4 10.3 11.7 4.6 10 10.3 8.3 12 2.6Z" stroke-linejoin="round" />
      <path d="M18 15.2 18.8 17.7 21.3 18.5 18.8 19.3 18 21.8 17.2 19.3 14.7 18.5 17.2 17.7 18 15.2Z" stroke-linejoin="round" />
    </>
  ),
  send: () => (
    <>
      <path d="M21 3 10.5 13.5 21 3ZM21 3 14.4 21.2 10.5 13.5 2.8 9.6 21 3Z" fill="currentColor" opacity="0.22" stroke="none" />
      <path d="M21 3 2.8 9.6l7.7 3.9 3.9 7.7L21 3Z" stroke-linejoin="round" />
      <path d="M21 3l-10.5 10.5" />
    </>
  ),
  rss: () => (
    <>
      <circle cx="6.2" cy="17.8" r="1.9" fill="currentColor" stroke="none" />
      <path d="M4.3 11.2a8.5 8.5 0 0 1 8.5 8.5" />
      <path d="M4.3 5.1A14.6 14.6 0 0 1 18.9 19.7" />
    </>
  ),
  pause: () => (
    <>
      <rect x="6.5" y="5" width="3.6" height="14" rx="1.2" fill="currentColor" stroke="none" />
      <rect x="13.9" y="5" width="3.6" height="14" rx="1.2" fill="currentColor" stroke="none" />
    </>
  ),
  resume: () => (
    <path d="M7.5 5.2v13.6a.8.8 0 0 0 1.2.7l10.6-6.8a.8.8 0 0 0 0-1.4L8.7 4.5a.8.8 0 0 0-1.2.7Z" fill="currentColor" stroke-linejoin="round" />
  ),
  tally: () => (
    <>
      <path d="M6 5v14M10 5v14M14 5v14M18 5v14" stroke-linecap="round" />
      <path d="M3.5 15.5 20.5 8.5" stroke-linecap="round" />
    </>
  ),
  sticky: () => (
    <>
      <path d="M4.5 5.5a1 1 0 0 1 1-1h13a1 1 0 0 1 1 1v9.2L14.7 19.5H5.5a1 1 0 0 1-1-1v-13Z" fill="currentColor" opacity="0.25" stroke="none" />
      <path d="M14.7 19.5H5.5a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1h13a1 1 0 0 1 1 1v9.2l-4.8 4.8Z" stroke-linejoin="round" />
      <path d="M14.7 19.5v-3.8a1 1 0 0 1 1-1h3.8" stroke-linejoin="round" />
      <path d="M8 9h8M8 12.2h5" stroke-linecap="round" />
    </>
  ),
  pin: () => (
    <>
      <path d="M9 3.8h6l-.8 5.4 3.3 3.3v1.3h-11v-1.3l3.3-3.3L9 3.8Z" fill="currentColor" opacity="0.25" stroke="none" />
      <path d="M9 3.8h6l-.8 5.4 3.3 3.3v1.3h-11v-1.3l3.3-3.3L9 3.8Z" stroke-linejoin="round" />
      <path d="M12 13.8v6.4" stroke-linecap="round" />
    </>
  ),
  hourglass: () => (
    <>
      <path d="M7 3.5h10M7 20.5h10" stroke-linecap="round" />
      <path d="M8 3.5c0 4 4 5.5 4 8.5s-4 4.5-4 8.5M16 3.5c0 4-4 5.5-4 8.5s4 4.5 4 8.5" stroke-linejoin="round" />
      <path d="M9.6 18.6c.6-1.6 2.4-2.6 2.4-2.6s1.8 1 2.4 2.6Z" fill="currentColor" stroke="none" />
    </>
  ),
  play: () => (
    <>
      <rect x="2.6" y="4.8" width="18.8" height="14.4" rx="3.6" fill="currentColor" opacity="0.25" stroke="none" />
      <rect x="2.6" y="4.8" width="18.8" height="14.4" rx="3.6" />
      <path d="M10.4 9.2 15.2 12l-4.8 2.8V9.2Z" fill="currentColor" stroke-linejoin="round" />
    </>
  ),
  snooze: () => (
    <>
      <circle cx="12" cy="12.6" r="8.2" fill="currentColor" opacity="0.18" stroke="none" />
      <circle cx="12" cy="12.6" r="8.2" />
      <path d="M9.4 9.8h5.2l-5.2 5.6h5.2" stroke-linejoin="round" />
    </>
  ),
  grip: () => (
    <>
      <circle cx="9" cy="7" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="15" cy="7" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="9" cy="12" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="15" cy="12" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="9" cy="17" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="15" cy="17" r="1.5" fill="currentColor" stroke="none" />
    </>
  ),
};

export function Icon(props: {
  name: IconName;
  size?: number;
  color?: string;
  strokeWidth?: number;
  style?: JSX.CSSProperties;
}): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width={props.size ?? 22}
      height={props.size ?? 22}
      fill="none"
      stroke="currentColor"
      stroke-width={props.strokeWidth ?? 1.8}
      style={{ color: props.color, flex: 'none', ...props.style }}
      aria-hidden="true"
    >
      {PATHS[props.name]()}
    </svg>
  );
}

/** Colored list icon used in the sidebar and pickers. */
export function ListIcon(props: { list: string; size?: number }): JSX.Element {
  const map: Record<string, { name: IconName; color: string }> = {
    inbox: { name: 'inbox', color: 'var(--blue)' },
    today: { name: 'star', color: 'var(--yellow)' },
    upcoming: { name: 'calendar', color: 'var(--red)' },
    prior: { name: 'logbook', color: 'var(--tan)' },
    anytime: { name: 'layers', color: 'var(--teal)' },
    someday: { name: 'archive', color: 'var(--tan)' },
    logbook: { name: 'logbook', color: 'var(--green)' },
    trash: { name: 'trash', color: 'var(--text-secondary)' },
  };
  const entry = () => map[props.list];
  return (
    <Show when={entry()}>
      <Icon name={entry()!.name} color={entry()!.color} size={props.size ?? 23} />
    </Show>
  );
}
