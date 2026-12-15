import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  calendarDate,
  gameStatusLine,
  headerStatusLine,
  matchupLines,
  matchupTitle,
  officialLine,
  resultFor,
  scheduleDate,
  winnerOf
} from './format'

const game = {
  homeTeamId: 'tem_home',
  awayTeamId: 'tem_away',
  homeTeamName: 'Bay Stars',
  awayTeamName: 'Alta Hawks'
}

describe('how a fixture is written', function () {
  it('states the fixture when there is no side to take', function () {
    expect(matchupLines(game)).deep.equals({
      first: 'Alta Hawks',
      second: '@ Bay Stars'
    })
  })

  it('says `@` when the team travelled', function () {
    expect(matchupLines(game, 'tem_away')).deep.equals({
      first: 'Alta Hawks',
      second: '@ Bay Stars'
    })
  })

  it('says `vs` when the team was at home', function () {
    expect(matchupLines(game, 'tem_home')).deep.equals({
      first: 'Bay Stars',
      second: 'vs Alta Hawks'
    })
  })

  it('falls back to the fixture for a team that is not playing', function () {
    expect(matchupLines(game, 'tem_someone_else').second).equals('@ Bay Stars')
  })

  it('names a practice Practice and any other event by its title, in place of the teams', function () {
    const event = {
      ...game,
      awayTeamName: '',
      eventKind: 'event' as const,
      title: 'Morning drills'
    }
    expect(
      matchupLines({ ...event, eventType: 'practice' }, 'tem_home')
    ).deep.equals({ first: 'Practice', second: '' })
    expect(
      matchupLines({ ...event, eventType: 'other', title: 'Team dinner' })
    ).deep.equals({ first: 'Team dinner', second: '' })
    expect(
      matchupLines({ ...event, eventType: 'other', title: '  ' })
    ).deep.equals({ first: 'Event', second: '' })
    expect(
      matchupLines({ ...game, eventType: 'game' }, 'tem_home')
    ).deep.equals({ first: 'Bay Stars', second: 'vs Alta Hawks' })
  })
})

describe('the word between the two scores', function () {
  const played = {
    startAt: '2026-09-06T19:00:00Z',
    awayScore: 2,
    homeScore: 1
  }

  it('says when an unscored game is, rather than calling it 0–0', function () {
    const line = gameStatusLine({
      ...played,
      status: 'scheduled',
      awayScore: null,
      homeScore: null
    })
    expect(line).does.not.equal('FINAL')
    expect(line.length).is.greaterThan(0)
  })

  it('calls a finished game final', function () {
    expect(gameStatusLine({ ...played, status: 'final' })).equals('FINAL')
    expect(
      winnerOf({ ...played, status: 'final', homeTeamId: 'tem_home' })
    ).equals('away')
    expect(
      resultFor(
        {
          ...played,
          status: 'final',
          homeTeamId: 'tem_home',
          awayTeamId: 'tem_away'
        },
        'tem_home'
      )
    ).deep.equals({ label: 'L 1–2', tone: 'loss' })
  })

  it('does not call a game final while it is still being played', function () {
    const live = { ...played, status: 'inProgress' as const }
    expect(gameStatusLine(live)).equals('IN PROGRESS')
    expect(
      gameStatusLine({
        ...live,
        startAt: new Date().toISOString(),
        isGameLive: true
      })
    ).equals('LIVE')
    expect(winnerOf({ ...live, homeTeamId: 'tem_home' })).equals(undefined)
    expect(
      resultFor(
        { ...live, homeTeamId: 'tem_home', awayTeamId: 'tem_away' },
        'tem_home'
      )
    ).equals(undefined)
  })
})

