import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'

import {
  byTestId,
  manualClock,
  render,
  rerender,
  unmount
} from '../../test/tessTestKit'
import { tsBallpark } from '../theme/tsBallpark'
import { tsDark } from '../theme/tsDark'
import { WEEK_COLUMNS } from './weekScheduleDays'
import { WeekScheduleTrack } from './WeekScheduleTrack'
import { halfAlpha } from './weekScheduleTrackParts'

const MONDAY = WEEK_COLUMNS[0]

/** What the track told its host. */
interface Heard {
  starts: number
  moves: Array<[string, string]>
  ends: Array<[string, string]>
  cancels: number
}

/**
 * A host that keeps the times it hears from the drag, as the week's draft
 * does, so the block moves under the pointer.
 */
function Host(props: {
  heard: Heard
  start?: string
  end?: string
  off?: boolean
  readOnly?: boolean
  minuteStep?: 5 | 30
}): React.ReactElement {
  const { heard } = props
  const [times, setTimes] = useState({
    start: props.start ?? '09:00',
    end: props.end ?? '17:00'
  })
  return (
    <WeekScheduleTrack
      day={MONDAY}
      label="Hours"
      start={times.start}
      end={times.end}
      off={props.off ?? false}
      readOnly={props.readOnly ?? false}
      minuteStep={props.minuteStep ?? 5}
      onDragStart={() => {
        heard.starts++
      }}
      onDragMove={(start, end) => {
        heard.moves.push([start, end])
        setTimes({ start, end })
      }}
      onDragEnd={(start, end) => {
        heard.ends.push([start, end])
      }}
      onDragCancel={() => {
        heard.cancels++
      }}
      onAdjust={() => {
        throw new Error('The web has no adjustable action')
      }}
    />
  )
}

function heard(): Heard {
  return { starts: 0, moves: [], ends: [], cancels: 0 }
}

const track = (): HTMLElement => byTestId('week-track-mon')!
const block = (): HTMLElement => byTestId('week-block-mon')!
/** The track's line boxes: its children but the block and its two zones. */
const lineBoxes = (): HTMLElement[] =>
  [...track().children].filter(
    node => node !== block() && getComputedStyle(node).cursor !== 'row-resize'
  ) as HTMLElement[]
/** A colour's red, green, blue and alpha. */
function channels(color: string): number[] {
  const [red, green, blue, alpha = 1] = color.match(/[\d.]+/g)!.map(Number)
  return [red, green, blue, alpha]
}

/** The track's two resize zones, after its lines and block. */
function zones(): HTMLElement[] {
  return [...track().children].filter(
    node => getComputedStyle(node).cursor === 'row-resize'
  ) as HTMLElement[]
}

const px = (value: string): number => Number(value.replace('px', ''))

/** Points down the track at a stored time: 16 an hour. */
const at = (time: string): number => {
  const [hour, minute] = time.split(':').map(Number)
  return (hour * 60 + minute) / 3.75
}

async function pointer(
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  clientY: number,
  {
    pointerType = 'mouse',
    clientX = 10,
    button = 0,
    isPrimary,
    target
  }: {
    pointerType?: string
    clientX?: number
    button?: number
    isPrimary?: boolean
    target?: HTMLElement
  } = {}
): Promise<MouseEvent> {
  const event = new window.MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX,
    clientY,
    button
  })
  // A pointer event's own fields, which a mouse event lacks.
  Object.defineProperty(event, 'pointerType', { value: pointerType })
  if (isPrimary != null)
    Object.defineProperty(event, 'isPrimary', { value: isPrimary })
  await act(async () => {
    ;(type === 'pointerdown' ? (target ?? track()) : window).dispatchEvent(
      event
    )
  })
  return event
}

/**
 * A finger's move as the track's own listener sees it. It goes no further:
 * React Native Web's responder, on the document, wants a whole touch.
 */
async function touchMove(): Promise<Event> {
  const event = new window.Event('touchmove', { cancelable: true })
  await act(async () => {
    track().dispatchEvent(event)
  })
  return event
}

/** Each listener added during a render: its node, type and options. */
type Added = Array<{ node: EventTarget; type: string; options: unknown }>

