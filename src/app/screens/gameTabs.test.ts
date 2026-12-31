import { expect } from 'chai'
import { describe, it } from 'mocha'

import { asGameDetail, type GameDetail } from '../../common/api'
import { defaultEventTab } from './eventTabPolicy'
import {
  gameActions,
  type GameTabPill,
  gameTabs,
  hasRecapPill,
  heroCoachSides,
  heroReplay,
  sectionIndex
} from './gameTabs'

function gameWith(fields: Partial<GameDetail>): GameDetail {
  return {
    ...asGameDetail({
      nonMemberView: false,
      id: 'g1',
      awayTeamId: 'away',
      homeTeamId: 'home',
      awayTeamName: 'Badgers (Ripken)',
      homeTeamName: 'Amber Gardens',
      divisionId: null,
      startAt: null,
      venue: null,
      status: 'scheduled',
      homeScore: null,
      awayScore: null,
      ingestStatus: 'pending',
      ingestMessage: null,
      videos: []
    }),
    assignedRoles: {
      away: ['coach'],
      home: ['coach', 'scorekeeper', 'songkeeper', 'videographer']
    },
    ...fields
  }
}

const onRecordGame = (): void => undefined

function ids(pills: Array<{ id: string }>): string[] {
  return pills.map(pill => pill.id)
}

