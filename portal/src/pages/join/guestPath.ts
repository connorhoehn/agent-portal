// Where the candidate's page lives, and what its tab says (ledger C-30; audit CA-11, CM-65). Plain functions, so main.tsx
// can decide before anything of the staff app loads, and a test can read them.

/** The candidate's page: /join, with or without a trailing slash. Nothing under it. */
export const isGuestPath = (pathname: string): boolean => /^\/join\/?$/.test(pathname);

/** The tab's title: the role's interview, or "Your interview" before the page knows the role. Never the staff portal's name. */
export const guestTitle = (role?: string | null): string => (role?.trim() ? `${role.trim()} interview` : 'Your interview');