describe('an official result', function () {
  const teams = { homeTeamId: 'tem_home', awayTeamId: 'tem_away' }
  const awayForfeits = {
    kind: 'forfeit' as const,
    forfeitingTeamId: 'tem_away',
    homeScore: 7,
    awayScore: 0,
    doubleForfeit: null
  }
  const homeForfeits = {
    ...awayForfeits,
    forfeitingTeamId: 'tem_home',
    homeScore: 0,
    awayScore: 7
  }
  const lossForBoth = {
    kind: 'doubleForfeit' as const,
    forfeitingTeamId: null,
    homeScore: 0,
    awayScore: 0,
    doubleForfeit: 'lossForBoth' as const
  }
  const noResult = { ...lossForBoth, doubleForfeit: 'noResult' as const }
  const forfeited = {
    ...teams,
    startAt: '2026-09-06T19:00:00Z',
    status: 'final',
    awayScore: 4,
    homeScore: 9,
    officialResult: awayForfeits
  }
  const unplayed = { ...forfeited, awayScore: null, homeScore: null }

  it("writes the winner's official runs first, whichever side won", function () {
    expect(officialLine(awayForfeits)).equals('Forfeit: 7\u20130')
    expect(officialLine(homeForfeits)).equals('Forfeit: 7\u20130')
    expect(officialLine(lossForBoth)).equals('Double forfeit')
    expect(officialLine(noResult)).equals('Double forfeit')
  })

  it('is the status line of a final game that holds one', function () {
    expect(gameStatusLine({ ...forfeited, awayScore: 0, homeScore: 7 })).equals(
      'Forfeit: 7\u20130'
    )
    expect(
      gameStatusLine({ ...forfeited, officialResult: lossForBoth })
    ).equals('Double forfeit')
    expect(gameStatusLine({ ...forfeited, officialResult: null })).equals(
      'FINAL'
    )
    expect(gameStatusLine({ ...forfeited, officialResult: undefined })).equals(
      'FINAL'
    )
  })

  it('counts only while the game is final', function () {
    const reopened = { ...forfeited, status: 'inProgress' }
    expect(gameStatusLine(reopened)).equals('IN PROGRESS')
    expect(headerStatusLine(reopened)).equals('IN PROGRESS')
    expect(winnerOf(reopened)).equals(undefined)
    expect(resultFor(reopened, 'tem_home')).equals(undefined)
  })

  it('heads the game page with the played score beside it', function () {
    expect(headerStatusLine(forfeited)).equals(
      'Final 4\u20139 \u00b7 Forfeit: 7\u20130'
    )
    expect(headerStatusLine(unplayed)).equals('Forfeit: 7\u20130')
    expect(headerStatusLine({ ...unplayed, officialResult: noResult })).equals(
      'Double forfeit'
    )
    expect(headerStatusLine({ ...forfeited, officialResult: null })).equals(
      'FINAL'
    )
  })

  it('gives the win to the side that did not forfeit, and none for a double forfeit', function () {
    expect(winnerOf(forfeited)).equals('home')
    expect(winnerOf({ ...forfeited, officialResult: homeForfeits })).equals(
      'away'
    )
    expect(winnerOf({ ...forfeited, officialResult: lossForBoth })).equals(
      undefined
    )
    expect(winnerOf({ ...forfeited, officialResult: noResult })).equals(
      undefined
    )
    // The forfeit decides even when the forfeiter won the played game.
    expect(
      winnerOf({
        ...forfeited,
        awayScore: 9,
        homeScore: 4,
        officialResult: awayForfeits
      })
    ).equals('home')
  })

  it("labels the pill from each team's side", function () {
    expect(resultFor(forfeited, 'tem_home')).deep.equals({
      label: 'W 7\u20130 \u00b7 Forfeit',
      tone: 'win'
    })
    expect(resultFor(forfeited, 'tem_away')).deep.equals({
      label: 'L 0\u20137 \u00b7 Forfeit',
      tone: 'loss'
    })
    expect(
      resultFor({ ...unplayed, officialResult: homeForfeits }, 'tem_away')
    ).deep.equals({ label: 'W 7\u20130 \u00b7 Forfeit', tone: 'win' })
    for (const side of ['tem_home', 'tem_away']) {
      expect(
        resultFor({ ...forfeited, officialResult: lossForBoth }, side)
      ).deep.equals({ label: 'L \u00b7 Double forfeit', tone: 'loss' })
      expect(
        resultFor({ ...forfeited, officialResult: noResult }, side)
      ).deep.equals({ label: 'Double forfeit', tone: 'neutral' })
    }
  })

  it('leaves ties and played games as they were', function () {
    const plain = { ...forfeited, officialResult: null }
    expect(resultFor(plain, 'tem_home')).deep.equals({
      label: 'W 9\u20134',
      tone: 'win'
    })
    expect(
      resultFor({ ...plain, awayScore: 3, homeScore: 3 }, 'tem_away')
    ).deep.equals({ label: 'T 3\u20133', tone: 'neutral' })
    expect(winnerOf({ ...plain, awayScore: 3, homeScore: 3 })).equals(undefined)
  })
})

describe('a date on a record', function () {
  it('carries the year, because accounts outlive a division', function () {
    // Midday UTC, so the day cannot slide either way with the time zone.
    expect(calendarDate('2026-05-20T12:00:00Z')).contains('2026')
    expect(calendarDate('2026-05-20T12:00:00Z')).contains('20')
  })

  it('says nothing rather than guessing', function () {
    // Never signed in is a fact, not a date to be confirmed.
    expect(calendarDate(null)).equals('\u2014')
    expect(calendarDate('not a date')).equals('\u2014')
  })
})

describe('a date on a schedule row', function () {
  const iso = '2026-10-04T23:45:00.000Z'
  const when = new Date(iso)

  it('uses en-US for the month, the day, and the weekday and time', function () {
    const written = scheduleDate(iso)
    expect(written.month).equals(
      when.toLocaleDateString('en-US', { month: 'short' })
    )
    expect(written.day).equals(
      when.toLocaleDateString('en-US', { day: '2-digit' })
    )
    expect(written.day).matches(/^\d{2}$/)
    expect(written.when).equals(
      `${when.toLocaleDateString('en-US', { weekday: 'short' })} \u00b7 ${when.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`
    )
    expect(written.when).matches(/AM|PM/)
    expect(written.month).not.equals(
      when.toLocaleDateString('fr-FR', { month: 'short' })
    )
  })

  it('says nothing it does not know', function () {
    expect(scheduleDate(null)).deep.equals({
      month: '\u2014',
      day: '',
      weekday: '',
      time: '',
      when: ''
    })
    expect(scheduleDate('not a date')).deep.equals({
      month: '\u2014',
      day: '',
      weekday: '',
      time: '',
      when: ''
    })
  })
})

describe('matchup titles', () => {
  it('joins games and events without empty title parts', () => {
    expect(matchupTitle(matchupLines(game))).equals('Alta Hawks @ Bay Stars')
    expect(matchupTitle({ first: 'Practice', second: '' })).equals('Practice')
  })
})
