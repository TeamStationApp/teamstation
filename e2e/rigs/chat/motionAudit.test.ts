import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  analyzeMotion,
  appEase,
  type Box,
  type MotionSamples
} from '../../core/motion'
import {
  atOneSize,
  type ChangeOptions,
  clearOfTheBand,
  comesBack,
  type EasedBy,
  historyFlags,
  isOfflineBar,
  judgeChange,
  ownFlags,
  type Profile,
  type Recording,
  rowJumps,
  rowsThatTurn,
  shiftOf,
  verdictOf
} from './motionAudit'

/**
 * What the audit's rules let through and what they must not, as made-up
 * traces: each defect here once passed. A trace is a view's box in each frame,
 * 16.7 ms apart, or none where it is not on the page.
 */
type Tracks = Record<string, (frame: number) => Box | undefined>

const FRAME = 1000 / 60
/** How much of a 220 ms move is made `frames` after it began. */
const eased = (frames: number): number => appEase(Math.max(0, frames) * FRAME)

function trace(
  tracks: Tracks,
  names: Record<string, { label?: string; content?: string }> = {},
  n = 30,
  size = { width: 390, height: 844 }
): MotionSamples {
  return {
    viewport: size,
    delta: true,
    tracks: Object.fromEntries(
      Object.keys(tracks).map(id => [
        id,
        {
          label: names[id]?.label ?? id,
          text: false,
          ...(names[id]?.content == null ? {} : { content: names[id].content })
        }
      ])
    ),
    frames: Array.from({ length: n }, (_, i) => ({
      t: i * FRAME,
      boxes: Object.fromEntries(
        Object.entries(tracks).flatMap(([id, at]) => {
          const box = at(i)
          return box == null ? [] : [[id, box]]
        })
      ),
      gone: Object.keys(tracks).filter(
        id => i > 0 && tracks[id](i) == null && tracks[id](i - 1) != null
      )
    }))
  }
}

function judge(
  samples: MotionSamples,
  easedBy: EasedBy = 2,
  options: ChangeOptions = {}
): string[] {
  const flags = analyzeMotion(samples, {
    easing: appEase
  })
  return ownFlags(flags, easedBy, options, samples).map(
    flag => `${flag.kind} ${flag.elements.join()}`
  )
}

const history = (): Box => [0, 0, 390, 844, 1, 1]
const band = (): Box => [0, 700, 390, 100, 1, 1]
/** The history's own view, and the composer band over its foot. */
const page: Tracks = {
  'chat-message-history': history,
  'chat-composer-band': band
}
/** Rows a step apart, `by` lower in each frame. */
const rows = (by: (frame: number) => number, count = 7): Tracks =>
  Object.fromEntries(
    Array.from({ length: count }, (_, row) => [
      `chat-message-row-${row}`,
      (i: number): Box => [0, 100 + 70 * row + by(i), 390, 60, 1, 1]
    ])
  )

