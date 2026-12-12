import { expect } from 'chai'

import { userIdOfGumbo } from '../../common/userId'
import { routeOfUrl } from './deepLink'
import { routePath } from './routes'

describe('routeOfUrl', function () {
  it('keeps the TV issuer through an approved app host and discards foreign hosts', () => {
    const token = 'a'.repeat(43)
    const server = 'https://develop5.teamstation.app'
    const url = `https://develop.teamstation.app/tv-login?token=${token}&server=${encodeURIComponent(server)}`
    expect(
      routeOfUrl(url, { appOrigin: 'https://develop.teamstation.app' })
    ).deep.equals({ name: 'teamStationTv', token, server })
    expect(
      routeOfUrl(url, { appOrigin: 'https://app.teamstation.app' })
    ).deep.equals({ name: 'teamStationTv' })
  })

  it('reads the address people actually paste', function () {
    expect(
      routeOfUrl('https://app.teamstation.app/games/g1?t=734')
    ).deep.equals({
      name: 'game',
      gameId: 'g1',
      tab: 'watch',
      videoId: undefined,
      at: 734
    })
  })

  it('reads the app’s own scheme as the same place', function () {
    // No authority between the slashes, so `games` is a path segment and not a
    // host. React Native's own `URL` reads it as a host and loses the path,
    // which is why nothing here uses it.
    expect(routeOfUrl('teamstation://games/g1?t=734')).deep.equals(
      routeOfUrl('https://app.teamstation.app/games/g1?t=734')
    )
  })

  it('reads a moment on the game clock, negative before the game’s start, in either form', function () {
    for (const url of [
      'https://app.teamstation.app/games/g1?video=v1&gt=-95',
      'teamstation://games/g1?video=v1&gt=-95'
    ])
      expect(routeOfUrl(url)).deep.equals({
        name: 'game',
        gameId: 'g1',
        tab: 'watch',
        videoId: 'v1',
        gameAt: -95,
        at: undefined
      })
    expect(
      routePath(routeOfUrl('https://app.teamstation.app/games/g1?gt=3600'))
    ).equals('/games/g1?gt=3600')
  })

  it('reads an older link’s `t=` with its old meaning, beside a video and beside angles', function () {
    expect(
      routeOfUrl('https://app.teamstation.app/games/g1?video=v1&t=90')
    ).deep.include({ videoId: 'v1', at: 90 })
    expect(routeOfUrl('teamstation://games/g1?t=90&angles=v1,v2')).deep.include(
      { at: 90, angles: ['v1', 'v2'] }
    )
  })

  it('keeps the query on a scheme link', function () {
    expect(
      routeOfUrl('teamstation://players/1?tab=stats&division=s1')
    ).deep.equals({
      name: 'player',
      userId: userIdOfGumbo(1),
      tab: 'stats',
      divisionId: 's1',
      teamId: undefined,
      year: undefined
    })
  })

  it('opens a 1.x season link as the division it names, either way it came', function () {
    const division = {
      name: 'division',
      divisionId: 'sea_1',
      tab: 'standings',
      when: undefined
    }
    expect(
      routeOfUrl('https://app.teamstation.app/seasons/sea_1?tab=standings#top')
    ).deep.equals(division)
    expect(routeOfUrl('teamstation://seasons/sea_1?tab=standings')).deep.equals(
      division
    )
    expect(
      routeOfUrl('teamstation://players/1?tab=stats&season=s1')
    ).deep.equals(routeOfUrl('teamstation://players/1?tab=stats&division=s1'))
  })

  it('takes a sign-in link out of the mail', function () {
    expect(routeOfUrl('https://app.teamstation.app/signin/tok123')).deep.equals(
      { name: 'signInLink', token: 'tok123' }
    )
    // Links mailed before the request id was dropped still open.
    expect(
      routeOfUrl('https://app.teamstation.app/signin/tok123?r=req9')
    ).deep.equals({ name: 'signInLink', token: 'tok123' })
  })

  it('keeps the server an app link names, and takes it only from the app’s own host', function () {
    const link =
      'https://app1.example.test/signin/T?server=https%3A%2F%2Fseat.example.test'
    expect(
      routeOfUrl(link, { appOrigin: 'https://app1.example.test' })
    ).deep.equals({
      name: 'signInLink',
      token: 'T',
      server: 'https://seat.example.test'
    })
    expect(
      routeOfUrl('https://APP1.example.test/signin/T', {
        appOrigin: 'https://app1.example.test'
      })
    ).deep.equals({ name: 'signInLink', token: 'T' })
    // Another host's sign-in link is not this app's to spend.
    expect(
      routeOfUrl('https://other.example.test/signin/T', {
        appOrigin: 'https://app1.example.test'
      })
    ).deep.equals({ name: 'signIn' })
    // Other paths, and the app's own scheme, are read as they always were.
    expect(
      routeOfUrl('https://other.example.test/games/g1', {
        appOrigin: 'https://app1.example.test'
      }).name
    ).equals('game')
    expect(
      routeOfUrl('teamstation://signin/T', {
        appOrigin: 'https://app1.example.test'
      })
    ).deep.equals({ name: 'signInLink', token: 'T' })
  })

  it('takes an invite link in either form', function () {
    expect(routeOfUrl('https://app.teamstation.app/i/demo2026')).deep.equals({
      name: 'join',
      code: 'demo2026'
    })
    expect(routeOfUrl('teamstation://i/demo2026')).deep.equals({
      name: 'join',
      code: 'demo2026'
    })
  })

  it('reads a bare host as home', function () {
    expect(routeOfUrl('https://app.teamstation.app')).deep.equals({
      name: 'home'
    })
    expect(routeOfUrl('https://app.teamstation.app/')).deep.equals({
      name: 'home'
    })
  })

  it('drops a fragment, which addresses nothing here', function () {
    expect(
      routeOfUrl('https://app.teamstation.app/videos?when=all#top')
    ).deep.equals({ name: 'videos', when: 'all' })
  })

  it('takes a bare path', function () {
    expect(routeOfUrl('/teams/t1?tab=roster')).deep.equals({
      name: 'team',
      teamId: 't1',
      tab: 'roster'
    })
  })
})
