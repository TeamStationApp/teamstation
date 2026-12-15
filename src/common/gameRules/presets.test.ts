import { expect } from 'chai'
import { describe, it } from 'mocha'

import { isPresetId, PRESET_IDS, type PresetId, PRESETS } from './presets'
import { asGameRules, GAME_RULE_KEYS, type GameRules } from './types'

const CLASSES = ['AA', 'A', 'B', 'C', 'D', 'E'] as const
const IPRIDE = ['A', 'B', 'C', 'D', 'E', 'legendsC', 'legendsD'] as const

const slowpitchIds = (['mens', 'womens'] as const).flatMap(gender =>
  CLASSES.map(cls => `usaSoftball.slowpitch.${gender}.${cls}` as PresetId)
)

/** The switches whose values differ between two sets. */
const differences = (a: GameRules, b: GameRules): string[] =>
  GAME_RULE_KEYS.filter(
    key => JSON.stringify(a[key]) !== JSON.stringify(b[key])
  )

const LONG = [
  { afterInning: 4, lead: 20 },
  { afterInning: 5, lead: 15 }
]
const SHORT = [
  { afterInning: 3, lead: 20 },
  { afterInning: 4, lead: 15 },
  { afterInning: 5, lead: 10 }
]

describe('game rules presets', function () {
  it('has 20 presets, each under its own id, each a complete set', function () {
    expect(PRESET_IDS).to.have.length(20)
    expect(Object.keys(PRESETS)).to.have.members([...PRESET_IDS])
    for (const id of PRESET_IDS) {
      expect(PRESETS[id].id).equals(id)
      expect(asGameRules(PRESETS[id].rules), id).deep.equals(PRESETS[id].rules)
    }
  })

  it('ipride.C keeps the count at 1-1, with 1 courtesy foul, HR limit 1 and an inning-ending out over it, no stealing and 10 fielders', function () {
    const rules = PRESETS['ipride.C'].rules
    expect(rules.startBalls).equals(1)
    expect(rules.startStrikes).equals(1)
    expect(rules.twoStrikeFoul).deep.equals({ courtesyFouls: 1 })
    expect(rules.homeRunLimit).equals(1)
    expect(rules.overLimit).equals('inningEndingOut')
    expect(rules.stealing).equals(false)
    expect(rules.fielders).equals(10)
  })

  it('Baseball is today’s behaviour: every rule the engine follows is on', function () {
    expect(PRESETS.baseball.rules).deep.equals({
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
    })
  })

  it('slowpitch differs from Baseball in exactly the slowpitch switches', function () {
    for (const id of slowpitchIds) {
      const rules = PRESETS[id].rules
      expect(differences(PRESETS.baseball.rules, rules), id).to.have.members([
        'scheduledInnings',
        'regulationAfter',
        'runAhead',
        'forfeitScore',
        'homeRunLimit',
        'startBalls',
        'startStrikes',
        'twoStrikeFoul',
        'droppedThirdStrike',
        'hitBatter',
        'ownBallStrikeWithTwoStrikes',
        'infraction',
        'illegalPitchPenalty',
        'wildPitchPassedBall',
        'bunting',
        'stealing',
        'pickoffs',
        'outReasons',
        'fielders',
        'fullLineup',
        'shortLineup',
        'eraInnings',
        'decisions',
        'winStarterInnings',
        'tiebreakerRunChargedToTeam',
        'foulOutIsStrikeout'
      ])
      expect(rules).to.include({
        scheduledInnings: 7,
        regulationAfter: 5,
        startBalls: 1,
        startStrikes: 1,
        twoStrikeFoul: 'out',
        droppedThirdStrike: false,
        hitBatter: 'ballOrStrike',
        infraction: 'illegalPitch',
        illegalPitchPenalty: 'ballUnlessSwung',
        fielders: 10,
        fullLineup: 10,
        shortLineup: 'automaticOut',
        eraInnings: 7,
        decisions: 'ncaa'
      })
      expect(rules.forfeitScore).deep.equals({ winner: 7, loser: 0 })
      expect(rules.outReasons).deep.equals(['leftBaseEarly'])
      expect(rules.winStarterInnings).deep.equals({ full: 4, shortGame: 3 })
    }
  })

  it('slowpitch HR limits are 12/10/7/5/3/1 and each class has its run-ahead table', function () {
    const limits = [12, 10, 7, 5, 3, 1]
    for (const gender of ['mens', 'womens'] as const) {
      CLASSES.forEach((cls, i) => {
        const rules = PRESETS[`usaSoftball.slowpitch.${gender}.${cls}`].rules
        expect(rules.homeRunLimit, `${gender} ${cls}`).equals(limits[i])
        const long =
          cls === 'AA' || (gender === 'mens' && (cls === 'A' || cls === 'B'))
        expect(rules.runAhead, `${gender} ${cls}`).deep.equals(
          long ? LONG : SHORT
        )
      })
    }
  })

  it('iPride HR limits are 5/3/1/0/0/1/0, and otherwise each follows the men’s class of its letter', function () {
    const limits = [5, 3, 1, 0, 0, 1, 0]
    IPRIDE.forEach((cls, i) => {
      const rules = PRESETS[`ipride.${cls}`].rules
      const letter = cls === 'legendsC' ? 'C' : cls === 'legendsD' ? 'D' : cls
      const mens = PRESETS[`usaSoftball.slowpitch.mens.${letter}`].rules
      expect(rules.homeRunLimit, cls).equals(limits[i])
      expect(rules.twoStrikeFoul).deep.equals({ courtesyFouls: 1 })
      expect(rules.overLimit).equals('inningEndingOut')
      expect(rules.mba).equals(true)
      expect(differences(mens, rules), cls).to.have.members([
        'twoStrikeFoul',
        'overLimit',
        'homeRunLimit',
        'mba'
      ])
    })
  })

  it('names, classifies and versions each preset, citing only the two rulebook rules', function () {
    expect(PRESETS.baseball).to.include({
      label: 'Baseball',
      family: 'baseball',
      discipline: 'baseball',
      classification: null,
      version: 'baseball-2026'
    })
    expect(PRESETS.baseball.refs).deep.equals({})
    expect(PRESETS['usaSoftball.slowpitch.womens.C']).to.include({
      label: "USA Softball Slowpitch · Women's C",
      family: 'usaSoftball',
      discipline: 'slowpitch',
      classification: 'C',
      version: 'usaSoftball-2026'
    })
    expect(PRESETS['usaSoftball.slowpitch.mens.AA'].label).equals(
      "USA Softball Slowpitch · Men's AA"
    )
    expect(PRESETS['ipride.C']).to.include({
      label: 'iPride · Division C',
      family: 'ipride',
      discipline: 'slowpitch',
      classification: 'C',
      version: 'ipride-2026-10-15'
    })
    expect(PRESETS['ipride.legendsD']).to.include({
      label: 'iPride · Legends D',
      classification: 'D'
    })
    for (const id of slowpitchIds) {
      expect(PRESETS[id].refs).deep.equals({
        twoStrikeFoul: 'USA Softball Rule 7-4G'
      })
    }
    for (const cls of IPRIDE) {
      expect(PRESETS[`ipride.${cls}`].refs).deep.equals({
        twoStrikeFoul: 'iPride §10.03g'
      })
    }
  })

  it('knows its own ids and nothing else', function () {
    for (const id of PRESET_IDS) expect(isPresetId(id), id).equals(true)
    for (const raw of [
      'ipride.F',
      '',
      null,
      undefined,
      7,
      'toString',
      'constructor',
      '__proto__'
    ]) {
      expect(isPresetId(raw), String(raw)).equals(false)
    }
  })

  it('is frozen', function () {
    expect(() => {
      ;(PRESETS.baseball.rules as { stealing: boolean }).stealing = false
    }).to.throw(TypeError)
    expect(() => {
      PRESETS['ipride.C'].rules.runAhead.push({ afterInning: 6, lead: 5 })
    }).to.throw(TypeError)
    expect(PRESETS.baseball.rules.stealing).equals(true)
  })
})