describe('the motion audit of a web page', () => {
  it('leaves out the frames in which the page has another size, and nothing else', () => {
    /** The page in two frames of another size, a band that moves through them. */
    const resized = (size: [number, number], more: Tracks = {}): Tracks => {
      const at =
        (box: Box, other: Box) =>
        (i: number): Box =>
          i === 5 || i === 6 ? other : box
      return {
        'navigation-scenes': at([0, 0, 390, 844, 1, 1], [0, 0, ...size, 1, 1]),
        'chat-composer-band': at(band(), [300, 320, 456, 100, 1, 1]),
        ...more
      }
    }
    const kept = (tracks: Tracks): MotionSamples => atOneSize(trace(tracks))
    const jumps = trace(resized([756, 469]))
    expect(judge(jumps, 1)).not.to.deep.equal([])
    expect(judge(atOneSize(jumps), 1)).to.deep.equal([])
    expect(atOneSize(jumps).frames).to.have.length(28)
    // What jumped meanwhile, and stays there, still jumps.
    const words: Tracks = {
      'chat-composer-field': i => [20, i < 5 ? 700 : 740, 300, 40, 1, 1]
    }
    const told = atOneSize({
      ...jumps,
      tracks: {
        ...jumps.tracks,
        'chat-composer-field': { label: 'chat-composer-field', text: false }
      },
      // Only what changed, as the sampler writes it.
      frames: jumps.frames.map((frame, i) => ({
        ...frame,
        boxes: {
          ...frame.boxes,
          ...(i === 0 || i === 5
            ? { 'chat-composer-field': words['chat-composer-field'](i)! }
            : {})
        }
      }))
    })
    expect(judge(told, 1)).to.include('snap chat-composer-field')
    // One that went in such a frame is gone, and one that came and went in it
    // was never there.
    const gone = kept(
      resized([756, 469], {
        old: i => (i < 5 ? [0, 0, 10, 10, 1, 1] : undefined),
        flash: i => (i === 5 ? [0, 0, 10, 10, 1, 1] : undefined)
      })
    )
    expect(gone.frames[5].gone).to.have.members(['old', 'flash'])
    expect(gone.frames.some(frame => frame.boxes?.flash != null)).to.equal(
      false
    )
    // What was taken down for it and put up again in its place never went;
    // elsewhere, it came anew.
    const bar = (y: number): Tracks => ({
      bar: i => (i < 5 ? [0, 760, 390, 60, 1, 1] : undefined),
      again: i => (i < 7 ? undefined : [0, y, 390, 60, 1, 1])
    })
    const names = { bar: { label: 'bar' }, again: { label: 'bar' } }
    const back = (y: number): string[] =>
      judge(atOneSize(trace(resized([756, 469], bar(y)), names)))
    expect(back(760)).to.deep.equal([])
    expect(back(500).join()).to.include('bar')
    // The app's own view that gives way in one way alone is the app's doing.
    for (const size of [
      [390, 469],
      [300, 844]
    ] as Array<[number, number]>) {
      const own = trace(resized(size))
      expect(atOneSize(own)).to.equal(own)
    }
    const other = trace(page)
    expect(atOneSize(other)).to.equal(other)
  })

  it('finds a row that is whole in the frame after it mounts at no height', () => {
    const row = (i: number): Box | undefined =>
      i < 3 ? undefined : [0, 300, 390, 60, 1, i === 3 ? 0 : 1]
    expect(
      judge(
        trace({
          ...page,
          'chat-arriving-row': i =>
            i < 3
              ? undefined
              : [0, 300, 390, i === 3 ? 0 : 60, 1, i === 3 ? 0 : 1],
          'chat-message-row-1': row
        })
      )
    ).to.include('pop-in chat-message-row-1')
    // One that grows there passes.
    expect(
      judge(
        trace({
          ...page,
          'chat-arriving-row': i =>
            i < 3 ? undefined : [0, 300, 390, 60 * eased(i - 3), 1, 1],
          'chat-message-row-1': i =>
            i < 3 ? undefined : [0, 300, 390, 60, 1, eased(i - 3)]
        })
      )
    ).to.deep.equal([])
  })

  it('finds a card clipped away in one frame, and lets go what is out of the history’s sight', () => {
    const cut = (y: number): Tracks => ({
      ...page,
      'chat-link-preview': i =>
        i < 12 ? [20, y, 200, 70, 1, i < 5 ? 1 : 0] : undefined
    })
    expect(judge(trace(cut(400)))).to.deep.equal(['pop-out chat-link-preview'])
    // Behind the composer band.
    expect(judge(trace(cut(705)))).to.deep.equal([])
    // What stands in the band is over the rows, not behind it.
    expect(
      judge(
        trace({
          ...page,
          'chat-attachment-chip': i =>
            i < 5 ? [20, 705, 60, 60, 1, 1] : undefined
        })
      )
    ).to.deep.equal(['pop-out chat-attachment-chip'])
  })

  it('lets a history frame take up what moves its rows together, never apart', () => {
    const frame = (apart: number): string[] =>
      judge(
        trace({
          'chat-composer-band': band,
          'chat-message-history': i => [0, i < 5 ? 0 : -34, 390, 844, 1, 1],
          'chat-message-row-1': i => [0, i < 5 ? 100 : 96, 390, 60, 1, 1],
          'chat-message-row-2': i => [
            0,
            i < 5 ? 170 : 166 + apart,
            390,
            60,
            1,
            1
          ]
        })
      )
    expect(frame(0)).to.deep.equal([])
    expect(frame(7)).to.include('snap chat-message-history')
  })

  it('finds a photo laid out again as it shows, not in the first of its fade', () => {
    const photo = (opacity: number): string[] =>
      judge(
        trace({
          ...page,
          'field.jpg': i =>
            i < 5
              ? [120, 300, 250, 166, 0, 1]
              : [120, 300, 224, 149, Math.min(1, opacity + 0.1 * (i - 5)), 1]
        })
      )
    expect(photo(0.05)).to.deep.equal([])
    expect(photo(0.5)).to.not.deep.equal([])
  })

  it('finds a tile that jumps as it shows, not one replaced in the first of its fade', () => {
    const tile = (opacity: number): string[] =>
      judge(
        trace({
          ...page,
          'chat-preparing-tile': i =>
            i < 5 || i > 6
              ? undefined
              : i === 5
                ? [16, 697, 130, 148, 0, 0]
                : [16, 688, 130, 148, opacity, opacity]
        }),
        1
      ).filter(one => one.startsWith('snap'))
    expect(tile(0.1)).to.deep.equal([])
    expect(tile(0.5)).to.deep.equal(['snap chat-preparing-tile'])
  })

  it('finds a jump whose last part eases, and passes the app’s own curve at any frame rate', () => {
    const moves = (to: (frame: number) => number): string[] =>
      judge(
        trace({
          ...page,
          'chat-message-row-1': i => [0, to(i), 390, 60, 1, 1]
        })
      )
    expect(moves(i => (i < 5 ? 600 : 450 - 50 * eased(i - 5)))).to.deep.equal([
      'snap chat-message-row-1'
    ])
    for (const every of [1, 2, 3])
      expect(
        moves(i => 600 - 200 * eased(Math.floor(i / every) * every - 5)),
        `drawn every ${every}`
      ).to.deep.equal([])
  })

  it('finds a footer’s time that jumps sideways as the words’ box widens', () => {
    const footer = (x: (i: number) => number): string[] =>
      judge(
        trace(
          {
            ...page,
            'chat-message-body-1': i => [20, 400, i < 5 ? 80 : 180, 20, 1, 1],
            time: i => [x(i), 424, 40, 12, 1, 1]
          },
          { time: { label: '10:34 PM' } }
        )
      )
    expect(footer(i => (i < 5 ? 60 : 160))).to.deep.equal([
      'snap chat-message-body-1,10:34 PM'
    ])
    expect(footer(() => 60)).to.deep.equal([])
  })

  it('takes only the rig’s own scroll for one: its frame, its way and its distance', () => {
    const yanked = trace({ ...page, ...rows(i => (i < 10 ? 0 : 240)) })
    const all = [
      `snap ${Array.from({ length: 7 }, (_, row) => `chat-message-row-${row}`).join()}`
    ]
    const at = 9.5 * FRAME
    expect(judge(yanked)).to.deep.equal(all)
    expect(judge(yanked, 2, { scrolls: () => [] })).to.deep.equal(all)
    for (const scroll of [
      { at, by: -240 },
      { at, by: 200 },
      { at: at + 5 * FRAME, by: 240 }
    ])
      expect(judge(yanked, 2, { scrolls: () => [scroll] })).to.deep.equal(all)
    expect(
      judge(yanked, 2, { scrolls: () => [{ at, by: 240 }] })
    ).to.deep.equal([])
  })

  it('lets a scroll bring rows into view, and pass a name from one row’s to another’s', () => {
    const samples = trace(
      {
        ...page,
        ...rows(i => (i < 10 ? 0 : 240)),
        'chat-message-row-new': i =>
          i < 10 ? undefined : [0, 170, 390, 60, 1, 1],
        time: i => [i < 10 ? 60 : 90, i < 10 ? 540 : 200, 40, 12, 1, 1]
      },
      { time: { label: '10:34 PM' } }
    )
    const options = (by: number): ChangeOptions => ({
      scrolls: () => [{ at: 9.5 * FRAME, by }]
    })
    expect(judge(samples, 2, options(240))).to.deep.equal([])
    expect(judge(samples, 2, options(100))).to.include(
      'pop-in chat-message-row-new'
    )
  })

  it('excuses a jump to a message only until that lights up, and one step to the latest', () => {
    const jumps = (lights: number): string[] =>
      judge(
        trace({
          ...page,
          ...rows(i => (i < 10 ? 0 : 400), 3),
          'chat-highlight-1': i =>
            i < lights
              ? undefined
              : [0, 500, 390, 60, Math.min(1, 0.1 * (i - lights + 1)), 1]
        }),
        2,
        { scrolls: 'jump' }
      )
    expect(jumps(12)).to.deep.equal([])
    expect(jumps(5)).to.have.length(1)
    const latest = (twice: boolean): string[] =>
      judge(
        trace({
          ...page,
          ...rows(i => (i < 10 ? 0 : i < 20 || !twice ? -300 : 0), 3)
        }),
        2,
        { scrolls: 'latest' }
      )
    expect(latest(false)).to.deep.equal([])
    expect(latest(true)).to.have.length(1)
  })

  it('finds a pinned mark that pops into a bubble in a change of the composer’s', () => {
    const samples = (fades: boolean): MotionSamples =>
      trace(
        {
          ...page,
          ...rows(() => 0),
          mark: i =>
            i < 5
              ? undefined
              : [20, 424, 60, 12, fades ? Math.min(1, 0.1 * (i - 4)) : 1, 1]
        },
        { mark: { label: 'Pinned message' } }
      )
    const found = (fades: boolean): string[] => {
      const all = samples(fades)
      return historyFlags(
        analyzeMotion(all, { easing: appEase }),
        { menu: true },
        all
      ).map(flag => flag.elements.join())
    }
    expect(found(false)).to.deep.equal(['Pinned message'])
    expect(found(true)).to.deep.equal([])
  })

  it('lets a picture come under its tile’s whole grey, which must then fade', () => {
    const tile = (grey: (frame: number) => number | undefined): string[] =>
      judge(
        trace(
          {
            ...page,
            ...rows(() => 0),
            grey: i => {
              const opacity = grey(i)
              return opacity == null
                ? undefined
                : [20, 310, 130, 130, opacity, 1]
            },
            poster: i => (i < 5 ? undefined : [20, 310, 130, 130, 1, 1])
          },
          {
            grey: { label: 'chat-tile-backdrop' },
            poster: { label: 'chat-video-poster' }
          }
        )
      )
    const fades = (from: number) => (i: number) =>
      i < from ? 1 : i < from + 10 ? 1 - (i - from) / 10 : undefined
    expect(tile(fades(8))).to.deep.equal([])
    expect(tile(fades(2)), 'part way gone already').to.include(
      'pop-in chat-video-poster'
    )
    expect(
      tile(() => undefined),
      'no grey at all'
    ).to.include('pop-in chat-video-poster')
    expect(
      tile(i => (i < 8 ? 1 : undefined)),
      'a grey that goes at once'
    ).to.include('pop-out chat-tile-backdrop')
  })

  it('takes what turns back in the composer band for no part of the row behind it', () => {
    const words = (y: number): number => {
      const all = trace({
        ...page,
        ...rows(() => 0, 10),
        words: i => [
          20,
          y,
          200 - 15 * eased(i - 5) + 60 * eased(i - 15),
          12,
          1,
          1
        ]
      })
      return historyFlags(analyzeMotion(all, { easing: appEase }), {}, all)
        .length
    }
    expect(words(424), 'in a row').to.equal(1)
    expect(words(738), 'in the band, over a row').to.equal(0)
  })

  it('finds rows that sink with the band and climb back, by a line too', () => {
    const sinks = (px: number, turns: number): string[] => {
      const by = (i: number): number =>
        i < 3
          ? 0
          : i < turns
            ? px * eased(i - 2)
            : px - (px + 60) * eased(i - turns + 1)
      return judge(
        trace(
          {
            ...page,
            'chat-composer-band': i => [
              0,
              600 + px * eased(i - 2),
              390,
              100,
              1,
              1
            ],
            ...rows(by, 2)
          },
          {},
          50
        )
      )
    }
    expect(sinks(120, 20)).to.deep.equal([
      'backwards chat-message-row-0',
      'backwards chat-message-row-1'
    ])
    expect(sinks(20, 5)).to.have.length(2)
    expect(sinks(20, 12)).to.have.length(2)
  })

  describe('of a hold (3)', () => {
    const menu = (over: Tracks, action = 'Copy text'): MotionSamples =>
      trace(
        {
          ...page,
          ...rows(() => 0, 2),
          panel: i => (i < 5 ? [20, 300, 200, 300, 1, 1] : undefined),
          named: i => (i < 5 ? undefined : [20, 300, 200, 300, 1, 1]),
          ...over
        },
        {
          panel: { label: 'Message from Harper Hawkins' },
          named: { label: 'Loading…' },
          copy: { label: action },
          behind: { label: 'Cancel' },
          words: { label: 'An ordinary note' }
        }
      )
    const judged = (over: Tracks, text = false, action?: string): string[] => {
      const samples = menu(over, action)
      samples.tracks.named.swapOf = 'panel'
      samples.tracks.named.text = text
      return judge(samples, 3, { menu: true, about: /^chat-message/ })
    }

    it('lets a menu’s panel take another name for a screen reader, never as words or in another place', () => {
      expect(judged({})).to.deep.equal([])
      const swapped = ['swap Message from Harper Hawkins,Loading…']
      expect(judged({}, true)).to.deep.equal(swapped)
      expect(
        judged({
          named: i => (i < 5 ? undefined : [20, 340, 200, 300, 1, 1])
        })
      ).to.deep.equal(swapped)
    })

    it('lets a menu’s words go at once off a panel that then fades, never with it', () => {
      const emptied = (
        panel: (i: number) => number | undefined,
        action?: string
      ): string[] =>
        judged(
          {
            named: i => {
              const shown = i < 5 ? undefined : panel(i)
              return shown == null ? undefined : [20, 300, 200, 300, shown, 1]
            },
            copy: i => (i < 10 ? [30, 320, 100, 40, 1, 1] : undefined),
            behind: i => (panel(i) == null ? undefined : [0, 0, 390, 844, 1, 1])
          },
          false,
          action
        )
      const fades = (i: number): number | undefined =>
        i < 10 ? 1 : i < 18 ? 1 - (i - 9) / 8 : undefined
      for (const action of [
        'Copy text',
        'Save to Photos',
        'Copy photo',
        'Download'
      ])
        expect(emptied(fades, action), action).to.deep.equal([])
      expect(emptied(i => (i < 10 ? 1 : undefined))).to.include(
        'pop-out Copy text'
      )
      // Gone late, over an empty panel that never fades.
      expect(emptied(i => (i < 18 ? 1 : undefined))).to.include(
        'pop-out Copy text'
      )
    })

    it('finds a menu that goes whole in one frame, and words that pop, whatever the change is about', () => {
      expect(
        judged({
          copy: i => (i < 12 ? [30, 320, 100, 40, 1, 1] : undefined)
        })
      ).to.deep.equal(['pop-out Copy text'])
      expect(
        judged({
          words: i => (i < 12 ? [20, 120, 100, 20, 1, 1] : undefined)
        })
      ).to.deep.equal(['pop-out An ordinary note'])
    })
  })

  it('judges each of two elements of one name', () => {
    const names = { one: { label: '10:34 PM' }, two: { label: '10:34 PM' } }
    const fading =
      (y: number) =>
      (i: number): Box | undefined =>
        i < 3
          ? undefined
          : [20, y, 40, 12, Math.min(1, 0.05 + (i - 3) * 0.12), 1]
    const both = (two: Tracks[string]): string[] =>
      judge(trace({ ...page, one: fading(400), two }, names))
    expect(
      both(i => (i < 3 ? undefined : [20, 460, 40, 12, 1, 1]))
    ).to.deep.equal(['pop-in 10:34 PM'])
    expect(both(fading(460))).to.deep.equal([])
  })

  it('takes a photo that grows for two things only as it crosses from the band to the history', () => {
    const photo = (y: number): string[] =>
      judge(
        trace(
          {
            ...page,
            photo: i =>
              i < 8
                ? [20, i < 5 ? y : y + 40, 60, 60, 1, 1]
                : [20, 200, 60, 200, 1, 1]
          },
          { photo: { label: 'field.jpg' } }
        )
      ).filter(flag => flag.startsWith('backwards'))
    expect(photo(500)).to.deep.equal(['backwards field.jpg'])
    expect(photo(720)).to.deep.equal([])
  })

  it('excuses the band’s jump only by as much as the offline bar takes', () => {
    const lifted = (by: number): string[] =>
      judge(
        trace({
          'chat-message-history': history,
          'chat-composer-band': i => [0, i < 5 ? 700 : 700 - by, 390, 50, 1, 1],
          offlineBanner: i => (i < 5 ? undefined : [0, 811, 390, 33, 1, 1])
        }),
        1
      )
    expect(lifted(33)).to.deep.equal([])
    expect(lifted(90)).to.deep.equal(['snap chat-composer-band'])
  })

  it('leaves out the chat list’s own jumps, never one it shares with a row', () => {
    const wide = (withRow: boolean): string[] =>
      judge(
        trace(
          {
            'chat-viewport': () => [600, 0, 680, 900, 1, 1],
            'chat-message-history': () => [600, 0, 680, 900, 1, 1],
            'chat-composer-band': () => [600, 800, 680, 60, 1, 1],
            'chat-conversation-cnv_1': i => [
              256,
              i < 5 ? 100 : 170,
              300,
              60,
              1,
              1
            ],
            ...(withRow
              ? {
                  'chat-message-row-1': (i: number): Box => [
                    600,
                    i < 5 ? 100 : 170,
                    680,
                    60,
                    1,
                    1
                  ]
                }
              : {})
          },
          {},
          30,
          { width: 1280, height: 900 }
        )
      )
    expect(wide(false)).to.deep.equal([])
    expect(wide(true)).to.deep.equal([
      'snap chat-conversation-cnv_1,chat-message-row-1'
    ])
  })

  it('lets a card’s words wrap only within the card', () => {
    const wraps = (card: number): string[] =>
      judge(
        trace(
          {
            ...page,
            'chat-link-preview': () => [10, 390, 300, card, 1, 1],
            title: i => [20, 400, 200, i < 5 ? 20 : 40, 1, 1]
          },
          { title: { label: 'Spring practice schedule' } }
        )
      )
    expect(wraps(80)).to.deep.equal([])
    expect(wraps(30)).to.deep.equal(['snap Spring practice schedule'])
  })
})

