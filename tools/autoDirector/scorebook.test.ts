import { expect } from 'chai'
import { describe, it } from 'mocha'

import { type Deps, run } from './cli'
import { fakeDo, fakeState } from './fakeDo'
import * as scorebook from './scorebook'

const PLAY: scorebook.Play = {
  gameId: 'gam_a',
  atBatIndex: 0,
  eventType: 'single',
  startTime: '2026-05-19T23:50:00.000Z',
  endTime: null,
  timeNudgeSec: 0,
  inning: 1,
  halfInning: 'top',
  awayScore: 0,
  homeScore: 0,
  outs: 0,
  runners: [{ start: null, end: '1B', isOut: false }],
  pitches: [
    { startTime: '2026-05-19T23:49:40.000Z', endTime: null, balls: 1, strikes: 0 },
    { startTime: '', endTime: null, balls: 1, strikes: 1 }
  ]
}

describe('the scorebook query', function () {
  it('reads only the named games, read-only, with the lag setting', function () {
    const command = scorebook.eventsCommand('/srv/teamstation/serverConfig.json', ['gam_a', 'gam_b-1'])
    expect(command).contains('default_transaction_read_only=on')
    expect(command).contains(`'\\''gam_a'\\'', '\\''gam_b-1'\\''`)
    expect(command).contains('highlights.lagSec')
    expect(command).contains('isPitch')
    expect(scorebook.eventsSql(['gam_a'])).not.contains('update ')
  })

  it('refuses a game id or config path that could carry SQL or shell', function () {
    expect(() => scorebook.eventsSql([`gam_a'; drop table events; --`])).throws('refusing game id')
    expect(() => scorebook.eventsSql([])).throws('no games')
    expect(() => scorebook.eventsCommand('/x; rm -rf /', ['gam_a'])).throws('refusing config path')
  })

  it('parses the answer, with or without a lag setting, and refuses anything else', function () {
    const book = scorebook.parseScorebook(`${JSON.stringify({ lagSec: '8', plays: [PLAY] })}\n`)
    expect(book.lagSec).equals(8)
    expect(book.plays).has.length(1)
    expect(scorebook.parseScorebook(JSON.stringify({ lagSec: null, plays: [] })).lagSec).equals(null)
    expect(scorebook.parseScorebook(JSON.stringify({ lagSec: 'x', plays: [] })).lagSec).equals(null)
    expect(() => scorebook.parseScorebook('ERROR: no')).throws('did not answer JSON')
    expect(() => scorebook.parseScorebook('{"plays":1}')).throws('list of plays')
  })

  it('counts plays and timed pitches per game, including games with none', function () {
    const report = scorebook.scorebookReport({ lagSec: 8, plays: [PLAY, { ...PLAY, gameId: 'gam_c' }] }, ['gam_a', 'gam_b'])
    expect(report).deep.equals({
      gam_a: { plays: 1, timedPitches: 1 },
      gam_b: { plays: 0, timedPitches: 0 },
      gam_c: { plays: 1, timedPitches: 1 }
    })
  })
})

describe('corpus events', function () {
  function deps(stdout: string, status = 0) {
    const { api } = fakeDo(fakeState())
    const printed: unknown[] = []
    const written = new Map<string, string>([
      ['/s/m.json', JSON.stringify({ games: [{ gameId: 'gam_a', angles: [] }] })]
    ])
    const commands: string[] = []
    const d: Deps = {
      api,
      print: line => printed.push(line),
      callerIp: async () => '198.51.100.4',
      publicKey: () => 'ssh-ed25519 AAAAmilk',
      ssh: () => 0,
      sshRead: () => ({ status: 0, stdout: '' }),
      copyTo: () => 0,
      remote: (_host, command) => {
        commands.push(command)
        return { status, stdout }
      },
      writeSecret: (path, text) => written.set(path, text),
      readText: path => written.get(path) ?? '',
      review: async () => 'http://127.0.0.1:1/',
      sleep: async () => {},
      now: () => new Date('2026-12-01T00:00:00Z')
    }
    return { d, printed, written, commands }
  }

  it('writes the scorebook as a secret and prints counts only', async function () {
    const t = deps(JSON.stringify({ lagSec: 8, plays: [PLAY] }))
    expect(
      await run(['corpus', 'events', '--host', 'root@prod', '--manifest', '/s/m.json', '--out', '/s/e.json'], t.d)
    ).equals(0)
    expect(t.commands[0]).contains('gam_a')
    expect(JSON.parse(t.written.get('/s/e.json') ?? '{}').plays).has.length(1)
    expect(t.printed[0]).deep.equals({ lagSec: 8, games: { gam_a: { plays: 1, timedPitches: 1 } } })
  })

  it('fails when the query fails', async function () {
    const t = deps('', 2)
    let error: unknown
    try {
      await run(['corpus', 'events', '--host', 'root@prod', '--manifest', '/s/m.json', '--out', '/s/e.json'], t.d)
    } catch (caught) {
      error = caught
    }
    expect(String(error)).contains('exited 2')
  })
})
