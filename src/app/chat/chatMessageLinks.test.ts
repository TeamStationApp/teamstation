import { expect } from 'chai'

import { userIdOfGumbo } from '../../common/userId'
import {
  chatLinkAddress,
  chatLinkRoute,
  chatLinkSpans
} from './chatMessageLinks'

describe('chat message links', () => {
  const texts = (body: string): string[] =>
    chatLinkSpans(body).map(span => {
      expect(body.slice(span.start, span.end)).equals(span.text)
      return span.text
    })

  it('preserves offsets, punctuation, long paths and multiple visible destinations', () => {
    const full = 'https://example.org/wiki/A_(B)?x=1#top'
    const body =
      '⚾ See (' +
      full +
      '), then www.example.com:8443/a and\nteamstation.app/x.'
    expect(texts(body)).deep.equals([
      full,
      'www.example.com:8443/a',
      'teamstation.app/x'
    ])
    expect(chatLinkAddress(full)?.href).equals(full)
    expect(chatLinkAddress('www.example.com:8443/a')?.href).equals(
      'https://www.example.com:8443/a'
    )
    expect(chatLinkAddress('teamstation.app/x')?.href).equals(
      'https://teamstation.app/x'
    )
    expect(texts('http://example.test/x https://example.org')).deep.equals([
      'http://example.test/x',
      'https://example.org'
    ])
  })

  it('keeps sentence punctuation and paired emphasis outside explicit addresses', () => {
    const host = 'https://example.org'
    for (const body of [
      '試合は ' + host + '。',
      '「' + host + '！」',
      'Visit ' + host + '— then choose a team.',
      '**' + host + '**',
      '__' + host + '__!',
      '⚾ ***' + host + '/score***。'
    ]) {
      expect(texts(body), body).deep.equals([
        body.includes('/score') ? host + '/score' : host
      ])
    }
    expect(texts(host + '/a*b*c')).deep.equals([host + '/a*b*c'])
    expect(texts('**https://example.org:bad/path**')).deep.equals([])
    expect(texts('https://example.org。other.example/path')).deep.equals([])
  })

  it('recognizes links separated by dashes in running text', () => {
    const first = 'https://example.org'
    const second = 'https://example.net/team'
    expect(texts('See ' + first + '—registration opens today')).deep.equals([
      first
    ])
    expect(texts(first + '—' + second)).deep.equals([first, second])
    expect(texts(first + ':bad/path—' + second)).deep.equals([second])
    expect(texts('data:text/plain,team—' + second)).deep.equals([])
  })

  it('preserves word-internal apostrophes in paths and queries', () => {
    for (const url of [
      'https://example.org/King’s-Cup/schedule',
      'https://example.org/schedule?team=O’Neill',
      'https://example.org/Équipe?name=D’André',
      'https://example.org/O’N’É'
    ]) {
      expect(texts('See ‘' + url + '’ today.')).deep.equals([url])
      expect(chatLinkAddress(url)?.href).equals(new URL(url).href)
    }
    expect(texts('custom:O’Neill/https://example.org')).deep.equals([])
  })

  it('keeps punctuation outside bare addresses with a port', () => {
    expect(
      texts('Read (example.org:8443), then example.com:8080.')
    ).deep.equals(['example.org:8443', 'example.com:8080'])
    expect(texts('“Example.org:443/a”')).deep.equals(['Example.org:443/a'])
    expect(texts('123.example.org:8080 / café.example.org:8443.')).deep.equals([
      '123.example.org:8080',
      'café.example.org:8443'
    ])
    expect(
      texts('⚾ (example.org:8443),(example.net:8444),[example.com:80/a(b)].')
    ).deep.equals([
      'example.org:8443',
      'example.net:8444',
      'example.com:80/a(b)'
    ])
    expect(texts('example.org:65535,example.net:65536')).deep.equals([
      'example.org:65535'
    ])
    expect(texts('example.org:99999.')).deep.equals([])
  })

  it('leaves files, decimal numbers, mail, other schemes and ambiguous text alone', () => {
    for (const body of [
      '2.50 notes.pdf video.MOV archive.zip',
      'me@example.org',
      'tel:example.org',
      'javascript:https://example.org',
      'ftp://example.org/x',
      'data:text/plain,https://example.org',
      '//www.example.org',
      'https://user@example.org',
      'https://example.org\\@example.net',
      'https://example.org/\u202Ename',
      'plain text',
      'x'.repeat(17000) + '.com'
    ])
      expect(texts(body), body.slice(0, 40)).deep.equals([])
    expect(texts('www.example.zip https://example.mov/doc.pdf')).deep.equals([
      'www.example.zip',
      'https://example.mov/doc.pdf'
    ])
    expect(texts('Release 1.20.5 and https://example.net/end')).deep.equals([
      'https://example.net/end'
    ])
  })

  it('leaves the entire email address plain alongside an independent web link', () => {
    const link = 'https://example.org/team'
    for (const email of [
      'first.name@example.com',
      'first.name+team@example.com',
      'first.name@localhost',
      '"first.name"@example.org',
      '"foo.org / sports.news"@example.com',
      '"https://example.org"@example.com',
      'www.example.org@example.com'
    ]) {
      expect(texts(email + ',' + link), email).deep.equals([link])
    }
    for (const url of [
      'www.example.org/send?to=first.name@example.net',
      'https://example.org/people/first.name@example.net'
    ])
      expect(texts(url)).deep.equals([url])
  })

  it('keeps nested destinations in web queries and fragments inside the outer address', () => {
    for (const value of [
      'www.example.org/share?url=https://example.net/song',
      'example.org:8443/#https://example.net/song',
      'www.example.org/go?doc=(custom:https://example.net)'
    ]) {
      expect(texts(value)).deep.equals([value])
      expect(chatLinkAddress(value)?.href).equals('https://' + value)
    }
  })

  it('isolates unsupported schemes at the candidate boundary', () => {
    for (const value of [
      '[map](custom:https://example.org)',
      '**custom:https://example.org**',
      '—custom:https://example.org',
      '[map]:custom:https://example.org'
    ])
      expect(texts(value)).deep.equals([])
    expect(texts('ftp://example.org/a,https://example.com')).deep.equals([
      'https://example.com'
    ])
    expect(texts('custom:https://example.org;www.example.com')).deep.equals([
      'www.example.com'
    ])
    expect(texts('data:text/plain,https://example.org')).deep.equals([])
  })

  it('recognizes ambiguous extensions only with an explicit web address', () => {
    expect(
      texts('Main.java config.properties report.pub handbook.mobi')
    ).deep.equals([])
    expect(
      texts('example.org/clips/final.mov example.org/download?file=archive.zip')
    ).deep.equals([
      'example.org/clips/final.mov',
      'example.org/download?file=archive.zip'
    ])
    expect(texts('www.main.java https://report.pub')).deep.equals([
      'www.main.java',
      'https://report.pub'
    ])
  })

  it('keeps escaped explicit hosts and complete data payloads plain', () => {
    const encoded = 'https://exa%6Dple.org/doc'
    for (const malformed of [
      'https://example..org/path',
      'https://example.org:bad/path',
      'https://@example.org/doc'
    ]) {
      expect(texts(malformed + ',https://example.com')).deep.equals([
        'https://example.com'
      ])
    }
    expect(texts('See https://example.org.')).deep.equals([
      'https://example.org'
    ])
    expect(texts('http://[::1]:8080/page')).deep.equals([
      'http://[::1]:8080/page'
    ])
    expect(chatLinkAddress(encoded)).equals(undefined)
    expect(texts(encoded + ',https://example.com')).deep.equals([
      'https://example.com'
    ])
    expect(
      texts('data:text/plain,top,https://example.org https://example.net')
    ).deep.equals(['https://example.net'])
    for (const character of ['\u00AD', '\u034F', '\uFE0F', '\uFEFF']) {
      const value = 'https://exa' + character + 'mple.org/'
      expect(texts(value)).deep.equals([])
      expect(chatLinkAddress(value)).equals(undefined)
    }
  })

  it('keeps complete characters in long links and leaves oversized tokens plain', () => {
    const link = 'https://example.org/' + '😀'.repeat(5050)
    expect(texts(link)).deep.equals([link])
    expect(texts('https://example.org/⚾️')).deep.equals([
      'https://example.org/⚾️'
    ])
    const oversized = link + '😀'.repeat(3100)
    expect(texts(oversized)).deep.equals([])
    expect(chatLinkAddress(oversized)).equals(undefined)
  })

  it('rejects C1 and bidi controls before detection and activation', () => {
    for (const control of ['\u0080', '\u009F', '\u061C', '\u200F', '\u2067']) {
      const value = 'https://example.org/a' + control + 'b'
      expect(texts(value)).deep.equals([])
      expect(chatLinkAddress(value)).equals(undefined)
    }
  })

  it('checks the URL again at activation', () => {
    for (const value of [
      '',
      'no domain',
      'file:///tmp/test.pdf',
      'https:///x',
      'https://@x.com',
      'https://example.org:99999',
      'javascript:window.x',
      'https://u:p@example.org',
      'https://example.org/\u0000',
      'https://example.org\\path'
    ])
      expect(chatLinkAddress(value), value).equals(undefined)
    expect(chatLinkAddress('HTTP://EXAMPLE.ORG/a?b=1#c')?.href).equals(
      'http://example.org/a?b=1#c'
    )
  })

  const origin = 'https://app.example.test'
  const active = 'https://seat.example.test'
  const route = (url: string): ReturnType<typeof chatLinkRoute> =>
    chatLinkRoute(new URL(url), active, origin)
  it('routes exact application hosts and preserves aliases and the active deployment', () => {
    expect(route(active + '/schedule?when=past')).deep.equals({
      name: 'schedule',
      when: 'past'
    })
    expect(route(origin + '/')).deep.equals({ name: 'home' })
    for (const host of [
      'app.teamstation.app',
      'web.teamstation.app',
      'teamstation.app'
    ]) {
      expect(route('https://' + host + '/i/sample')).deep.equals({
        name: 'join',
        code: 'sample'
      })
    }
    expect(route(active + '/c/invite/sample')).deep.equals({
      name: 'join',
      code: 'sample'
    })
    expect(route(active + '/video-channels/invite/sample/')).deep.equals({
      name: 'join',
      code: 'sample'
    })
    expect(route(active + '/games/demo?tab=score')).deep.equals({
      name: 'scoreOptions',
      gameId: 'demo'
    })
  })
  it('keeps unknown paths, lookalikes, other ports and malformed paths out of the router', () => {
    for (const url of [
      active + '/unrecognized',
      active + '/games/demo/unrecognized',
      active + '/schedule/unrecognized',
      'https://app.teamstation.app.example.com/schedule',
      'https://app.teamstation.app:123/schedule',
      active + '/venues/%ZZ'
    ])
      expect(route(url), url).equals(undefined)
  })
  it('recognizes complete paths after normalizing equivalent spellings', () => {
    expect(route(active + '/node/users/?tab=users')).deep.equals({
      name: 'userManagement',
      tab: 'users'
    })
    expect(route(active + '/sche%64ule/?when=past')).deep.equals({
      name: 'schedule',
      when: 'past'
    })
    expect(route(active + '/venues/one%2ftwo')).deep.equals({
      name: 'venue',
      venueId: 'one/two'
    })
    for (const path of [
      '/node%2Fusers',
      '/teams/t1/unrecognized?tab=roster',
      '/games/g1/bad?tab=score',
      '/players/2/unknown',
      '/signin/code/extra',
      '/venues/%ZZ'
    ]) {
      expect(route(active + path), path).equals(undefined)
    }
    for (const [path, name] of [
      ['/teams/t1/manage', 'groupSettings'],
      ['/teams/t1/people/2', 'person'],
      ['/players/2', 'player'],
      ['/node/users/2/account', 'adminAccount'],
      ['/signin-browser/sample', 'signInLink'],
      ['/signin-browser', 'signIn'],
      ['/account/tv', 'teamStationTv']
    ])
      expect(route(origin + path)?.name, path).equals(name)
  })

  it('opens a 1.x division link in the app, as the division it names', () => {
    expect(route(active + '/seasons/sea_1?tab=standings')).deep.equals({
      name: 'division',
      divisionId: 'sea_1',
      tab: 'standings',
      when: undefined
    })
    expect(route(active + '/seasons/sea_1/people/2')).deep.equals({
      name: 'person',
      kind: 'division',
      id: 'sea_1',
      userId: userIdOfGumbo(2)
    })
    expect(
      route(active + `/seasons/sea_1/people/${userIdOfGumbo(2)}`)?.name
    ).equals('person')
    for (const [path, name] of [
      ['/seasons/sea_1/manage', 'groupSettings'],
      ['/groups/season/sea_1/settings', 'groupSettings'],
      ['/groups/league/lea_1/scheduler/seasons/sea_1', 'scheduleDivision']
    ])
      expect(route(active + path)?.name, path).equals(name)
    // Not a path the router reads: the browser's.
    expect(route(active + '/seasons/sea_1/unrecognized')).equals(undefined)
  })

  it('opens a league season’s link on its Season screen', () => {
    expect(route(active + '/seasons/szn_1')).deep.equals({
      name: 'season',
      seasonId: 'szn_1'
    })
  })

  it('drops tokens from production links when a native build has no verified origin', () => {
    for (const prefix of ['https://app.teamstation.app', active]) {
      expect(
        chatLinkRoute(new URL(prefix + '/signin/sample'), active, undefined)
      ).deep.equals({ name: 'signIn' })
      expect(
        chatLinkRoute(
          new URL(prefix + '/tv-login?token=' + 'a'.repeat(43)),
          active,
          undefined
        )
      ).deep.equals({ name: 'teamStationTv' })
    }
  })

  it('opens the sign-in form for Google’s return, whoever’s link it is', () => {
    const path = '/google-sign-in?request=r1&code=c1'
    for (const start of [active, origin])
      expect(route(start + path), start).deep.equals({ name: 'signIn' })
  })

  it('honors the verified origin for sign-in and TV links', () => {
    expect(
      chatLinkRoute(
        new URL('http://app.example.test/signin/code'),
        'http://app.example.test',
        origin
      )
    ).deep.equals({ name: 'signIn' })
    expect(route(active + '/signin/code')).deep.equals({ name: 'signIn' })
    expect(route(origin + '/signin/code')?.name).equals('signInLink')
    const path = '/tv-login?token=' + 'a'.repeat(43)
    expect(route(active + path)).deep.equals({ name: 'teamStationTv' })
    expect(route(origin + path)).deep.equals({
      name: 'teamStationTv',
      token: 'a'.repeat(43)
    })
  })
})
