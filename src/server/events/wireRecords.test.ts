import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { PostEventsBody } from '../../common/gumboPlay'
import { recordOf } from '../../common/scoring/gumbo'
import { setupOf } from '../../common/scoring/state'
import { recordByTeam, retargetRecord } from '../../common/scoring/teamRecord'
import { game, TEAMS } from '../../test/scoringGames'
import type { FilledSides } from '../games/openSides'
import { filledBody } from './wireRecords'

describe('a post to a game whose open side was just filled', () => {
  const record = {
    version: 2 as const,
    setupBefore: setupOf(game()),
    actions: []
  }
  const byTeam = recordByTeam(record, TEAMS)
  /** The record as a caller makes it who read the away team's id as `''`. */
  const openAway = retargetRecord(byTeam, TEAMS.away.id, '')
  const play = {
    about: { atBatIndex: 0 },
    credits: [{ teamId: '' }, { teamId: TEAMS.home.id }, { teamId: 'away' }],
    teamStation: openAway
  }
  const body = {
    plays: [play],
    scoringHistory: [play],
    currentPlay: { about: { atBatIndex: 1 }, teamStation: openAway }
  } as unknown as PostEventsBody
  const filled: FilledSides = {
    before: { home: TEAMS.home.id, away: null },
    after: { home: TEAMS.home.id, away: 'tem_filled' }
  }
  const teams = { home: TEAMS.home, away: { id: 'tem_filled' } }
  const creditTeams = (posted: PostEventsBody): unknown =>
    (posted.plays[0].credits as Array<{ teamId?: string }>).map(
      credit => credit.teamId
    )

  it('reads the empty id as the side’s new team, in credits and in records', () => {
    expect(recordOf(play, teams)).equals(null)
    const posted = filledBody(body, filled)
    expect(creditTeams(posted)).deep.equals([
      'tem_filled',
      TEAMS.home.id,
      'away'
    ])
    for (const read of [
      posted.plays[0],
      posted.scoringHistory![0],
      posted.currentPlay
    ])
      expect(recordOf(read, teams)?.setupBefore.sides).deep.equals(
        record.setupBefore.sides
      )
  })

  it('leaves a post without an empty id as it is, and what a body lacks out of it', () => {
    const plain = {
      plays: [{ about: { atBatIndex: 0 } }]
    } as unknown as PostEventsBody
    expect(filledBody(plain, filled)).deep.equals(plain)
  })

  it('says neither side when both were open', () => {
    const both: FilledSides = {
      before: { home: null, away: null },
      after: { home: 'tem_home', away: 'tem_filled' }
    }
    expect(filledBody(body, both)).equals(body)
  })
})
