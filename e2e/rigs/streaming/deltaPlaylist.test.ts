import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { PlaylistRow } from '../../faults/playlistRecord'
import {
  answerLine,
  describeVerdict,
  FULL_GRACE_MS,
  joinProblem,
  judgeDeltas,
  newestFootageMs,
  playlistRows,
  readSegments,
  recordLog,
  type Reload
} from './deltaPlaylist'

const T0 = Date.UTC(2026, 10, 14, 12, 0, 0)

/** A reload every 4 s for `minutes`, whole for the first `wholeMs`, then deltas. */
function reloads(
  minutes: number,
  wholeMs: number,
  bytes: (atMs: number) => number = () => 9000
): Reload[] {
  return Array.from({ length: minutes * 15 }, (_, n) => {
    const ms = n * 4000
    return {
      at: T0 + ms,
      asked: n > 0,
      form: ms < wholeMs ? 'full' : 'dated',
      bytes: ms < wholeMs ? 300 * n : bytes(ms)
    }
  })
}

function playlist(options: {
  from: number
  to: number
  skipped?: number
  map?: string
  ended?: boolean
}): string {
  const lines = ['#EXTM3U', '#EXT-X-TARGETDURATION:4']
  if (options.skipped != null) {
    lines.push(`#EXT-X-PROGRAM-DATE-TIME:${new Date(T0).toISOString()}`)
    lines.push(`#EXT-X-SKIP:SKIPPED-SEGMENTS=${options.skipped}`)
  }
  lines.push(`#EXT-X-MAP:URI="${options.map ?? 'init.mp4'}"`)
  for (let n = options.from; n < options.to; n++) {
    if (n === 5) lines.push('#EXT-X-DISCONTINUITY')
    lines.push(
      `#EXT-X-PROGRAM-DATE-TIME:${new Date(T0 + n * 4000).toISOString()}`,
      '#EXTINF:4.000,',
      `seg${n}.m4s`
    )
  }
  if (options.ended === true) lines.push('#EXT-X-ENDLIST')
  return [...lines, ''].join('\n')
}

describe('the delta rule', function () {
  it('passes a player whose reloads are deltas of one size once the grace is over', function () {
    const verdict = judgeDeltas(
      reloads(6, 130_000, ms => (ms > 300_000 ? 9800 : 9000))
    )
    expect(verdict.problem).equals(null)
    expect(verdict).deep.include({
      requests: 90,
      asked: 89,
      judged: 52,
      forms: { full: 33, plain: 0, dated: 57 },
      bytes: { least: 9000, most: 9800 }
    })
    expect(describeVerdict(verdict)).equals(
      '90 reloads, 89 asked for a delta; 33 full, 0 plain, 57 dated; 52 judged, 9000 to 9800 bytes'
    )
  })

  it('fails a whole answer past the grace, and deltas that grow', function () {
    const late = judgeDeltas(reloads(6, FULL_GRACE_MS + 6000))
    expect(late.problem).equals(
      `1 of 52 answers were whole, the first at ${new Date(T0 + 152_000).toISOString()}`
    )
    expect(describeVerdict(late)).contains('answers were whole')
    expect(
      judgeDeltas(reloads(6, 0, ms => (ms > 340_000 ? 9901 : 9000))).problem
    ).equals(
      "4 of 52 deltas were more than 10 % from the first's 9000 bytes, one of 9901"
    )
  })

  it('fails a player that never asks, or is not watched long enough to tell', function () {
    const never = reloads(6, 0).map(one => ({ ...one, asked: false }))
    expect(judgeDeltas(never).problem).equals('no delta was asked for')
    expect(judgeDeltas([]).problem).equals('no delta was asked for')
    const short = judgeDeltas(reloads(2, 0))
    expect(short.problem).equals('no answer came more than 150 s in')
    expect(short.bytes).equals(null)
    expect(describeVerdict(short)).contains('0 judged; no answer')
  })

  it('lets a cut camera’s answers be whole until the grace after its return', function () {
    const cut = { fromMs: T0 + 200_000, backMs: T0 + 245_000 }
    const seen = (wholeToMs: number): Reload[] =>
      reloads(10, 0).map(one =>
        one.at >= cut.fromMs && one.at < wholeToMs
          ? { ...one, form: 'full', bytes: 20_000 }
          : { ...one, bytes: one.at < cut.fromMs ? 9000 : 12_000 }
      )
    expect(judgeDeltas(seen(cut.backMs + FULL_GRACE_MS), cut).problem).equals(
      null
    )
    expect(
      judgeDeltas(seen(cut.backMs + FULL_GRACE_MS + 10_000), cut).problem
    ).contains('answers were whole')
    expect(judgeDeltas(reloads(5, 0), cut).problem).equals(
      'no answer came once the cut was past the boundary'
    )
  })
})