/** Renders `element`, keeping every listener added while it mounts. */
async function renderNoting(element: React.ReactElement): Promise<Added> {
  const added: Added = []
  const prototype = window.EventTarget.prototype
  const add = Object.getOwnPropertyDescriptor(prototype, 'addEventListener')!
  Object.defineProperty(prototype, 'addEventListener', {
    ...add,
    value: function (
      this: EventTarget,
      ...args: Parameters<EventTarget['addEventListener']>
    ) {
      added.push({ node: this, type: args[0], options: args[2] })
      Reflect.apply(add.value, this, args)
    }
  })
  try {
    await render(element)
  } finally {
    Object.defineProperty(prototype, 'addEventListener', add)
  }
  return added
}

describe('the week’s track on the web', () => {
  afterEach(unmount)

  it('is 24 rem tall, a line each half hour, the block from start to end', async () => {
    await render(<Host heard={heard()} />)
    expect(getComputedStyle(track()).height).equals('384px')
    expect(getComputedStyle(track()).touchAction).equals('pan-x pan-y')
    // 24 boxes: each a half hour's line on top and its hour's on the
    // bottom, but 11:30 PM's, one point at half opacity as every line was.
    const boxes = lineBoxes().map(node => getComputedStyle(node))
    expect(boxes).length(24)
    const lines = boxes.flatMap(box => {
      const top = px(box.top)
      if (box.borderTopWidth === '0px') {
        const [red, green, blue, alpha] = channels(box.backgroundColor)
        return [
          [top, px(box.height), red, green, blue, alpha * Number(box.opacity)]
        ]
      }
      return [
        [top, px(box.borderTopWidth), ...channels(box.borderTopColor)],
        [
          top + px(box.height) - 1,
          px(box.borderBottomWidth),
          ...channels(box.borderBottomColor)
        ]
      ]
    })
    // A one-point line each half hour, but midnight, in the line colour;
    // half hours at half its alpha.
    const [red, green, blue, alpha] = channels(boxes[0].borderBottomColor)
    expect(alpha).equals(1)
    expect(lines).deep.equals(
      Array.from({ length: 47 }, (_, index) => [
        (index + 1) * 8,
        1,
        red,
        green,
        blue,
        index % 2 === 0 ? 0.5 : 1
      ])
    )
    expect(px(getComputedStyle(block()).top)).equals(at('09:00'))
    expect(px(getComputedStyle(block()).height)).equals(at('17:00') - 144)
    expect(getComputedStyle(block()).touchAction).equals('pan-x pan-y')
  })

  it('draws half hours at half the line colour’s alpha, in both themes', () => {
    expect(halfAlpha('#D3DCCB')).equals('rgba(211, 220, 203, 0.5)')
    // Any other form is left as it is.
    expect(halfAlpha('rgba(1, 2, 3, 0.4)')).equals('rgba(1, 2, 3, 0.4)')
    for (const theme of [tsBallpark, tsDark])
      expect(theme.inputBorderColor).match(/^#[0-9A-Fa-f]{6}$/)
  })

  it('draws its lines once: a drag’s snap renders the block, not the lines', async () => {
    const told = heard()
    await render(<Host heard={told} />)
    /** The props React last committed to a node. */
    const committed = (node: Element): unknown =>
      (node as unknown as Record<string, unknown>)[
        Object.keys(node).find(key => key.startsWith('__reactProps'))!
      ]
    const lines = lineBoxes
    const before = lines().map(committed)
    const blockBefore = committed(block())
    await pointer('pointerdown', at('17:00') + 4)
    await pointer('pointermove', at('17:00') + 4 + 16)
    await pointer('pointerup', at('17:00') + 4 + 16)
    expect(told.moves).length(1)
    expect(committed(block())).not.equals(blockBefore)
    const after = lines().map(committed)
    expect(after).length(24)
    after.forEach((props, index) => expect(props).equals(before[index]))
  })

  it('names the block for a screen reader, an image with no actions', async () => {
    await render(<Host heard={heard()} start="00:00" end="24:00" />)
    expect(block().getAttribute('role')).equals('img')
    expect(block().getAttribute('aria-label')).equals(
      'Hours: Monday, 12:00 AM to 12:00 AM'
    )
    expect(block().getAttribute('tabindex')).equals(null)
  })

  it('drags the bottom edge at once with a mouse, snapped to 15 minutes', async () => {
    const told = heard()
    await render(<Host heard={told} />)
    const down = await pointer('pointerdown', at('17:00') + 4)
    // No text selected while the mouse drags.
    expect(down.defaultPrevented).equals(true)
    expect(told.starts).equals(1)
    expect(getComputedStyle(block()).cursor).equals('grab')
    await pointer('pointermove', at('17:00') + 4 + 5)
    expect(told.moves).deep.equals([['09:00', '17:15']])
    // Within the same snap: nothing new.
    await pointer('pointermove', at('17:00') + 4 + 4)
    expect(told.moves).length(1)
    await pointer('pointermove', at('17:00') + 4 + 16)
    await pointer('pointerup', at('17:00') + 4 + 16)
    expect(told.moves).deep.equals([
      ['09:00', '17:15'],
      ['09:00', '18:00']
    ])
    expect(told.ends).deep.equals([['09:00', '18:00']])
    expect(px(getComputedStyle(block()).height)).equals(at('18:00') - 144)
    // Let go: the window no longer moves it.
    await pointer('pointermove', 0)
    expect(told.moves).length(2)
    expect(told.starts).equals(1)
  })

  it('moves the start by the top edge, and the whole block by its middle', async () => {
    const told = heard()
    await render(<Host heard={told} minuteStep={30} />)
    // Pressed 5 points above the edge: the edge moves by the travel, so it
    // does not jump to the pointer.
    await pointer('pointerdown', at('09:00') - 5)
    await pointer('pointermove', at('09:00') - 5 - 24)
    await pointer('pointerup', at('09:00') - 5 - 24)
    expect(told.ends).deep.equals([['07:30', '17:00']])
    await pointer('pointerdown', at('12:00'))
    expect(getComputedStyle(block()).cursor).equals('grabbing')
    await pointer('pointermove', at('12:00') + 9)
    await pointer('pointerup', at('12:00') + 9)
    expect(told.ends.at(-1)).deep.equals(['08:00', '17:30'])
    expect(getComputedStyle(block()).cursor).equals('grab')
  })

  it('clamps a drag to midnight and keeps the block one snap long', async () => {
    const told = heard()
    await render(<Host heard={told} />)
    await pointer('pointerdown', at('12:00'))
    await pointer('pointermove', 1000)
    await pointer('pointerup', 1000)
    expect(told.ends.at(-1)).deep.equals(['16:00', '24:00'])
    await pointer('pointerdown', at('16:00'))
    await pointer('pointermove', 1000)
    await pointer('pointerup', 1000)
    expect(told.ends.at(-1)).deep.equals(['23:45', '24:00'])
    // A 15-minute block has no middle: its lower half takes the end.
    await pointer('pointerdown', at('23:45') + 3)
    await pointer('pointermove', -1000)
    await pointer('pointerup', -1000)
    expect(told.ends.at(-1)).deep.equals(['23:45', '24:00'])
    await pointer('pointerdown', at('23:45') + 1)
    await pointer('pointermove', -1000)
    await pointer('pointercancel', -1000)
    expect(told.ends.at(-1)).deep.equals(['00:00', '24:00'])
  })

  it('ends a drag that moved nothing as a cancel, so the day keeps what it has', async () => {
    const told = heard()
    await render(<Host heard={told} start="09:05" end="16:55" />)
    await pointer('pointerdown', at('16:55'))
    await pointer('pointermove', at('16:55') + 1)
    await pointer('pointerup', at('16:55') + 1)
    expect(told).deep.equals({
      starts: 1,
      moves: [],
      ends: [],
      cancels: 1
    })
  })

  it('ends a drag that came back to where it was picked up as a cancel too', async () => {
    const told = heard()
    await render(<Host heard={told} />)
    await pointer('pointerdown', at('17:00'))
    await pointer('pointermove', at('18:00'))
    await pointer('pointermove', at('17:00'))
    await pointer('pointerup', at('17:00'))
    expect(told).deep.equals({
      starts: 1,
      moves: [
        ['09:00', '18:00'],
        ['09:00', '17:00']
      ],
      ends: [],
      cancels: 1
    })
  })

  it('gives a mouse 6 points either side of an edge, and nothing beyond', async () => {
    const told = heard()
    await render(<Host heard={told} />)
    await pointer('pointerdown', at('09:00') - 7)
    await pointer('pointerdown', at('17:00') + 7)
    await pointer('pointerdown', 2)
    expect(told.starts).equals(0)
    await pointer('pointerdown', at('09:00') - 5)
    await pointer('pointerup', 0)
    expect(told.starts).equals(1)
  })

  it('takes only the primary button of the primary pointer', async () => {
    const told = heard()
    await render(<Host heard={told} />)
    await pointer('pointerdown', at('12:00'), { button: 2 })
    await pointer('pointerdown', at('12:00'), { isPrimary: false })
    expect(told.starts).equals(0)
  })

  it('shows row-resize over each edge’s mouse area and grab over the block', async () => {
    await render(<Host heard={heard()} />)
    const [top, bottom] = zones()
    expect(zones()).length(2)
    expect(px(getComputedStyle(top).top)).equals(at('09:00') - 6)
    expect(px(getComputedStyle(top).height)).equals(12)
    expect(px(getComputedStyle(bottom).top)).equals(at('17:00') - 6)
    expect(getComputedStyle(top).touchAction).equals('pan-x pan-y')
    expect(top.getAttribute('data-testid')).equals(null)
    expect(getComputedStyle(block()).cursor).equals('grab')
  })

  it('meets its two zones at the half of a block with no middle', async () => {
    const told = heard()
    await render(<Host heard={told} start="09:00" end="09:30" />)
    const [top, bottom] = zones()
    expect(px(getComputedStyle(top).top)).equals(at('09:00') - 6)
    expect(px(getComputedStyle(top).height)).equals(10)
    expect(px(getComputedStyle(bottom).top)).equals(at('09:00') + 4)
    // A press on a zone reaches the track, which gives it the edge.
    await pointer('pointerdown', at('09:00') + 5, { target: bottom })
    await pointer('pointermove', at('09:00') + 5 + 8)
    await pointer('pointerup', 0)
    expect(told.ends).deep.equals([['09:00', '10:00']])
  })

  it('takes no press, and shows no drag cursor, on an off day or a read-only week', async () => {
    const told = heard()
    await render(<Host heard={told} off />)
    expect(getComputedStyle(track()).opacity).equals('0.5')
    expect(zones()).length(0)
    expect(getComputedStyle(block()).cursor).not.equals('grab')
    await pointer('pointerdown', at('12:00'))
    await unmount()
    await render(<Host heard={told} readOnly />)
    expect(getComputedStyle(track()).opacity).equals('1')
    expect(zones()).length(0)
    expect(getComputedStyle(block()).cursor).not.equals('grab')
    await pointer('pointerdown', at('12:00'))
    expect(told.starts).equals(0)
  })

  it('cancels a drag when the day turns off or the week turns read-only, ending nothing', async () => {
    const told = heard()
    const view = (off: boolean, readOnly = false): React.ReactElement => (
      <WeekScheduleTrack
        day={MONDAY}
        label="Hours"
        start="09:00"
        end="17:00"
        off={off}
        readOnly={readOnly}
        minuteStep={5}
        onDragStart={() => {
          told.starts++
        }}
        onDragMove={(start, end) => told.moves.push([start, end])}
        onDragEnd={(start, end) => told.ends.push([start, end])}
        onDragCancel={() => {
          told.cancels++
        }}
        onAdjust={() => {}}
      />
    )
    await render(view(false))
    await pointer('pointerdown', at('12:00'))
    await pointer('pointermove', at('12:00') + 16)
    await rerender(view(true))
    // A cancel, not a let-go: the day just turned off is not put back.
    expect(told.cancels).equals(1)
    expect(told.ends).deep.equals([])
    expect(px(getComputedStyle(block()).top)).equals(at('09:00'))
    await pointer('pointermove', at('12:00') + 32)
    await pointer('pointerup', 0)
    expect(told.moves).length(1)
    expect(told.ends).deep.equals([])
    expect(told.cancels).equals(1)
    // The same when the week turns read-only under the drag.
    await rerender(view(false))
    await pointer('pointerdown', at('12:00'))
    await pointer('pointermove', at('12:00') + 16)
    await rerender(view(false, true))
    expect(told.cancels).equals(2)
    expect(told.ends).deep.equals([])
    await pointer('pointerup', 0)
    expect(told.ends).deep.equals([])
  })

  describe('a finger', () => {
    it('is the track’s from its start, which cancels the moves of a held touch and not a flick’s', async () => {
      const told = heard()
      const added = await renderNoting(
        <Host heard={told} start="00:00" end="24:00" />
      )
      // Before any touch: a blocking touchmove listener, so the browser makes
      // every touch on the track cancelable from its start, and a click
      // listener, so Chrome's touch adjustment keeps a press near the time
      // fields on the track rather than moving it onto a field.
      const own = (type: string): unknown[] =>
        added
          .filter(entry => entry.node === track() && entry.type === type)
          .map(entry => entry.options)
      expect(own('touchmove')).deep.equals([{ passive: false }])
      expect(own('click')).length(1)
      const clock = manualClock(250)
      try {
        // A flick: it moves before the hold, so its moves scroll the page.
        await pointer('pointerdown', at('24:00') - 2, { pointerType: 'touch' })
        expect((await touchMove()).defaultPrevented).equals(false)
        await pointer('pointermove', at('24:00') - 2 - 40, {
          pointerType: 'touch'
        })
        await clock.advance(300)
        expect((await touchMove()).defaultPrevented).equals(false)
        await pointer('pointerup', 0, { pointerType: 'touch' })
        expect(told.starts).equals(0)
        // Held 250 ms 2 points inside the bottom edge of a block that ends
        // at midnight: its moves drag the edge, and none scrolls the page.
        await pointer('pointerdown', at('24:00') - 2, { pointerType: 'touch' })
        await clock.advance(250)
        expect((await touchMove()).defaultPrevented).equals(true)
        await pointer('pointermove', at('24:00') - 2 - 7 * 16, {
          pointerType: 'touch'
        })
        expect((await touchMove()).defaultPrevented).equals(true)
        await pointer('pointerup', 0, { pointerType: 'touch' })
        expect(told.ends).deep.equals([['00:00', '17:00']])
        expect((await touchMove()).defaultPrevented).equals(false)
      } finally {
        clock.restore()
      }
    })

    it('blocks touches only while the track can drag: none on an off day or a read-only week', async () => {
      /** Listeners on the track, added less removed, while `step` runs. */
      async function listening(
        step: () => Promise<unknown>
      ): Promise<{ added: string[]; removed: string[] }> {
        const prototype = window.EventTarget.prototype
        const add = Object.getOwnPropertyDescriptor(
          prototype,
          'addEventListener'
        )!
        const remove = Object.getOwnPropertyDescriptor(
          prototype,
          'removeEventListener'
        )!
        const seen = { added: [] as string[], removed: [] as string[] }
        const noting = (
          into: string[],
          real: PropertyDescriptor
        ): PropertyDescriptor => ({
          ...real,
          value: function (
            this: EventTarget,
            ...args: Parameters<EventTarget['addEventListener']>
          ) {
            if (
              this instanceof window.HTMLElement &&
              this.dataset.testid === 'week-track-mon'
            )
              into.push(args[0])
            Reflect.apply(real.value, this, args)
          }
        })
        Object.defineProperty(
          prototype,
          'addEventListener',
          noting(seen.added, add)
        )
        Object.defineProperty(
          prototype,
          'removeEventListener',
          noting(seen.removed, remove)
        )
        try {
          await step()
        } finally {
          Object.defineProperty(prototype, 'addEventListener', add)
          Object.defineProperty(prototype, 'removeEventListener', remove)
        }
        return seen
      }
      const told = heard()
      const view = (off: boolean, readOnly = false): React.ReactElement => (
        <WeekScheduleTrack
          day={MONDAY}
          label="Hours"
          start="09:00"
          end="17:00"
          off={off}
          readOnly={readOnly}
          minuteStep={5}
          onDragStart={() => {
            told.starts++
          }}
          onDragMove={() => {}}
          onDragEnd={() => {}}
          onDragCancel={() => {}}
          onAdjust={() => {}}
        />
      )
      // An off day: a tap target, and no blocking touchmove listener.
      expect(await listening(async () => await render(view(true)))).deep.equals(
        { added: ['click'], removed: [] }
      )
      // Turned on, it blocks; turned off again, or read-only, it stops.
      expect(
        await listening(async () => {
          await rerender(view(false))
        })
      ).deep.equals({ added: ['touchmove'], removed: [] })
      expect(
        await listening(async () => {
          await rerender(view(false, true))
        })
      ).deep.equals({ added: [], removed: ['touchmove'] })
      expect(
        await listening(async () => {
          await rerender(view(true))
        })
      ).deep.equals({ added: [], removed: [] })
    })

    it('drags only after a 250 ms hold, then keeps the page from scrolling', async () => {
      const clock = manualClock(250)
      // The web gives no haptic tick, at the hold or at a snap.
      const vibrations: unknown[] = []
      const vibrate = Object.getOwnPropertyDescriptor(navigator, 'vibrate')
      Object.defineProperty(navigator, 'vibrate', {
        configurable: true,
        value: (pattern: unknown) => vibrations.push(pattern)
      })
      try {
        const told = heard()
        await render(<Host heard={told} />)
        const down = await pointer('pointerdown', at('12:00'), {
          pointerType: 'touch'
        })
        // The finger keeps its scroll until the hold picks the block up.
        expect(down.defaultPrevented).equals(false)
        expect((await touchMove()).defaultPrevented).equals(false)
        await clock.advance(249)
        expect(told.starts).equals(0)
        await clock.advance(1)
        expect(told.starts).equals(1)
        expect((await touchMove()).defaultPrevented).equals(true)
        await pointer('pointermove', at('12:00') - 16, {
          pointerType: 'touch'
        })
        await pointer('pointerup', at('12:00') - 16, { pointerType: 'touch' })
        expect(told.ends).deep.equals([['08:00', '16:00']])
        expect((await touchMove()).defaultPrevented).equals(false)
        expect(vibrations).deep.equals([])
      } finally {
        clock.restore()
        if (vibrate == null) Reflect.deleteProperty(navigator, 'vibrate')
        else Object.defineProperty(navigator, 'vibrate', vibrate)
      }
    })

    it('changes nothing when it moves before the hold, a flick that scrolls', async () => {
      const clock = manualClock(250)
      try {
        const told = heard()
        await render(<Host heard={told} />)
        await pointer('pointerdown', at('12:00'), { pointerType: 'touch' })
        await pointer('pointermove', at('12:00') + 40, {
          pointerType: 'touch'
        })
        await clock.advance(300)
        await pointer('pointermove', at('12:00') + 80, {
          pointerType: 'touch'
        })
        await pointer('pointerup', at('12:00') + 80, { pointerType: 'touch' })
        expect(told).deep.equals({
          starts: 0,
          moves: [],
          ends: [],
          cancels: 0
        })
        // The browser taking the touch for its scroll cancels the hold too.
        await pointer('pointerdown', at('12:00'), { pointerType: 'touch' })
        await pointer('pointercancel', at('12:00'), { pointerType: 'touch' })
        await clock.advance(300)
        expect(told.starts).equals(0)
      } finally {
        clock.restore()
      }
    })

    it('still drags after wandering 9 points during the hold, and not 11', async () => {
      const clock = manualClock(250)
      try {
        const told = heard()
        await render(<Host heard={told} />)
        await pointer('pointerdown', at('12:00'), {
          pointerType: 'touch',
          clientX: 20
        })
        await pointer('pointermove', at('12:00'), {
          pointerType: 'touch',
          clientX: 29
        })
        await clock.advance(250)
        expect(told.starts).equals(1)
        await pointer('pointerup', at('12:00'), { pointerType: 'touch' })
        await pointer('pointerdown', at('12:00'), {
          pointerType: 'touch',
          clientX: 20
        })
        await pointer('pointermove', at('12:00') + 11, {
          pointerType: 'touch',
          clientX: 20
        })
        await clock.advance(250)
        expect(told.starts).equals(1)
      } finally {
        clock.restore()
      }
    })

    it('takes an edge 11 points outside it, and nothing at 13', async () => {
      const clock = manualClock(250)
      try {
        const told = heard()
        await render(<Host heard={told} />)
        await pointer('pointerdown', at('09:00') - 13, { pointerType: 'touch' })
        await clock.advance(250)
        expect(told.starts).equals(0)
        await pointer('pointerdown', at('09:00') - 11, { pointerType: 'touch' })
        await clock.advance(250)
        expect(told.starts).equals(1)
        await pointer('pointermove', at('09:00') - 11 - 16, {
          pointerType: 'touch'
        })
        await pointer('pointerup', 0, { pointerType: 'touch' })
        expect(told.ends).deep.equals([['08:00', '17:00']])
      } finally {
        clock.restore()
      }
    })

    it('stops following a hold when the track unmounts', async () => {
      const clock = manualClock(250)
      try {
        const told = heard()
        await render(<Host heard={told} />)
        await pointer('pointerdown', at('12:00'), { pointerType: 'touch' })
        await unmount()
        expect(clock.pending()).deep.equals([])
        expect(told.starts).equals(0)
      } finally {
        clock.restore()
      }
    })
  })
})
