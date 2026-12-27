import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  calendarDate,
  gameStatusLine,
  matchupLines,
  matchupTitle,
  namedTeamsOf,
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

describe('a fixture with an open side', function () {
  const open = { ...game, awayTeamId: null, awayTeamName: 'TBD' }

  it('names the open side TBD from either side and from none', function () {
    expect(matchupLines(open)).deep.equals({
      first: 'TBD',
      second: '@ Bay Stars'
    })
    expect(matchupLines(open, 'tem_home')).deep.equals({
      first: 'Bay Stars',
      second: 'vs TBD'
    })
    expect(matchupTitle(matchupLines(open))).equals('TBD @ Bay Stars')
  })

  it('lists only the named teams, home first', function () {
    expect(namedTeamsOf(game)).deep.equals([
      { id: 'tem_home', name: 'Bay Stars' },
      { id: 'tem_away', name: 'Alta Hawks' }
    ])
    expect(namedTeamsOf(open)).deep.equals([
      { id: 'tem_home', name: 'Bay Stars' }
    ])
    expect(
      namedTeamsOf({ ...open, homeTeamId: null, homeTeamName: 'TBD' })
    ).deep.equals([])
  })

  it('gives the named team its result against TBD', function () {
    const final = {
      ...open,
      status: 'final',
      startAt: '2026-09-06T19:00:00Z',
      homeScore: 4,
      awayScore: 2
    }
    expect(resultFor(final, 'tem_home')).deep.equals({
      label: 'W 4–2',
      tone: 'win'
    })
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
    expect(winnerOf({ ...played, status: 'final' })).equals('away')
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
    expect(winnerOf(live)).equals(undefined)
    expect(
      resultFor(
        { ...live, homeTeamId: 'tem_home', awayTeamId: 'tem_away' },
        'tem_home'
      )
    ).equals(undefined)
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
