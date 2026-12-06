/**
 * The app modules a scenario category and a legacy script can belong to.
 * `pendingCategories` is this list, so a category here is not yet held to the
 * full fault catalogue. Kept apart from `modules.ts`, which reads the
 * checkout, so the fault catalogue the stack's fault server loads can name
 * them without it.
 */
export const MODULES = [
  'account',
  'app-shell',
  'assistant',
  'messaging',
  'people',
  'platform',
  'playback',
  'schedule',
  'scoring',
  'streaming',
  'umpires'
] as const

export type ModuleName = (typeof MODULES)[number]