describe('the playlist record’s readers', function () {
  const row: PlaylistRow = {
    at: T0,
    video: 'v-a',
    player: 'chrome',
    asked: true,
    form: 'dated',
    skipped: 40,
    listed: 31,
    bytes: 9000
  }

  it('asks the fault server for the rows since a moment', async function () {
    const calls: string[] = []
    const rows = await playlistRows(
      {
        call: async (method, route) => {
          calls.push(`${method} ${route}`)
          return { playlists: [row] }
        }
      },
      T0
    )
    expect(rows).deep.equals([row])
    expect(calls).deep.equals([`GET playlists?since=${T0}`])
  })

  it('writes them as a log that names cameras by label', function () {
    expect(answerLine(row)).equals('dated skipped=40 listed=31 bytes=9000')
    const log = recordLog({
      sinceMs: T0,
      rows: [row, { ...row, asked: false }, { ...row, video: 'another-game' }],
      cameras: [{ label: 'SynthA', videoId: 'v-a' }],
      verdicts: new Map([['SynthA', 'fine']])
    })
    const at = new Date(T0).toISOString()
    expect(log.split('\n')).deep.equals([
      `$ curl -H 'authorization: Bearer <token>' "$STACK/__e2e/playlists?since=${T0}"`,
      'SynthA: fine',
      '',
      `${at} SynthA chrome asked dated skipped=40 listed=31 bytes=9000`,
      `${at} SynthA chrome plain-request dated skipped=40 listed=31 bytes=9000`,
      ''
    ])
  })
})

describe('a delta laid over the whole playlist', function () {
  const whole = playlist({ from: 0, to: 10 })

  it('reads the listed segments, each under its map, and the skip', function () {
    const read = readSegments(
      playlist({ from: 4, to: 6, skipped: 4, map: 'init2.mp4', ended: true })
    )
    expect(read.skipped).equals(4)
    expect(read.ended).equals(true)
    expect(read.segments).deep.equals([
      {
        uri: 'seg4.m4s',
        duration: '4.000,',
        date: new Date(T0 + 16_000).toISOString(),
        discontinuity: false,
        map: '#EXT-X-MAP:URI="init2.mp4"'
      },
      {
        uri: 'seg5.m4s',
        duration: '4.000,',
        date: new Date(T0 + 20_000).toISOString(),
        discontinuity: true,
        map: '#EXT-X-MAP:URI="init2.mp4"'
      }
    ])
  })

  it('gives the whole playlist back, whichever worker is ahead', function () {
    for (const to of [9, 10, 12])
      expect(
        joinProblem(whole, playlist({ from: 4, to, skipped: 4 })),
        `to ${to}`
      ).equals(null)
    expect(joinProblem(whole, whole)).equals(null)
  })

  it('says what is wrong, never a segment’s URL', function () {
    expect(
      joinProblem(whole, playlist({ from: 5, to: 10, skipped: 4 }))
    ).equals('segment 4 has another uri, date, discontinuity')
    expect(
      joinProblem(
        whole,
        playlist({ from: 4, to: 10, skipped: 4, map: 'other.mp4' })
      )
    ).equals('segment 4 has another map')
    expect(
      joinProblem(whole, playlist({ from: 11, to: 12, skipped: 11 }))
    ).equals('it skips 11 segments of a playlist of 10')
    expect(
      joinProblem(whole, playlist({ from: 10, to: 12, skipped: 10 }))
    ).equals('it lists nothing the whole playlist holds')
  })

  it('finds where the newest footage ends, from the last date', function () {
    expect(newestFootageMs(whole)).equals(T0 + 40_000)
    expect(newestFootageMs(`${whole}#EXTINF:2.5,\nlast.m4s\n`)).equals(
      T0 + 42_500
    )
    expect(newestFootageMs('#EXTM3U\n#EXTINF:4,\na.m4s\n')).equals(null)
    expect(newestFootageMs('#EXTM3U\n')).equals(null)
  })
})
