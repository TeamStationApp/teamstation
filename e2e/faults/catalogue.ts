import { MODULES } from '../core/modules'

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
  league: {
    'frozen-video':
      'Assessment entry, draft picks and roster placement have no video player or live picture.',
    'no-audio':
      'League assessors enter ratings and notes and coaches confirm picks without an audio track.'
  },
  // People, roles, privacy and the stats tables.
  people: {
    'frozen-video':
      'people plays no stream: no video element or audio track on its screens; the video category covers both.',
    'no-audio':
      'people plays no stream: no video element or audio track on its screens; the video category covers both.'
  },
  // The sponsor sample and reel preview are schedule's only videos.
  schedule: {
    'no-audio':
      'Schedule plays its only videos, the sponsor sample and the reel preview, muted, and its sponsor spec asserts it, so a missing audio track changes nothing a person hears.'
  },
  // Umpire management, all of it on the web.
  umpires: {
    'app-crash':
      'Every umpires scenario runs on the web: umpire management has no app surface, so there is no app process to crash.',
    'frozen-video':
      "Umpires' screens play no video: no spec opens a video element or a stream.",
    'no-audio':
      'Umpires plays no sound: no spec opens a video element or a stream.'
  }
}

/**
 * The problems with a converted category's faults, for `validate`. A
 * category that is not a module is held to no faults here: `excuseProblems`
 * reports it once, so a typo in a spec id is one line, not one per fault.
 */
export function faultProblems(
  named: Record<string, string[]>,
  pending: string[],
  excused: Record<string, Record<string, string>> = EXCUSED,
  categories: readonly string[] = MODULES
): string[] {
  const problems: string[] = []
  for (const [category, faults] of Object.entries(named)) {
    for (const fault of faults) {
      if (FAULTS[fault] == null) {
        problems.push(`${category}: unknown fault "${fault}"`)
      }
    }
    if (pending.includes(category) || !categories.includes(category)) continue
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
