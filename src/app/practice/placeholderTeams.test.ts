import { expect } from 'chai'
import { readFileSync } from 'fs'
import { describe, it } from 'mocha'
import { join } from 'path'

import { DEFAULT_FENCE_DISTANCE_FT } from '../../common/fenceDistance'
import { POSITIONS } from '../../common/scoring/state'
import {
  FREE_AGENTS,
  PLACEHOLDER_AWAY,
  PLACEHOLDER_HOME
} from './placeholderTeams'
import {
  PRACTICE_CREATED_ID_BASE,
  PRACTICE_GAME_ID,
  PRACTICE_ID_BASE,
  practiceGameDetail,
  practiceTeam
} from './practiceGame'

const TEAMS = [PLACEHOLDER_HOME, PLACEHOLDER_AWAY]
const PLAYERS = TEAMS.flatMap(team => team.roster)
const EVERYBODY = [...PLAYERS, ...FREE_AGENTS]

const unique = (values: unknown[]): boolean =>
  new Set(values).size === values.length

describe('Practice Scoring placeholder teams', function () {
  for (const team of TEAMS) {
    it(`gives ${team.name} nine starters and four on the bench`, function () {
      expect(team.roster).lengthOf(13)
      const starters = team.roster.slice(0, 9)
      expect(starters.flatMap(entry => entry.positions)).members([...POSITIONS])
      expect(unique(team.roster.map(entry => entry.jersey))).equals(true)
      expect(team).includes({ placeholder: true })
      expect(team.logoUrl).matches(/^data:image\/png;base64,/)
    })
  }

  it('lists everybody as a player with a position and no picture', function () {
    for (const entry of EVERYBODY) {
      expect(entry.avatarUrl, entry.shortName).equals(null)
      expect(entry.positions, entry.shortName).not.deep.equals([])
      expect(entry.isPlayer).equals(true)
    }
  })

  it('repeats no first or last name across the two teams', function () {
    const names = PLAYERS.map(entry => entry.shortName.split(' '))
    for (const name of names) expect(name).lengthOf(2)
    expect(unique(names.map(([first]) => first))).equals(true)
    expect(unique(names.map(([, last]) => last))).equals(true)
  })

  it('gives everybody an id of their own, inside the reserved block', function () {
    const ids = EVERYBODY.map(entry => entry.gumboId ?? 0)
    expect(unique(ids)).equals(true)
    expect(unique(EVERYBODY.map(entry => entry.userId))).equals(true)
    for (const id of ids) {
      expect(id).within(PRACTICE_ID_BASE, PRACTICE_CREATED_ID_BASE - 1)
    }
    expect(Number.isSafeInteger(PRACTICE_ID_BASE + 999_999)).equals(true)
  })

  it('leaves the team as it was when a copy of it changes', function () {
    const before = JSON.stringify(PLACEHOLDER_HOME)
    const copy = practiceTeam(PLACEHOLDER_HOME)
    expect(JSON.stringify(copy)).equals(before)
    copy.name = 'Changed'
    copy.roster[0].jersey = '0'
    copy.roster[0].positions.push('C')
    copy.roster.pop()
    expect(JSON.stringify(PLACEHOLDER_HOME)).equals(before)
  })

  it('makes the game the scoring screen reads', function () {
    expect(practiceGameDetail(PLACEHOLDER_AWAY, PLACEHOLDER_HOME)).includes({
      id: PRACTICE_GAME_ID,
      awayTeamId: PLACEHOLDER_AWAY.id,
      awayTeamName: 'Copper Hill Foxes',
      awayLogoUrl: PLACEHOLDER_AWAY.logoUrl,
      homeTeamId: PLACEHOLDER_HOME.id,
      homeTeamName: 'Pine Valley Herons',
      homeLogoUrl: PLACEHOLDER_HOME.logoUrl,
      fenceDistanceFt: DEFAULT_FENCE_DISTANCE_FT,
      awayScore: null,
      homeScore: null
    })
  })

  it('ships the committed logos, small enough for the app', function () {
    const shipped = readFileSync(join(__dirname, 'practiceLogos.json'), 'utf8')
    const logos: Record<string, string> = {}
    for (const name of ['pineValleyHerons', 'copperHillFoxes']) {
      const png = readFileSync(
        join(__dirname, `../assets/practice/${name}.png`)
      )
      logos[name] = `data:image/png;base64,${png.toString('base64')}`
    }
    // As scripts/practiceLogos.mjs writes them.
    expect(shipped).equals(JSON.stringify(logos, null, 2) + '\n')
    expect(shipped.length).lessThan(150 * 1024)
  })
})
