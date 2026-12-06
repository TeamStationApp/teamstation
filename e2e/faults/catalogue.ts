import { MODULES } from '../core/moduleNames'

/**
 * Every fault the suite proves it can catch. Each is applied from outside the app, so
 * production code gains no hooks.
 */
export type FaultLayer =
  'invariant' | 'expect' | 'read-back' | 'golden' | 'video'

export interface Fault {
  how: 'proxy' | 'style' | 'process' | 'stream'
  /** Any of these layers catching it counts as caught where it was meant to be. */
  caughtBy: FaultLayer[]
}

export const FAULTS: Record<string, Fault> = {
  'api-500': { how: 'proxy', caughtBy: ['invariant', 'expect'] },
  'api-hang': { how: 'proxy', caughtBy: ['invariant', 'expect'] },
  'api-garbage': { how: 'proxy', caughtBy: ['invariant', 'expect'] },
  'socket-drop': { how: 'proxy', caughtBy: ['invariant', 'expect'] },
  'wrong-data': { how: 'proxy', caughtBy: ['expect', 'read-back'] },
  'not-saved': { how: 'proxy', caughtBy: ['expect', 'read-back'] },
  'layout-shift': { how: 'style', caughtBy: ['expect', 'golden'] },
  'hidden-element': { how: 'style', caughtBy: ['expect', 'golden'] },
  'missing-font': { how: 'style', caughtBy: ['golden'] },
  'blank-screen': { how: 'style', caughtBy: ['invariant'] },
  'app-crash': { how: 'process', caughtBy: ['invariant'] },
  'frozen-video': { how: 'stream', caughtBy: ['video'] },
  'no-audio': { how: 'stream', caughtBy: ['video'] }
}

/**
 * Per category, a fault that cannot reach it and why. Written when the category is
 * converted, never just to get through a milestone.
 */
export const EXCUSED: Record<string, Record<string, string>> = {
  // Tess's category, `assistant`.
  assistant: {
    'frozen-video':
      'Tess plays no stream of her own. The only video beside her is a generated clip whose element and clock she must leave alone, which those scenarios read directly; whether its picture moves belongs to the video category.',
    'no-audio':
      'Tess plays no sound: her clip has no audio track, and her only audio is the microphone going in, whose loss socket-drop and push-to-talk cover.'
  },
  // Platform's category: its video scenarios read analytics events.
  platform: {
    'frozen-video':
      "Platform's video scenarios read the analytics events a watch sends; whether the picture moves belongs to the playback category.",
    'no-audio':
      'Platform plays no sound of its own; whether a video sounds belongs to the playback category.'
  },
  // The app shell: navigation, Home, creation, settings and the game hero.
  'app-shell': {
    'no-audio':
      'No app-shell screen plays sound of its own: the game hero pauses and shows video, whose sound belongs to the playback category.'
  },
  // People, roles, privacy and the stats tables.
  people: {
    'frozen-video':
      'people plays no stream: no video element or audio track on its screens; the video category covers both.',
    'no-audio':
      'people plays no stream: no video element or audio track on its screens; the video category covers both.'
  }
}

/**
 * The problems with the fault catalogue's coverage, for `validate`: an unknown
 * fault a spec names; an excuse for an unknown category or fault, one with no
 * reason, or one for a fault the category's specs name after all; and in each
 * converted category (every module not in `pending`), a fault that no spec
 * names and nothing excuses.
 */
export function faultProblems(
  named: Record<string, string[]>,
  pending: string[],
  excused: Record<string, Record<string, string>> = EXCUSED,
  categories: readonly string[] = MODULES
): string[] {
  const problems: string[] = []
  for (const [category, faults] of Object.entries(excused)) {
    if (!categories.includes(category)) {
      problems.push(`EXCUSED names an unknown category "${category}"`)
    }
    for (const [fault, reason] of Object.entries(faults)) {
      if (FAULTS[fault] == null) {
        problems.push(`${category}: EXCUSED names an unknown fault "${fault}"`)
      }
      if (reason.trim() === '') {
        problems.push(`${category}: EXCUSED gives no reason for "${fault}"`)
      }
      if (named[category]?.includes(fault)) {
        problems.push(
          `${category}: EXCUSED excuses "${fault}", which a spec names`
        )
      }
    }
  }
  for (const [category, faults] of Object.entries(named)) {
    for (const fault of faults) {
      if (FAULTS[fault] == null) {
        problems.push(`${category}: unknown fault "${fault}"`)
      }
    }
  }
  // A converted category is held to every fault, whether or not any of its
  // specs loaded to name one.
  const converted = new Set(
    [...categories, ...Object.keys(named)].filter(c => !pending.includes(c))
  )
  for (const category of converted) {
    const faults = named[category] ?? []
    for (const fault of Object.keys(FAULTS)) {
      if (!faults.includes(fault) && excused[category]?.[fault] == null) {
        problems.push(
          `${category}: no spec names "${fault}", and the catalogue excuses it nowhere`
        )
      }
    }
  }
  return problems
}
