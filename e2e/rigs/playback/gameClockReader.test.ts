import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { RunTool } from '../../core/video'
import type { HierarchyNode } from '../streaming/surfaces/hierarchy'
import { tvDumpText } from '../streaming/surfaces/tv'
import {
  HOLE_NOTICE,
  labelSeconds,
  pngSize,
  readPhone,
  readTv,
  readTvPicture,
  readWeb,
  TV_LABEL_INK,
  tvPictureLabel,
  WEB_READ,
  type WebDump
} from './gameClockReader'

describe('the game clock reader', function () {
  it('reads a label as signed seconds from the game’s start', function () {
    expect(labelSeconds('0:03:00')).equals(180)
    expect(labelSeconds('1:02:03')).equals(3723)
    expect(labelSeconds('0:00:00')).equals(0)
    expect(labelSeconds('-1:00')).equals(-60)
    expect(labelSeconds('-0:05')).equals(-5)
    expect(labelSeconds('-1:00:05')).equals(-3605)
    expect(labelSeconds(' 0:01:00 ')).equals(60)
    expect(labelSeconds('LIVE')).equals(null)
    expect(labelSeconds('')).equals(null)
    expect(labelSeconds(null)).equals(null)
    expect(labelSeconds(undefined)).equals(null)
  })

  it('reads the web player’s label, board and notice from the page’s answer', function () {
    const dump: WebDump = {
      label: '-1:00',
      board: {
        at: '1766426400000',
        count: '2-1',
        speed: '71',
        speedLit: 'true',
        second: 'true'
      },
      notices: [HOLE_NOTICE]
    }
    expect(readWeb(dump)).deep.equals({
      surface: 'web',
      label: '-1:00',
      seconds: -60,
      count: '2-1',
      speed: 71,
      boardAt: 1766426400000,
      second: true,
      notice: HOLE_NOTICE
    })
    // A speed the board keeps but does not light is no speed shown.
    const unlit = readWeb({
      ...dump,
      board: { ...dump.board!, speedLit: 'false', second: 'false', at: '' }
    })
    expect(unlit).includes({ speed: null, second: false, boardAt: null })
    expect(
      readWeb({ label: null, board: null, notices: ['Stopped recording'] })
    ).deep.equals({
      surface: 'web',
      label: null,
      seconds: null,
      count: null,
      speed: null,
      boardAt: null,
      second: null,
      notice: null
    })
    expect(
      readWeb({
        label: '0:03:00',
        board: {
          at: null,
          count: 'x',
          speed: null,
          speedLit: null,
          second: null
        },
        notices: []
      })
    ).includes({ count: null, speed: null, boardAt: null, second: null })
    expect(WEB_READ).includes('gameClockLabel')
    expect(WEB_READ).includes('scoreboard-overlay')
  })

  it('reads a phone’s label, board and notice from its hierarchy, including a negative label', function () {
    const tree: HierarchyNode = {
      children: [
        {
          id: 'gameClockLabel',
          text: '-0:45',
          bounds: { x: 10, y: 800, width: 60, height: 20 }
        },
        {
          id: 'scoreboard-overlay',
          bounds: { x: 0, y: 0, width: 200, height: 60 },
          children: [
            { text: 'Visitors' },
            // The batter's hits and at bats, drawn before the count.
            { id: 'batter-stats', children: [{ text: '0-2' }] },
            { text: '1-2' }
          ]
        },
        // iOS may draw the speed as a sibling over the board's box.
        { text: '77', bounds: { x: 150, y: 10, width: 30, height: 20 } },
        { text: '88', bounds: { x: 150, y: 400, width: 30, height: 20 } },
        {
          id: 'parkedNotice',
          children: [{ text: HOLE_NOTICE }]
        }
      ]
    }
    expect(readPhone(tree)).deep.equals({
      surface: 'phone',
      label: '-0:45',
      seconds: -45,
      count: '1-2',
      speed: 77,
      boardAt: null,
      second: null,
      notice: HOLE_NOTICE
    })
    expect(readPhone({ children: [{ text: 'Home' }] })).deep.equals({
      surface: 'phone',
      label: null,
      seconds: null,
      count: null,
      speed: null,
      boardAt: null,
      second: null,
      notice: null
    })
    // A notice drawn as plain text, and a board with no box.
    expect(
      readPhone({
        children: [
          { id: 'scoreboard-overlay', children: [{ text: '0-0' }] },
          { text: `Home: ${HOLE_NOTICE}` }
        ]
      })
    ).includes({ count: '0-0', speed: null, notice: `Home: ${HOLE_NOTICE}` })
  })

  it('reads the TV’s label, board and notice from its dump', function () {
    const dump = tvDumpText({
      type: 'Application',
      children: [
        {
          type: 'StaticText',
          id: 'tv-current-time',
          text: '0:03:00',
          bounds: { x: 100, y: 1000, width: 120, height: 40 }
        },
        {
          type: 'Other',
          id: 'tv-scoreboard',
          bounds: { x: 40, y: 40, width: 400, height: 120 }
        },
        {
          // The batter's line, before the count: not the count.
          type: 'Other',
          id: 'batter-stats',
          bounds: { x: 330, y: 45, width: 100, height: 20 },
          children: [
            {
              type: 'StaticText',
              text: '1-3',
              bounds: { x: 330, y: 45, width: 100, height: 20 }
            }
          ]
        },
        {
          type: 'StaticText',
          text: '3-2',
          bounds: { x: 200, y: 60, width: 40, height: 30 }
        },
        {
          type: 'StaticText',
          text: '84',
          bounds: { x: 300, y: 60, width: 40, height: 30 }
        },
        {
          type: 'StaticText',
          text: '91',
          bounds: { x: 900, y: 600, width: 40, height: 30 }
        },
        {
          type: 'StaticText',
          text: 'A: video unavailable at this moment',
          bounds: { x: 600, y: 500, width: 400, height: 40 }
        }
      ]
    })
    expect(readTv(dump)).deep.equals({
      surface: 'tv',
      label: '0:03:00',
      seconds: 180,
      count: '3-2',
      speed: 84,
      boardAt: null,
      second: null,
      notice: 'A: video unavailable at this moment'
    })
    const negative = tvDumpText({
      type: 'Application',
      children: [
        {
          type: 'StaticText',
          id: 'tv-current-time',
          text: '-1:00',
          bounds: { x: 100, y: 1000, width: 120, height: 40 }
        }
      ]
    })
    expect(readTv(negative)).includes({
      label: '-1:00',
      seconds: -60,
      count: null,
      speed: null,
      notice: null
    })
  })

  it('reads the TV’s label off a picture by the reads most thresholds agree on', function () {
    expect(tvPictureLabel(['0:04:15', '0:04:16', ' 0:04:15 ', ''])).equals(
      '0:04:15'
    )
    expect(tvPictureLabel(['-1:00', '-1:00', '1:0'])).equals('-1:00')
    // A tie goes to the darker threshold's read.
    expect(tvPictureLabel(['0:03:00', '0:03:06'])).equals('0:03:00')
    expect(tvPictureLabel(['', '04:1', ':::'])).equals(null)
    expect(tvPictureLabel([])).equals(null)
  })

  it('cuts the label’s box out of the picture at each threshold', function () {
    const calls: Array<{ file: string; args: string[] }> = []
    const answers = ['', '0:03:00', '0:03:00', '0:08:00', '']
    let tesseract = 0
    const run: RunTool = (file, args) => {
      calls.push({ file, args })
      const text = file.includes('tesseract') ? answers[tesseract++] : ''
      return { status: 0, stdout: text, stderr: '' }
    }
    const label = readTvPicture(
      'tv.png',
      { width: 1920, height: 1080 },
      'cut.png',
      run
    )
    expect(label).equals('0:03:00')
    const cuts = calls.filter(call => !call.file.includes('tesseract'))
    expect(cuts).has.length(TV_LABEL_INK.length)
    expect(cuts[0].args.join(' ')).contains('crop=132:56:52:978')
    expect(
      cuts.map(call => /gt\(val,(\d+)\)/.exec(call.args.join(' '))?.[1])
    ).deep.equals(TV_LABEL_INK.map(String))
    // A picture twice the size cuts twice the box.
    calls.length = 0
    tesseract = 0
    readTvPicture('tv.png', { width: 3840, height: 2160 }, 'cut.png', run)
    expect(calls[0].args.join(' ')).contains('crop=264:112:104:1956')
  })

  it('reads a PNG’s size from its header, and refuses anything else', function () {
    const header = Buffer.alloc(24)
    header.writeUInt32BE(0x89504e47, 0)
    header.write('IHDR', 12, 'latin1')
    header.writeUInt32BE(1920, 16)
    header.writeUInt32BE(1080, 20)
    expect(pngSize(header)).deep.equals({ width: 1920, height: 1080 })
    expect(() => pngSize(Buffer.alloc(10))).throws('not a PNG')
    expect(() => pngSize(Buffer.alloc(24))).throws('not a PNG')
  })
})
