import { expect } from 'chai'
import { describe, it } from 'mocha'

import { deltaForm, SkippablePlaylist } from './skippablePlaylist'

const BASE = 'https://media.example.test/videos/vid_a'
const T0 = Date.parse('2026-10-19T18:00:00Z')
const OFFER = '#EXT-X-SERVER-CONTROL:CAN-SKIP-UNTIL=120.0\n'
const END = '#EXT-X-ENDLIST\n'

const header = (target = 4): string =>
  [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    `#EXT-X-TARGETDURATION:${String(target)}`,
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:EVENT',
    `#EXT-X-MAP:URI="${BASE}/init.mp4"`,
    ''
  ].join('\n')

/** Segment `n`, dated `holeSec` later than its place when given a hole. */
const segment = (n: number, seconds = 4, holeSec?: number): string =>
  `#EXTINF:${seconds.toFixed(6)},\n` +
  (holeSec == null
    ? ''
    : `#EXT-X-PROGRAM-DATE-TIME:${new Date(
        T0 + (n * seconds + holeSec) * 1000
      ).toISOString()}\n`) +
  `${BASE}/seg${String(n).padStart(6, '0')}.m4s\n`

/** Segments `from` up to `to`. */
const segments = (from: number, to: number, seconds = 4): string =>
  Array.from({ length: to - from }, (_, i) => segment(from + i, seconds)).join(
    ''
  )

const open = (text: string): { text: string; presigned: boolean } => ({
  text,
  presigned: false
})

/** A playlist first read as `first`, then grown by `more`. */
function grown(first: string, ...more: string[]): SkippablePlaylist {
  const playlist = new SkippablePlaylist()
  playlist.replace(open(first))
  for (const text of more) playlist.append(open(text))
  return playlist
}

const uris = (text: string): string[] =>
  text.split('\n').filter(line => line !== '' && !line.startsWith('#'))
const dates = (text: string): string[] =>
  text.split('\n').filter(line => line.startsWith('#EXT-X-PROGRAM-DATE-TIME:'))
