// Where a shared recording's guest page lives (ledger S-12). A plain function, so main.tsx can decide before
// anything of the staff app loads, and a test can read it.

/** The guest page for one shared recording: /shared/recording, with or without a trailing slash. Nothing under it. */
export const isSharedRecordingPath = (pathname: string): boolean => /^\/shared\/recording\/?$/.test(pathname);

/** The link's token, from the address's fragment (never sent to a server). */
export const sharedRecordingToken = (hash: string): string | null => {
  const token = hash.replace(/^#/, '');
  return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
};

/** The tab's title: the recording's, or a plain one before the page knows it. Never the staff portal's name. */
export const sharedRecordingTitle = (title?: string | null): string => (title?.trim() ? `${title.trim()} · Shared recording` : 'Shared recording');