const dense = (n: number, gap = FRAME / 1000): number[] =>
  Array.from({ length: n }, (_, i) => i * gap)
const between = (steps: number[], rest = 20): number[] => [
  ...Array.from({ length: rest }, () => 0),
  ...steps,
  ...Array.from({ length: rest }, () => 0)
]

describe('the motion audit of a phone’s recording', () => {
  const verdict = (steps: number[]): string => {
    const all = between(steps)
    return verdictOf(all, dense(all.length)).verdict
  }

  it('finds most of a change in one frame, whatever small thing moves beside it', () => {
    expect(verdict([10, 1, 0.5, 0.3, 0.2])).to.equal('snaps')
    expect(verdict([10])).to.equal('snaps')
    expect(verdict([10, 0.4, 0.4, 0.4, 0.4, 0.4])).to.equal('snaps')
    expect(verdict([0])).to.equal('unseen')
    // A digit fades into the next one, on a screen that stands; or does not.
    const digit = [0.7, 0.7, 0.8, 0.8, 0.7, 0.4, 0.3, 0.2]
    const tile = (steps: number[], stir = 0): string => {
      const all = between(steps).map(one => Math.max(one, stir))
      return verdictOf(all, dense(all.length), 1).verdict
    }
    expect(tile(digit)).to.equal('moves')
    expect(tile([0.8])).to.equal('snaps')
    expect(tile([0.4])).to.equal('unseen')
    expect(tile(digit, 0.3)).to.equal('unseen')
  })

  it('passes the app’s curve, also one that lost its first frame or is drawn at half the rate', () => {
    const curve = (at: number[]): number[] =>
      at.map((frame, i) => 10 * (eased(frame) - eased(at[i - 1] ?? 0)))
    expect(verdict(curve([1, 2, 3, 4, 5, 6, 7, 8, 9]))).to.equal('moves')
    expect(verdict(curve([2, 3, 4, 5, 6, 7, 8, 9]))).to.equal('moves')
    // Its frames told 8 and 25 ms apart in turn.
    const uneven = between(curve([1, 2, 3, 4, 5, 6, 7, 8]))
    const told = dense(uneven.length).map((t, i) => t - (i % 2) * 0.0085)
    expect(verdictOf(uneven, told).verdict).to.equal('moves')
    expect(
      verdict(curve([2, 4, 6, 8, 10]).flatMap(step => [step, 0]))
    ).to.equal('moves')
  })

  it('calls neither what the recording skipped frames by', () => {
    const steps = between([10, 0.2])
    const times = dense(steps.length).map((time, i) =>
      i >= 20 ? time + 0.1 : time
    )
    expect(verdictOf(steps, times).verdict).to.equal('unseen')
  })

  /** A strip of lines of words, a pattern no two rows share. */
  const strip = (down = 0): Profile => {
    const lines = 160
    const light = (y: number): number => 128 + 90 * Math.sin(y * y * 0.013)
    return Float32Array.from({ length: lines * 4 }, (_, i) =>
      light(Math.floor(i / 4) - down + 200)
    )
  }

  it('reads how far the rows went between two frames', () => {
    expect(shiftOf(strip(), strip())).to.equal(0)
    expect(shiftOf(strip(), strip(23))).to.equal(23)
    expect(shiftOf(strip(), strip(-40))).to.equal(-40)
    // Something else is drawn there.
    const other = strip().map((light, i) => (light * (i % 7)) % 255)
    expect(shiftOf(strip(), other)).to.equal(undefined)
    // A long message comes: further than half the strip, which is the lower
    // 60 lines here, and back.
    expect(shiftOf(strip(), strip(-110), 100)).to.equal(-110)
    expect(shiftOf(strip(), strip(110), 100)).to.equal(110)
    expect(shiftOf(strip(), strip(-110))).to.equal(undefined)
  })

  it('finds rows that jump, and passes rows that ease', () => {
    const ways = (shifts: number[]): string[] => {
      const all = between(shifts)
      return rowJumps(all, dense(all.length), 1).jumps
    }
    expect(ways([84, 0, 0, -60, -30, -12])).to.have.length(1)
    const way = Array.from(
      { length: 12 },
      (_, i) => 100 * (eased(i + 1) - eased(i))
    )
    expect(ways(way)).to.deep.equal([])
    expect(ways([6])).to.deep.equal([])
    // A long message's first step is further than the strip tells; a picture
    // that fades can look like one, and is no jump by itself.
    const far = (...shifts: Parameters<typeof rowJumps>[0]): string[] =>
      rowJumps(
        [...between([]), ...shifts, ...between([])],
        dense(80 + shifts.length),
        1
      ).jumps
    expect(far({ further: -160 }, -42, -25, -3)).to.deep.equal([])
    expect(far(undefined, -60, -10, -3)).to.have.length(1)
    expect(far({ further: 234 }, 0, { further: -226 })).to.deep.equal([])
  })

  it('finds rows that go further than their place and come back', () => {
    // An Android phone's send with a reply, as it was: up 100, back 35.
    expect(comesBack([0, -100, 0, 12, 9, 7, 4, 3])).to.equal(35)
    // An iPhone's, with photos: down with the composer, then up.
    expect(comesBack([42, 0, -60, -90, -20])).to.equal(42)
    // One way, or a frame's rounding; what cannot be told adds nothing.
    expect(comesBack([-60, -20, undefined, -9, 0, -3])).to.equal(0)
    expect(comesBack([-60, 1, -20, 1, -9])).to.equal(1)
  })

  it('fails a send whose rows ease too far and back, which only looks smooth', () => {
    // Every frame of it is less than the app's curve allows, both ways.
    const way = [-20, -20, -20, -15, -10, 9, 9, 7, 5, 3, 1]
    let at = 0
    const profiles = [...between([]), ...way, ...between([])].map(by => {
      at += by
      return strip(at)
    })
    const all = recording({
      times: dense(profiles.length),
      means: profiles.map((_, i) => (i >= 40 && i < 51 ? 1 : 0)),
      tiles: profiles.map((_, i) => (i >= 40 && i < 51 ? 3 : 0)),
      spread: profiles.map(() => 0),
      lifted: profiles.map(() => false),
      profiles,
      // Three lines of the screen in one of a profile's, and one a point.
      height: 850
    })
    const judged = (oneWay: boolean): ReturnType<typeof judgeChange> =>
      judgeChange(all, {
        start: 0.5,
        end: 1.2,
        strip: { top: 0, bottom: 1 },
        oneWay
      })
    expect(judged(false).verdict, 'any other change').to.equal('moves')
    expect(judged(true).verdict).to.equal('snaps')
    expect(judged(true).detail.at(-1)).to.match(/^the rows went \d+ points too/)
  })

  it('follows the rows by the upper part of their strip as a message fades in below them', () => {
    const lines = 160
    const way = [-20, -20, -20, -15, -10, 9, 9, 7, 5, 3, 1]
    let at = 0
    const profiles = [...between([]), ...way, ...between([])].map((by, i) => {
      at += by
      const own = strip(at)
      // Other words, a little stronger in each frame, over its lower part.
      const shows = Math.min(1, Math.max(0, (i - 39) / 11))
      for (let k = Math.round(lines * 0.7) * 4; k < own.length; k++)
        own[k] = own[k] * (1 - shows) + ((k * 37) % 255) * shows
      return own
    })
    const moves = profiles.map((_, i) => i >= 40 && i < 51)
    const all = recording({
      times: dense(profiles.length),
      means: moves.map(is => (is ? 1 : 0)),
      tiles: moves.map(is => (is ? 3 : 0)),
      spread: moves.map(() => 0),
      lifted: moves.map(() => false),
      profiles,
      height: 850
    })
    const judged = judgeChange(all, {
      start: 0.5,
      end: 1.2,
      strip: { top: 0, bottom: 1 },
      oneWay: true
    })
    expect(judged.detail.at(-1)).to.match(/^the rows went \d+ points too/)
  })

  it('fails a page’s send whose rows go down with the band and up again, or too far', () => {
    const rows = (y: (frame: number) => number): string[] =>
      rowsThatTurn(
        trace(
          { row: i => [0, y(i), 390, 60, 1, 1] },
          { row: { label: 'chat-message-row-msg_1' } }
        )
      )
    expect(rows(i => 500 - 120 * eased(i - 5))).to.deep.equal([])
    expect(
      rows(i => 500 + 12 * eased(i - 5) - 120 * eased(i - 8))
    ).to.have.length(1)
    expect(
      rows(i => 500 - 155 * eased(i - 5) + 35 * eased(i - 9))
    ).to.have.length(1)
    // Faded out, they may; half seen, not.
    const faded = (least: number): string[] =>
      rowsThatTurn(
        trace(
          {
            row: i => [
              0,
              i < 12 ? 500 : i < 14 ? 70 : 90,
              390,
              60,
              i < 10 || i > 15 ? 1 : least,
              1
            ]
          },
          { row: { label: 'chat-message-row-msg_1' } }
        )
      )
    expect(faded(0)).to.deep.equal([])
    expect(faded(0.5)).to.have.length(1)
  })

  const recording = (over: Partial<Recording>): Recording => {
    const frames = over.means?.length ?? 60
    return {
      times: dense(frames),
      means: Array.from({ length: frames }, () => 0),
      tiles: Array.from({ length: frames }, () => 0),
      spread: Array.from({ length: frames }, () => 0),
      lifted: Array.from({ length: frames }, () => false),
      profiles: Array.from({ length: frames }, () => strip()),
      lines: 160,
      height: 480,
      ...over
    }
  }
  const change = { start: 0.3, end: 1 }

  it('begins a little before the change is timed, and no more', () => {
    // A jump in the one frame at 0.33 s.
    const all = recording({ means: between([30]), tiles: between([30]) })
    const from = (start: number): string =>
      judgeChange(all, { start, end: 0.6 }).verdict
    expect(from(0.3)).to.equal('snaps')
    expect(from(0.5), 'before the window').to.equal('snaps')
    expect(from(0.58), 'long before it').to.equal('unseen')
  })

  it('finds a digit by the one place that changed', () => {
    const tiles = between([4, 3, 2, 1, 1])
    expect(judgeChange(recording({ tiles }), change).verdict).to.equal('moves')
    expect(
      judgeChange(recording({ tiles: between([40]) }), change).verdict
    ).to.equal('snaps')
    expect(judgeChange(recording({}), change).verdict).to.equal('unseen')
    expect(
      judgeChange(recording({}), { ...change, unseen: true }).verdict
    ).to.equal('moves')
  })

  it('gives something small that fades the shorter time it takes', () => {
    const tiles = between([20, 5])
    const judged = (means: number[]): string =>
      judgeChange(recording({ tiles, means }), change).verdict
    expect(judged(tiles.map(by => by / 100))).to.equal('moves')
    expect(judged(tiles)).to.equal('snaps')
    // A dark button, all of it in two tiles; the same step over a dozen of them.
    const button = between([132, 33])
    const over = (count: number): string =>
      judgeChange(
        recording({
          tiles: button,
          means: button.map(by => (by * count) / 288)
        }),
        change
      ).verdict
    expect(over(2)).to.equal('moves')
    expect(over(12)).to.equal('snaps')
    // An overlay that goes takes that time too, but does not go in one frame.
    const closes = (steps: number[]): string =>
      judgeChange(recording({ tiles: between(steps), means: between(steps) }), {
        ...change,
        fadesOut: true
      }).verdict
    expect(closes([20, 5])).to.equal('moves')
    expect(closes([20, 2])).to.equal('snaps')
    expect(
      judgeChange(recording({ tiles: between([20, 1]) }), change).verdict
    ).to.equal('snaps')
  })

  it('judges what slides over the rows as a whole', () => {
    const means = between([25, 25, 20, 15, 9, 4])
    const tiles = between([4, 176, 0.4])
    const all = recording({ means, tiles })
    expect(judgeChange(all, change).verdict).to.equal('snaps')
    expect(judgeChange(all, { ...change, covers: true }).verdict).to.equal(
      'moves'
    )
    const pops = recording({ means: between([80]), tiles: between([176]) })
    expect(judgeChange(pops, { ...change, covers: true }).verdict).to.equal(
      'snaps'
    )
  })

  it('finds rows that jump beside something that eases', () => {
    const means = between([3, 2, 2, 1, 1, 1, 1])
    const profiles = means.map((_, i) => strip(i < 22 ? 0 : 60))
    const all = { means, tiles: means.map(by => by * 5), profiles }
    const strips = { ...change, strip: { top: 0, bottom: 1 } }
    expect(judgeChange(recording(all), strips).verdict).to.equal('snaps')
    expect(judgeChange(recording(all), change).verdict).to.equal('moves')
  })

  it('judges the rows where the composer’s band stands neither before nor after', () => {
    const [low, high] = [
      { top: 0.6, bottom: 0.85 },
      { top: 0.4, bottom: 0.65 }
    ]
    expect(clearOfTheBand(low, high)).to.equal(high)
    expect(clearOfTheBand(high, low)).to.equal(high)
    expect(clearOfTheBand(low, undefined), 'left the chat').to.equal(low)
  })

  it('judges what a photo picker was over from when it has gone', () => {
    const means = between([30, 30, 0, 0, 5])
    const spread = means.map(by => (by === 30 ? 1 : 0))
    const all = recording({ means, tiles: means, spread })
    expect(judgeChange(all, { ...change, picker: true }).verdict).to.equal(
      'snaps'
    )
  })

  it('leaves out only frames in which the offline bar itself comes or goes', () => {
    const width = 100
    const lines = (light: (x: number) => number): Uint8Array =>
      Uint8Array.from({ length: width * 4 }, (_, i) => light(i % width))
    expect(
      isOfflineBar(
        lines(() => 68),
        width
      )
    ).to.equal(true)
    // Its words are in its middle.
    expect(
      isOfflineBar(
        lines(x => (x > 40 && x < 60 ? 250 : 68)),
        width
      )
    ).to.equal(true)
    expect(
      isOfflineBar(
        lines(() => 240),
        width
      )
    ).to.equal(false)
    // A dark keyboard's keys, and a photo dark at one side.
    expect(
      isOfflineBar(
        lines(x => (x % 10 < 5 ? 68 : 110)),
        width
      )
    ).to.equal(false)
    expect(
      isOfflineBar(
        lines(x => (x < 60 ? 68 : 200)),
        width
      )
    ).to.equal(false)
  })
})