const skippedOf = (text: string): number =>
  Number(/^#EXT-X-SKIP:SKIPPED-SEGMENTS=(\d+)$/m.exec(text)?.[1])
const headerOf = (text: string): string =>
  text.slice(0, text.indexOf('#EXT-X-SKIP:'))

describe('an open playlist served whole or as a delta', function () {
  it('offers deltas in one line after the target duration, until the playlist closes, and again once it reopens (U1)', function () {
    const first = header() + segments(0, 2)
    const playlist = grown(first)
    const offered = (text: string): string =>
      text.replace(
        '#EXT-X-TARGETDURATION:4\n',
        `#EXT-X-TARGETDURATION:4\n${OFFER}`
      )
    expect(playlist.full).equals(offered(first))
    playlist.append(open(segments(2, 4)))
    expect(playlist.full).equals(offered(first + segments(2, 4)))
    expect(playlist.closed).equals(false)

    playlist.append(open(END))
    expect(playlist.closed).equals(true)
    expect(playlist.full).equals(first + segments(2, 4) + END)

    playlist.replace(open(first + segments(2, 5)))
    expect(playlist.closed).equals(false)
    expect(playlist.full).equals(offered(first + segments(2, 5)))
    // One that is closed when it is first read offers nothing.
    expect(grown(first + END).full).equals(first + END)
  })

  it('offers and answers nothing with no target duration (U1)', function () {
    const first =
      header().replace('#EXT-X-TARGETDURATION:4\n', '') + segments(0, 1)
    const playlist = grown(first, segments(1, 100))
    expect(playlist.full).equals(first + segments(1, 100))
    expect(playlist.delta('dated')).equals(undefined)
  })

  it('lists the newest two minutes, and with what it skips makes the whole list (U2)', function () {
    const playlist = grown(header() + segments(0, 10), segments(10, 60))
    const delta = playlist.delta('plain')!
    const skipped = skippedOf(delta)
    expect(skipped).equals(30)
    expect(headerOf(delta)).equals(
      '#EXTM3U\n#EXT-X-VERSION:9\n#EXT-X-TARGETDURATION:4\n' +
        OFFER +
        '#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-PLAYLIST-TYPE:EVENT\n'
    )
    expect(uris(delta).length * 4).at.least(120)
    expect([
      ...uris(playlist.full).slice(0, skipped),
      ...uris(delta)
    ]).deep.equals(uris(playlist.full))
    expect(playlist.delta('none')).equals(undefined)
  })

  it('names version 9 in a delta of a playlist that names none (U2)', function () {
    const first = header().replace('#EXT-X-VERSION:7\n', '') + segments(0, 1)
    expect(grown(first, segments(1, 60)).delta('plain')).matches(
      /^#EXTM3U\n#EXT-X-VERSION:9\n#EXT-X-TARGETDURATION:4\n/
    )
  })

  it('dates the playlist’s start above the skip only in the dated form, past a hole in the dates (U2)', function () {
    // The camera was away for 45 s before segment 12.
    const dated = (from: number, to: number): string =>
      Array.from({ length: to - from }, (_, i) =>
        segment(from + i, 4, from + i < 12 ? 0 : 45)
      ).join('')
    const playlist = grown(header() + dated(0, 5), dated(5, 60))
    const full = dates(playlist.full)
    const first = `#EXT-X-PROGRAM-DATE-TIME:${new Date(T0).toISOString()}`
    expect(full[0]).equals(first)

    const plain = playlist.delta('plain')!
    const withStart = playlist.delta('dated')!
    expect(skippedOf(plain)).equals(30)
    expect(dates(plain)).deep.equals(full.slice(30))
    expect(withStart).equals(
      plain.replace('#EXT-X-SKIP:', `${first}\n#EXT-X-SKIP:`)
    )
  })

  it('keeps two minutes at a 6 s target, and six target durations at a longer one (U3)', function () {
    const six = grown(header(6) + segments(0, 2, 6), segments(2, 60, 6))
    expect(six.full).contains(OFFER)
    expect(uris(six.delta('plain')!)).length(20)
    const thirty = grown(header(30) + segments(0, 2, 30), segments(2, 20, 30))
    expect(thirty.full).contains('CAN-SKIP-UNTIL=180.0\n')
    expect(uris(thirty.delta('plain')!)).length(6)
  })

  it('answers in full while nothing lies past the boundary, and once the playlist has closed (U4)', function () {
    const playlist = grown(header(), segments(0, 30))
    expect(playlist.delta('plain')).equals(undefined)
    playlist.append(open(segments(30, 31)))
    expect(skippedOf(playlist.delta('plain')!)).equals(1)
    playlist.append(open(END))
    expect(playlist.delta('plain')).equals(undefined)
  })

  it('answers in full when a dated playlist lacks the date either end of the skip needs (U4)', function () {
    const all = (missing: number): string[] =>
      Array.from({ length: 60 }, (_, n) =>
        segment(n, 4, n === missing ? undefined : 0)
      )
    const asked = (missing: number): string | undefined =>
      grown(header(), all(missing).join('')).delta('dated')
    expect(asked(0)).equals(undefined)
    // Segment 30 is the first of the 30 a delta lists.
    expect(asked(30)).equals(undefined)
    expect(asked(29)).contains('#EXT-X-SKIP:SKIPPED-SEGMENTS=30\n')
    // With no dates at all there is nothing to place, and no date line.
    const undated = grown(header(), segments(0, 60)).delta('dated')!
    expect(skippedOf(undated)).equals(30)
    expect(dates(undated)).deep.equals([])
  })

  it('puts the map in force after the skip, unless the first listed segment has its own (U5)', function () {
    const later = `#EXT-X-MAP:URI="${BASE}/init000040.mp4"\n`
    const first = `#EXT-X-MAP:URI="${BASE}/init.mp4"\n`
    // The camera reconnects at segment 40 with an init segment of its own.
    const playlist = grown(
      header(),
      segments(0, 40),
      `#EXT-X-DISCONTINUITY\n${later}${segments(40, 41)}`,
      segments(41, 60)
    )
    const maps = (text: string): string[] =>
      text.match(/#EXT-X-MAP:.*\n/g) ?? []
    const before = playlist.delta('plain')!
    expect(before).contains(`SKIPPED-SEGMENTS=30\n${first}${segments(30, 31)}`)
    expect(maps(before)).deep.equals([first, later])
    playlist.append(open(segments(60, 70)))
    const at = playlist.delta('plain')!
    expect(at).contains(
      `SKIPPED-SEGMENTS=40\n#EXT-X-DISCONTINUITY\n${later}${segments(40, 41)}`
    )
    expect(maps(at)).deep.equals([later])
    playlist.append(open(segments(70, 71)))
    const after = playlist.delta('plain')!
    expect(after).contains(`SKIPPED-SEGMENTS=41\n${later}${segments(41, 42)}`)
    expect(maps(after)).deep.equals([later])
  })

  it('answers in full after a replacement until it skips more than any copy before it held (U6)', function () {
    const playlist = grown(header(), segments(0, 60))
    expect(playlist.delta('plain')).a('string')
    // Shorter than what it replaces: 60 is the count to pass.
    playlist.replace(open(header() + segments(0, 50)))
    expect(playlist.delta('plain')).equals(undefined)
    playlist.append(open(segments(50, 90)))
    expect(playlist.delta('plain')).equals(undefined)
    playlist.append(open(segments(90, 91)))
    expect(skippedOf(playlist.delta('plain')!)).equals(61)
    // Longer than what it replaces: its own count is.
    playlist.replace(open(header() + segments(0, 100)))
    playlist.append(open(segments(100, 130)))
    expect(playlist.delta('plain')).equals(undefined)
    playlist.append(open(segments(130, 131)))
    expect(skippedOf(playlist.delta('plain')!)).equals(101)
  })

  it('answers in full from a copy begun mid-game until it has grown past the boundary (U6)', function () {
    const playlist = grown(header() + segments(0, 500))
    expect(playlist.delta('plain')).equals(undefined)
    playlist.append(open(segments(500, 530)))
    expect(playlist.delta('plain')).equals(undefined)
    playlist.append(open(segments(530, 531)))
    expect(skippedOf(playlist.delta('plain')!)).equals(501)
  })

  it('keeps tags with the segment they came before, across two appends (U7)', function () {
    const [tags, uri] = segment(40)
      .split(/(?=https)/)
      .map(open)
    const playlist = grown(
      header(),
      segments(0, 40),
      `#EXT-X-DISCONTINUITY\n${tags.text}`
    )
    expect(playlist.full.endsWith(tags.text)).equals(true)
    expect(playlist.delta('plain')).not.contains('#EXT-X-DISCONTINUITY')
    playlist.append(uri)
    expect(
      playlist.delta('plain')!.endsWith(`#EXT-X-DISCONTINUITY\n${segment(40)}`)
    ).equals(true)
  })

  it('makes each form once until the playlist grows (U7)', function () {
    const playlist = grown(header(), segments(0, 60))
    const held = (playlist as unknown as { deltas: Map<string, string> }).deltas
    expect(held.size).equals(0)
    const first = playlist.delta('plain')
    expect(playlist.delta('plain')).equals(first)
    expect(held.size).equals(1)
    playlist.delta('dated')
    expect(held.size).equals(2)
    playlist.append(open(segments(60, 61)))
    expect(held.size).equals(0)
    expect(playlist.delta('plain')).not.equals(first)
  })

  it('answers with as much six hours in as at seven minutes (U7)', function () {
    const short = grown(header(), segments(0, 100)).delta('dated')!
    const long = grown(header(), segments(0, 5400)).delta('dated')!
    expect(uris(long)).length(uris(short).length)
    expect(Math.abs(long.length - short.length)).at.most(4)
  })

  it('neither offers nor answers deltas while any URL in it is presigned', function () {
    const first = header() + segments(0, 1)
    const playlist = grown(first, segments(1, 60))
    expect(playlist.delta('plain')).a('string')
    playlist.append({ text: segments(60, 61), presigned: true })
    expect(playlist.presigned).equals(true)
    expect(playlist.full).equals(first + segments(1, 61))
    expect(playlist.delta('plain')).equals(undefined)
    playlist.append(open(segments(61, 62)))
    expect(playlist.presigned).equals(true)
    expect(playlist.full).not.contains('SERVER-CONTROL')
    playlist.replace(open(first))
    expect(playlist.presigned).equals(false)
    expect(playlist.full).contains(OFFER)
  })
})

describe('which delta a request gets', function () {
  const WEBKIT = 'AppleWebKit/605.1.15 (KHTML, like Gecko)'
  const BLINK = 'AppleWebKit/537.36 (KHTML, like Gecko)'
  const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X)'
  const media3 = 'app/1.0 (Linux;Android 16) AndroidXMedia3/1.9.0'

  it('is none unless it asks with YES or v2 (U8)', function () {
    for (const skip of [
      undefined,
      '',
      'NO',
      'yes',
      'v3',
      ['YES', 'YES'],
      { a: 'YES' }
    ])
      expect(deltaForm(skip, media3), JSON.stringify(skip)).equals('none')
    expect(deltaForm('YES', media3)).equals('dated')
    expect(deltaForm('v2', media3)).equals('dated')
  })

  it('is plain for Apple’s players and dated for every other (U8)', function () {
    const plain = {
      'an iPhone app': 'AppleCoreMedia/1.0.0.24A5 (iPhone; U; CPU OS 27_0)',
      'an Apple TV': 'AppleCoreMedia/1.0.0.24J5 (Apple TV; U; CPU OS 27_0)',
      'Safari on a Mac': `${MAC} ${WEBKIT} Version/27.0 Safari/605.1.15`,
      'Safari on an iPhone': `${IPHONE} ${WEBKIT} Version/27.0 Mobile/15E148 Safari/604.1`,
      'Chrome on an iPhone': `${IPHONE} ${WEBKIT} CriOS/143.0.0.0 Mobile/15E148 Safari/604.1`
    }
    const dated = {
      Media3: media3,
      'Chrome on a Mac': `${MAC} ${BLINK} Chrome/143.0.0.0 Safari/537.36`,
      'Chrome on Android': `Mozilla/5.0 (Linux; Android 16) ${BLINK} Chrome/143.0.0.0 Mobile Safari/537.36`,
      Chromium: `Mozilla/5.0 (X11; Linux x86_64) ${BLINK} Chromium/143.0.0.0 Safari/537.36`,
      Edge: `${MAC} ${BLINK} Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0`,
      'Firefox on a Mac':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:145.0) Gecko/20100101 Firefox/145.0',
      'an unknown player': 'SomePlayer/1.0',
      'no user agent': undefined
    }
    for (const [name, agent] of Object.entries(plain))
      expect(deltaForm('YES', agent), name).equals('plain')
    for (const [name, agent] of Object.entries(dated))
      expect(deltaForm('YES', agent), name).equals('dated')
  })
})
