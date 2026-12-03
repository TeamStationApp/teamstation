import {
  asGameRules,
  deepFreeze,
  type GameRules,
  type RunAheadStep
} from './types'

/**
 * The rule sets a level can start from: Baseball, which is how TeamStation
 * has always scored, and versions of the public slowpitch rulebooks. A
 * level names one and overrides single switches.
 */

const SLOWPITCH_CLASSES = ['AA', 'A', 'B', 'C', 'D', 'E'] as const
const IPRIDE_CLASSES = [
  'A',
  'B',
  'C',
  'D',
  'E',
  'legendsC',
  'legendsD'
] as const

type SlowpitchClass = (typeof SLOWPITCH_CLASSES)[number]
type IprideClass = (typeof IPRIDE_CLASSES)[number]
type Gender = 'mens' | 'womens'

export type PresetId =
  | 'baseball'
  | `usaSoftball.slowpitch.${Gender}.${SlowpitchClass}`
  | `ipride.${IprideClass}`

export interface Preset {
  id: PresetId
  label: string
  family: 'baseball' | 'usaSoftball' | 'ipride'
  discipline: 'baseball' | 'slowpitch'
  /** The class a division plays in under this preset; null for baseball. */
  classification: string | null
  version: string
  rules: GameRules
  /** Rulebook citations for the switches the rulebook sets. */
  refs: Partial<Record<keyof GameRules, string>>
}

export const PRESET_IDS: readonly PresetId[] = Object.freeze([
  'baseball',
  ...(['mens', 'womens'] as const).flatMap(gender =>
    SLOWPITCH_CLASSES.map(
      cls => `usaSoftball.slowpitch.${gender}.${cls}` as const
    )
  ),
  ...IPRIDE_CLASSES.map(cls => `ipride.${cls}` as const)
])

/** Whether `raw` names a preset; a prototype name such as `toString` does not. */
export const isPresetId = (raw: unknown): raw is PresetId =>
  typeof raw === 'string' && (PRESET_IDS as readonly string[]).includes(raw)

/** Today's scoring: every rule the engine already follows is on. */
const BASEBALL: GameRules = {
  scheduledInnings: null,
  regulationAfter: null,
  runAhead: [],
  runAheadHomeAlwaysBats: false,
  runsPerHalfInning: null,
  forfeitScore: { winner: 9, loser: 0 },
  tiesAllowed: true,
  doubleForfeit: 'lossForBoth',
  homeRunLimit: null,
  overLimit: 'out',
  oneUp: false,
  extraInningRunner: null,
  startBalls: 0,
  startStrikes: 0,
  ballsForWalk: 4,
  strikesForOut: 3,
  twoStrikeFoul: 'stays',
  foulBuntOut: true,
  droppedThirdStrike: true,
  intentionalWalk: 'declared',
  walkIsLive: false,
  walkBatterMayTakeSecond: false,
  hitBatter: 'award',
  ownBallStrikeWithTwoStrikes: false,
  infraction: 'balk',
  illegalPitchPenalty: 'ballAndAdvance',
  wildPitchPassedBall: true,
  bunting: true,
  sacrificeSlap: false,
  stealing: true,
  pickoffs: true,
  pitchOutOfPlay: 'none',
  outReasons: [],
  fielders: 9,
  fullLineup: 9,
  shortLineup: 'batPresent',
  eraInnings: null,
  decisions: 'none',
  winStarterInnings: null,
  tiebreakerRunChargedToTeam: false,
  foulOutIsStrikeout: false,
  mba: false
}

/** Where USA Softball slowpitch differs from Baseball, whatever the class. */
const SLOWPITCH: Partial<GameRules> = {
  scheduledInnings: 7,
  regulationAfter: 5,
  forfeitScore: { winner: 7, loser: 0 },
  startBalls: 1,
  startStrikes: 1,
  twoStrikeFoul: 'out',
  droppedThirdStrike: false,
  hitBatter: 'ballOrStrike',
  ownBallStrikeWithTwoStrikes: true,
  infraction: 'illegalPitch',
  illegalPitchPenalty: 'ballUnlessSwung',
  wildPitchPassedBall: false,
  bunting: false,
  stealing: false,
  pickoffs: false,
  outReasons: ['leftBaseEarly'],
  fielders: 10,
  fullLineup: 10,
  shortLineup: 'automaticOut',
  eraInnings: 7,
  decisions: 'ncaa',
  winStarterInnings: { full: 4, shortGame: 3 },
  tiebreakerRunChargedToTeam: true,
  foulOutIsStrikeout: true
}