describe('the pills across a game', function () {
  it('filters hero actions by assigned roles, never implied admin or coaching powers', () => {
    const callbacks = {
      onRecordGame,
      onCoachGame: () => undefined,
      onDjGame: () => undefined
    }
    const game = gameWith({
      canScore: true,
      canDj: true,
      coachSides: ['away', 'home']
    })
    for (const [roles, expected] of [
      [[], []],
      [['admin'], []],
      [['coach'], ['coach']],
      [['scorekeeper'], ['score']],
      [['songkeeper'], ['dj']],
      [['videographer'], ['record']],
      [
        ['admin', 'coach', 'scorekeeper'],
        ['score', 'coach']
      ]
    ] as Array<[GameDetail['assignedRoles']['home'], string[]]>) {
      for (const side of ['away', 'home'] as const) {
        const assignedRoles = { away: [], home: [], [side]: roles }
        expect(
          ids(gameActions({ ...callbacks, game: { ...game, assignedRoles } }))
        ).deep.equals(expected)
      }
    }
    expect(
      heroCoachSides({
        ...game,
        assignedRoles: { away: ['admin'], home: ['coach'] }
      })
    ).deep.equals(['home'])
    // An assistant coaches his side as a coach does.
    expect(
      heroCoachSides({
        ...game,
        assignedRoles: { away: ['assistant'], home: ['scorekeeper'] }
      })
    ).deep.equals(['away'])
    expect(
      gameActions({ ...callbacks, game: { ...game, eventKind: 'event' } })
    ).deep.equals([])
  })
  it('keeps Settings outside the content pills', () => {
    expect(
      ids(
        gameTabs({
          game: gameWith({ canScore: true, canDj: true }),
          onRecordGame
        })
      )
    ).deep.equals(['info', 'boxScore', 'watch'])
  })
  it('puts Recap first on a game with a written recap, and on no event', () => {
    const final = gameWith({
      status: 'final',
      homeScore: 3,
      awayScore: 4,
      hasScoringEvents: true,
      hasRecap: true
    })
    const pills = gameTabs({ game: final })
    expect(ids(pills)).deep.equals([
      'recap',
      'boxScore',
      'watch',
      'plays',
      'info'
    ])
    expect(pills[0].label).equals('Recap')
    expect(hasRecapPill(final)).equals(true)
    for (const fields of [
      { hasRecap: undefined },
      { hasRecap: false },
      { eventKind: 'event' as const }
    ]) {
      const game = { ...final, ...fields }
      expect(hasRecapPill(game)).equals(false)
      expect(ids(gameTabs({ game }))).not.includes('recap')
    }
  })

  it('places a section beside a pill that has just gone, as the strip has them', () => {
    const strip = (...of: Array<GameTabPill['id']>): GameTabPill[] =>
      of.map(id => ({ id, label: id }))
    const before = strip('recap', 'watch', 'boxScore', 'info')
    const after = strip('watch', 'boxScore', 'info')
    // Videos takes over from Recap: to its right, as a tap would have it.
    expect(sectionIndex(before, before, 'recap')).equals(1)
    expect(sectionIndex(before, after, 'watch')).equals(2)
    // Plays goes, and the section before it takes over: to its left.
    expect(
      sectionIndex(
        strip('boxScore', 'watch', 'plays', 'info'),
        strip('info', 'boxScore', 'watch'),
        'info'
      )
    ).equals(1)
    expect(sectionIndex([], after, 'info')).equals(3)
    expect(sectionIndex(before, after, 'plays')).equals(-1)
    // The strip turns round: the first before, and the first after.
    const played = strip('boxScore', 'watch', 'info')
    const unplayed = strip('info', 'boxScore', 'watch')
    const reopened = sectionIndex(played, unplayed, 'info', {
      id: 'boxScore',
      index: 1
    })
    expect(reopened).above(0).and.below(1)
    // And back before the page was drawn again.
    expect(
      sectionIndex(unplayed, played, 'boxScore', {
        id: 'info',
        index: reopened
      })
    )
      .above(0)
      .and.below(reopened)
    // The last before, which stands first after: the other goes right of it.
    expect(
      sectionIndex(played, unplayed, 'boxScore', { id: 'info', index: 3 })
    ).equals(4)
    // A tap: where its pill is.
    expect(
      sectionIndex(played, played, 'info', { id: 'boxScore', index: 1 })
    ).equals(3)
    // The same section has its own place, and so has one after a stranger.
    expect(
      sectionIndex(played, unplayed, 'boxScore', { id: 'boxScore', index: 1 })
    ).equals(2)
    expect(
      sectionIndex(played, played, 'info', { id: 'recap', index: 1 })
    ).equals(3)
  })

  it('offers Score to a scorer of an unscored game', function () {
    const game = gameWith({ canScore: true })
    expect(ids(gameTabs({ game }))).deep.equals(['info', 'boxScore', 'watch'])
    expect(gameActions({ game })).deep.equals([{ id: 'score', label: 'Score' }])
  })

  it('offers it while only the scoreboard is open', function () {
    const game = gameWith({
      canScore: true,
      status: 'inProgress',
      homeScore: 3,
      awayScore: 4,
      scoreboard: { open: true, mayOverride: true }
    })
    expect(ids(gameActions({ game }))).includes('score')
  })

  it('offers it to take up a game TeamStation is scoring', function () {
    const game = gameWith({
      canScore: true,
      status: 'inProgress',
      homeScore: 3,
      awayScore: 4,
      scoringOwner: 'teamstation'
    })
    expect(ids(gameActions({ game }))).includes('score')
  })

  it('offers nothing on a final game, whoever looks and whatever the device can do', function () {
    const everything = {
      canScore: true,
      canDj: true,
      coachSides: ['away', 'home'] as GameDetail['coachSides'],
      scoringOwner: 'teamstation' as const,
      scoreboard: { open: true, mayOverride: true }
    }
    const device = {
      onRecordGame,
      onCoachGame: () => undefined,
      onDjGame: () => undefined
    }
    const every = ['score', 'record', 'coach', 'dj']
    for (const status of ['scheduled', 'inProgress'] as const)
      expect(
        ids(
          gameActions({ ...device, game: gameWith({ ...everything, status }) })
        ),
        status
      ).deep.equals(every)
    // A cancelled one is as it was: whatever its scoreboard still allows.
    expect(
      ids(
        gameActions({
          ...device,
          game: gameWith({ ...everything, status: 'cancelled' })
        })
      )
    ).includes('record')
    const final = gameWith({ ...everything, status: 'final' })
    expect(gameActions({ ...device, game: final })).deep.equals([])
    for (const roles of [
      ['admin'],
      ['coach'],
      ['assistant'],
      ['scorekeeper'],
      ['songkeeper'],
      ['videographer']
    ] as Array<GameDetail['assignedRoles']['home']>)
      expect(
        gameActions({
          ...device,
          game: { ...final, assignedRoles: { away: [], home: roles } }
        }),
        roles.join()
      ).deep.equals([])
  })

  it('leaves it out when there is nothing behind it', function () {
    const game = gameWith({
      canScore: true,
      status: 'final',
      homeScore: 3,
      awayScore: 4,
      scoreboard: { open: false, mayOverride: true }
    })
    expect(ids(gameTabs({ game }))).deep.equals(['boxScore', 'watch', 'info'])
    expect(gameActions({ game })).deep.equals([])
  })

  it('leaves it out for somebody who may not score', function () {
    const game = gameWith({
      canScore: false,
      scoreboard: { open: true, mayOverride: false }
    })
    expect(ids(gameTabs({ game, onRecordGame }))).deep.equals([
      'info',
      'boxScore',
      'watch'
    ])
  })

  it('offers Record with a camera recording controller', function () {
    const actions = gameActions({
      game: gameWith({ canDj: true }),
      onRecordGame
    })
    expect(ids(actions)).deep.equals(['record'])
    expect(actions[0].label).equals('Record')
  })

  it('puts Score before Record', function () {
    const actions = gameActions({
      game: gameWith({ canScore: true, canDj: true }),
      onRecordGame
    })
    expect(ids(actions)).deep.equals(['score', 'record'])
  })

  it('leaves Record out without a supported, authorized recording controller', function () {
    const game = gameWith({ canScore: true, canDj: true })
    expect(ids(gameActions({ game }))).deep.equals(['score'])
    expect(
      ids(gameActions({ game: gameWith({ canDj: false }), onRecordGame }))
    ).deep.equals(['record'])
  })
  it('keeps Info as the only titled-event content tab', () => {
    expect(
      ids(gameTabs({ game: gameWith({ eventKind: 'event' }) }))
    ).deep.equals(['info'])
  })

  const onCoachGame = (): void => undefined

  it('orders Score, Record, Coach, DJ by independent capabilities', function () {
    const input = {
      game: gameWith({ canScore: true, canDj: true, coachSides: ['home'] }),
      onRecordGame,
      onCoachGame,
      onDjGame: () => undefined
    }
    expect(ids(gameTabs(input))).deep.equals(['info', 'boxScore', 'watch'])
    expect(gameActions(input)).deep.equals([
      { id: 'score', label: 'Score' },
      { id: 'record', label: 'Record' },
      { id: 'coach', label: 'Coach' },
      { id: 'dj', label: 'DJ' }
    ])
  })

  it('offers Coach to a head coach who does not score (U23)', function () {
    const game = gameWith({ coachSides: ['away', 'home'] })
    expect(ids(gameTabs({ game, onCoachGame }))).deep.equals([
      'info',
      'boxScore',
      'watch'
    ])
    expect(ids(gameActions({ game, onCoachGame }))).deep.equals(['coach'])
  })

  it('leaves Coach Game out for a scorekeeper, a member, a cancelled game, or no way to open it (U23)', function () {
    // A member coaches no side.
    expect(
      ids(gameTabs({ game: gameWith({ coachSides: [] }), onCoachGame }))
    ).deep.equals(['info', 'boxScore', 'watch'])
    // A scorekeeper only scores.
    expect(
      ids(
        gameActions({
          game: gameWith({ canScore: true, coachSides: [] }),
          onCoachGame
        })
      )
    ).deep.equals(['score'])
    expect(
      ids(
        gameActions({
          game: gameWith({ coachSides: ['home'], status: 'cancelled' }),
          onCoachGame
        })
      )
    ).not.includes('coach')
    expect(
      ids(gameActions({ game: gameWith({ coachSides: ['home'] }) }))
    ).not.includes('coach')
  })

  it('shares scoring availability with Coach and DJ without requiring scoring permission', () => {
    for (const fields of [
      { status: 'scheduled' as const },
      { status: 'inProgress' as const, scoringOwner: 'teamstation' as const },
      { status: 'final' as const, scoringOwner: 'teamstation' as const },
      {
        status: 'final' as const,
        scoreboard: { open: true, mayOverride: true }
      },
      { status: 'final' as const, homeScore: 3, awayScore: 2 },
      { status: 'cancelled' as const }
    ]) {
      const base = gameWith({ ...fields, canDj: true, coachSides: ['home'] })
      const score = ids(
        gameActions({ game: { ...base, canScore: true } })
      ).includes('score')
      const other = ids(
        gameActions({ game: base, onCoachGame, onDjGame: () => undefined })
      )
      expect(other.includes('coach')).equals(score)
      expect(other.includes('dj')).equals(score)
    }
    expect(
      ids(
        gameActions({
          game: gameWith({ canDj: false }),
          onDjGame: () => undefined
        })
      )
    ).not.includes('dj')
  })

  const startAt = '2027-04-10T18:00:00.000Z'
  const before = Date.parse(startAt) - 1
  const atStart = Date.parse(startAt)
  const live = [{ status: 'live' }] as GameDetail['videos']

  it('puts Box score first once a standing play exists', function () {
    const game = gameWith({ hasScoringEvents: true, startAt })
    expect(ids(gameTabs({ game, now: before }))).deep.equals([
      'boxScore',
      'watch',
      'plays',
      'info'
    ])
  })

  it('puts Videos first when a standing play and a live video coincide, even before the start', function () {
    const game = gameWith({
      hasScoringEvents: true,
      startAt,
      videos: live
    })
    expect(ids(gameTabs({ game, now: before }))).deep.equals([
      'watch',
      'plays',
      'boxScore',
      'info'
    ])
  })

  it('leaves Videos off the front of a live video when nobody has pitched and the start has not arrived', function () {
    const game = gameWith({ startAt, videos: live })
    expect(ids(gameTabs({ game, now: before }))).deep.equals([
      'info',
      'boxScore',
      'watch'
    ])
  })

  it('puts Videos first at the start time when a video is live, with or without a play', function () {
    const game = gameWith({ startAt, videos: live })
    expect(ids(gameTabs({ game, now: atStart }))).deep.equals([
      'watch',
      'boxScore',
      'info'
    ])
  })

  describe('Plays', function () {
    const scored = gameWith({ hasScoringEvents: true, startAt })

    it('follows Videos once a pitch is recorded, as the pill nobody lands on', function () {
      const pills = gameTabs({ game: scored, now: before })
      expect(pills.find(pill => pill.id === 'plays')).deep.equals({
        id: 'plays',
        label: 'Plays'
      })
      expect(ids(gameTabs({ game: scored, now: before }))).deep.equals([
        'boxScore',
        'watch',
        'plays',
        'info'
      ])
      expect(defaultEventTab(scored, before)).not.equals('plays')
    })

    it('follows Videos once the game is over, and while it is scored on a live video', function () {
      const final = { ...scored, status: 'final' as const, replayable: true }
      expect(ids(gameTabs({ game: final, now: before }))).deep.equals([
        'boxScore',
        'watch',
        'plays',
        'info'
      ])
      expect(defaultEventTab(final, before)).equals('boxScore')
      const scoring = {
        ...scored,
        status: 'inProgress' as const,
        replayable: true,
        videos: live
      }
      expect(ids(gameTabs({ game: scoring, now: atStart }))).deep.equals([
        'watch',
        'plays',
        'boxScore',
        'info'
      ])
      expect(defaultEventTab(scoring, atStart)).equals('watch')
    })

    it('is shown from a pitch of the at-bat in progress, which the server counts as scoring', function () {
      // `hasScoringEvents` is the server's `ts_play_has_started` over the
      // stored plays and `currentPlay`: one pitch in progress turns it on.
      const game = gameWith({
        status: 'inProgress',
        hasScoringEvents: true,
        startAt
      })
      expect(ids(gameTabs({ game, now: atStart }))).includes('plays')
    })

    it('is left out before the first pitch, on a final game with no pitch standing, and for an event', function () {
      for (const game of [
        gameWith({ startAt }),
        gameWith({ startAt, hasScoringEvents: false, status: 'final' }),
        gameWith({ startAt, status: 'final', replayable: true })
      ])
        expect(ids(gameTabs({ game, now: atStart }))).not.includes('plays')
      expect(
        ids(
          gameTabs({
            game: { ...scored, eventKind: 'event' },
            now: atStart
          })
        )
      ).deep.equals(['info'])
    })

    it('is never the section a reader lands on', function () {
      for (const game of [
        scored,
        { ...scored, status: 'final' },
        { ...scored, videos: live },
        { ...scored, status: 'inProgress' }
      ])
        for (const now of [before, atStart, atStart + 1e9])
          expect(defaultEventTab(game, now)).not.equals('plays')
    })
  })

  describe('Live / Replay', function () {
    const finished = gameWith({ status: 'final', replayable: true })

    it('is never a section pill, for a final or in-progress game a member can replay', function () {
      for (const game of [
        finished,
        { ...finished, canScore: true },
        { ...finished, status: 'inProgress' as const }
      ]) {
        const pills = gameTabs({ game })
        expect(ids(pills)).not.includes('replay')
        expect(pills.map(pill => pill.label)).not.includes('Live')
        expect(pills.map(pill => pill.label)).not.includes('Replay')
      }
      expect(ids(gameTabs({ game: finished }))).deep.equals([
        'boxScore',
        'watch',
        'info'
      ])
    })

    it('is the hero’s green Replay once a game TeamStation scored is over, and its red Live while it is scored', function () {
      for (const nonMemberView of [false, true]) {
        const game = { ...finished, nonMemberView }
        expect(heroReplay(game)).deep.equals({
          kind: 'replay',
          label: 'Replay'
        })
        const live = { ...game, status: 'inProgress' as const }
        expect(heroReplay(live)).deep.equals({ kind: 'live', label: 'Live' })
      }
    })

    it('is no button before the first pitch, once cancelled, with nothing stored, or for an event', function () {
      for (const game of [
        { ...finished, status: 'scheduled' as const },
        { ...finished, status: 'cancelled' as const },
        { ...finished, replayable: false },
        { ...finished, status: 'inProgress' as const, replayable: false },
        { ...finished, eventKind: 'event' as const }
      ])
        expect(heroReplay(game)).equals(null)
    })
  })
})
