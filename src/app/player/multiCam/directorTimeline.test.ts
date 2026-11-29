import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  angleQuadrants,
  autoOrder,
  cutAt,
  parseTimeline,
  PROGRAM_QUADRANT
} from './directorTimeline'

const HEADER =
  '{"type":"timeline","v":1,"gameId":"gam_1","timelineId":"t1","angles":[{"videoId":"vid_home","role":"home"},{"videoId":"vid_first","role":"first"},{"videoId":"vid_third","role":"third"}]}'
const cut = (at: string, videoId: string, rule = 'hold'): string =>
  JSON.stringify({ type: 'cut', at, videoId, rule, confidence: 0.7 })

describe('the auto-director timeline', function () {
  it('reads the header and the cuts, and leaves a half-written last line unread', function () {
    const text = [
      HEADER,
      cut('2026-05-19T23:43:50.000Z', 'vid_first', 'ballZone'),
      cut('2026-05-19T23:43:46.250Z', 'vid_home', 'pitcherCatcher'),
      ''
    ].join('\n')
    const timeline = parseTimeline(`${text}{"type":"cut","at":"2026`)
    expect(timeline?.gameId).equals('gam_1')
    expect(
      timeline?.cuts.map(one => [one.at, one.videoId, one.rule])
    ).deep.equals([
      ['2026-05-19T23:43:46.250Z', 'vid_home', 'pitcherCatcher'],
      ['2026-05-19T23:43:50.000Z', 'vid_first', 'ballZone']
    ])
    expect(timeline?.cuts[0].atMs).equals(
      Date.parse('2026-05-19T23:43:46.250Z')
    )
    expect(timeline?.cuts[0].confidence).equals(0.7)
  })

  it('skips cuts to an angle the header does not name, bad times and other lines', function () {
    const text = [
      HEADER,
      cut('2026-05-19T23:43:46.250Z', 'vid_other'),
      cut('2026-05-19 23:43:46', 'vid_home'),
      '{"type":"note"}',
      'not json',
      '7',
      '{"type":"cut","at":"2026-05-19T23:43:47.000Z","videoId":"vid_home"}',
      ''
    ].join('\n')
    const timeline = parseTimeline(text)
    expect(timeline?.cuts).has.length(1)
    expect(timeline?.cuts[0]).deep.include({ rule: '', confidence: 0 })
  })

  it('needs a header with angles', function () {
    expect(parseTimeline('')).equals(null)
    expect(parseTimeline(`${cut('2026-05-19T23:43:46.250Z', 'x')}\n`)).equals(
      null
    )
    expect(parseTimeline('{"type":"timeline"}\n')).equals(null)
    expect(parseTimeline(HEADER)).equals(null)
    expect(
      parseTimeline(
        '{"type":"timeline","angles":[{"videoId":"a"},{"role":"x"}]}\n'
      )?.angles
    ).deep.equals([{ videoId: 'a', role: '' }])
  })

  it('finds the cut on air at any time, forwards and back', function () {
    const timeline = parseTimeline(
      [
        HEADER,
        cut('2026-05-19T23:43:46.000Z', 'vid_home'),
        cut('2026-05-19T23:43:50.000Z', 'vid_first'),
        cut('2026-05-19T23:43:55.000Z', 'vid_third'),
        ''
      ].join('\n')
    )
    const cuts = timeline?.cuts ?? []
    const at = (iso: string): string | undefined =>
      cutAt(cuts, Date.parse(iso))?.videoId
    expect(at('2026-05-19T23:43:45.999Z')).equals(undefined)
    expect(at('2026-05-19T23:43:46.000Z')).equals('vid_home')
    expect(at('2026-05-19T23:43:54.999Z')).equals('vid_first')
    expect(at('2026-05-19T23:44:30.000Z')).equals('vid_third')
    expect(at('2026-05-19T23:43:47.000Z')).equals('vid_home')
    expect(cutAt([], 0)).equals(null)
  })

  it('orders the angles first, third, home, and leaves the upper right for the program', function () {
    const timeline = parseTimeline(`${HEADER}\n`)
    expect(timeline == null ? [] : autoOrder(timeline)).deep.equals([
      'vid_first',
      'vid_third',
      'vid_home'
    ])
    const odd = parseTimeline(
      '{"type":"timeline","angles":[{"videoId":"b","role":"dugout"},{"videoId":"a","role":"home"}]}\n'
    )
    expect(odd == null ? [] : autoOrder(odd)).deep.equals(['a', 'b'])
    expect(PROGRAM_QUADRANT).equals(1)
    expect(angleQuadrants(['tl', 'tr', 'bl', 'br'], 3)).deep.equals([
      'tl',
      'bl',
      'br'
    ])
    expect(angleQuadrants(['tl', 'tr', 'bl', 'br'], 2)).deep.equals([
      'tl',
      'bl'
    ])
  })
})