const SLOWPITCH_HOME_RUN_LIMITS: Record<SlowpitchClass, number> = {
  AA: 12,
  A: 10,
  B: 7,
  C: 5,
  D: 3,
  E: 1
}

/** The top classes play longer before the run-ahead rule ends a game. */
const playsLonger = (gender: Gender, cls: SlowpitchClass): boolean =>
  gender === 'mens' ? cls === 'AA' || cls === 'A' || cls === 'B' : cls === 'AA'

const runAhead = (gender: Gender, cls: SlowpitchClass): RunAheadStep[] =>
  playsLonger(gender, cls)
    ? [
        { afterInning: 4, lead: 20 },
        { afterInning: 5, lead: 15 }
      ]
    : [
        { afterInning: 3, lead: 20 },
        { afterInning: 4, lead: 15 },
        { afterInning: 5, lead: 10 }
      ]

const slowpitchRules = (gender: Gender, cls: SlowpitchClass): GameRules =>
  asGameRules({
    ...BASEBALL,
    ...SLOWPITCH,
    runAhead: runAhead(gender, cls),
    homeRunLimit: SLOWPITCH_HOME_RUN_LIMITS[cls]
  })

const IPRIDE_HOME_RUN_LIMITS: Record<IprideClass, number> = {
  A: 5,
  B: 3,
  C: 1,
  D: 0,
  E: 0,
  legendsC: 1,
  legendsD: 0
}

/** The men's slowpitch class an iPride division plays the rest of its rules by. */
const IPRIDE_LETTER: Record<IprideClass, SlowpitchClass> = {
  A: 'A',
  B: 'B',
  C: 'C',
  D: 'D',
  E: 'E',
  legendsC: 'C',
  legendsD: 'D'
}

const iprideRules = (cls: IprideClass): GameRules =>
  asGameRules({
    ...slowpitchRules('mens', IPRIDE_LETTER[cls]),
    twoStrikeFoul: { courtesyFouls: 1 },
    overLimit: 'inningEndingOut',
    homeRunLimit: IPRIDE_HOME_RUN_LIMITS[cls],
    mba: true
  })

const slowpitchPreset = (gender: Gender, cls: SlowpitchClass): Preset => ({
  id: `usaSoftball.slowpitch.${gender}.${cls}`,
  label: `USA Softball Slowpitch · ${gender === 'mens' ? "Men's" : "Women's"} ${cls}`,
  family: 'usaSoftball',
  discipline: 'slowpitch',
  classification: cls,
  version: 'usaSoftball-2026',
  rules: slowpitchRules(gender, cls),
  refs: { twoStrikeFoul: 'USA Softball Rule 7-4G' }
})

const IPRIDE_LABELS: Record<IprideClass, string> = {
  A: 'Division A',
  B: 'Division B',
  C: 'Division C',
  D: 'Division D',
  E: 'Division E',
  legendsC: 'Legends C',
  legendsD: 'Legends D'
}

const ipridePreset = (cls: IprideClass): Preset => ({
  id: `ipride.${cls}`,
  label: `iPride · ${IPRIDE_LABELS[cls]}`,
  family: 'ipride',
  discipline: 'slowpitch',
  classification: IPRIDE_LETTER[cls],
  version: 'ipride-2026-10-15',
  rules: iprideRules(cls),
  refs: { twoStrikeFoul: 'iPride §10.03g' }
})

const ALL_PRESETS: Preset[] = [
  {
    id: 'baseball',
    label: 'Baseball',
    family: 'baseball',
    discipline: 'baseball',
    classification: null,
    version: 'baseball-2026',
    rules: asGameRules(BASEBALL),
    refs: {}
  },
  ...(['mens', 'womens'] as const).flatMap(gender =>
    SLOWPITCH_CLASSES.map(cls => slowpitchPreset(gender, cls))
  ),
  ...IPRIDE_CLASSES.map(ipridePreset)
]

/** Every preset by id, frozen. */
export const PRESETS: Readonly<Record<PresetId, Preset>> = deepFreeze(
  Object.fromEntries(ALL_PRESETS.map(preset => [preset.id, preset])) as Record<
    PresetId,
    Preset
  >
)
