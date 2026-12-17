import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import type { AccessibilityActionEvent } from 'react-native'
import { PointerType } from 'react-native-gesture-handler'

import { byTestId, render, rerender, unmount } from '../../test/tessTestKit'
import { WEEK_COLUMNS } from './weekScheduleDays'
import type { BlockSpan } from './weekScheduleGeometry'
import {
  blockAccessibility,
  type TrackPan,
  useTrackPan,
  WeekScheduleTrack
} from './WeekScheduleTrack.native'
import { useBlockDrag } from './weekScheduleTrackParts'

const MONDAY = WEEK_COLUMNS[0]
const HEIGHT = 384

/** Points down the track at a stored time: 16 an hour. */
const at = (time: string): number => {
  const [hour, minute] = time.split(':').map(Number)
  return (hour * 60 + minute) / 3.75
}

interface Heard {
  starts: number
  moves: Array<[string, string]>
  ends: Array<[string, string]>
  cancels: number
  ticks: number
  /** The handler tags of the pans failed at their press. */
  failed: number[]
}

let pan!: TrackPan
/** The drag's times the block is drawn from, each change in turn. */
let shown: Array<BlockSpan | undefined> = []

/** The track's pan and drag, with the haptic counted, outside a gesture. */
function PanHost({
  heard,
  start = '09:00',
  end = '17:00',
  minuteStep = 5,
  disabled = false
}: {
  heard: Heard
  start?: string
  end?: string
  minuteStep?: 5 | 30
  disabled?: boolean
}): null {
  const drag = useBlockDrag({
    start,
    end,
    minuteStep,
    height: HEIGHT,
    disabled,
    onDragStart: () => {
      heard.starts++
    },
    onDragMove: (from, to) => heard.moves.push([from, to]),
    onDragEnd: (from, to) => heard.ends.push([from, to]),
    onDragCancel: () => {
      heard.cancels++
    }
  })
  if (shown.length === 0 || shown.at(-1) !== drag.live) shown.push(drag.live)
  pan = useTrackPan(
    drag,
    () => {
      heard.ticks++
    },
    tag => heard.failed.push(tag)
  )
  return null
}

function heard(): Heard {
  shown = []
  return { starts: 0, moves: [], ends: [], cancels: 0, ticks: 0, failed: [] }
}

const finger = PointerType.TOUCH
/** The pan's handler tag in these tests. */
const TAG = 7

/** A 250 ms hold at `y`, then the pan's travels, then the let-go. */
async function holdAndDrag(
  y: number,
  travels: number[],
  pointerType = finger
): Promise<void> {
  await act(async () => {
    pan.onBegin({ handlerTag: TAG, y, pointerType })
    pan.onActivate()
  })
  for (const translationY of travels)
    await act(async () => {
      pan.onUpdate({ translationY })
    })
  await act(async () => {
    pan.onDeactivate()
    pan.onFinalize()
  })
}

describe('the week’s track on a phone', () => {
  afterEach(unmount)

  it('ticks at the hold and at each snap the bottom edge crosses', async () => {
    const told = heard()
    await render(<PanHost heard={told} />)
    await holdAndDrag(at('17:00') + 2, [4, 8, 9, 12])
    expect(told.ticks).equals(4)
    expect(told.starts).equals(1)
    expect(told.moves).deep.equals([
      ['09:00', '17:15'],
      ['09:00', '17:30'],
      ['09:00', '17:45']
    ])
    expect(told.ends).deep.equals([['09:00', '17:45']])
    // The block drawn at each snap's times, then at the host's.
    expect(shown).deep.equals([
      undefined,
      { start: 540, end: 1035 },
      { start: 540, end: 1050 },
      { start: 540, end: 1065 },
      undefined
    ])
  })

  it('ticks once for a drag that stays within one snap', async () => {
    const told = heard()
    await render(<PanHost heard={told} />)
    await holdAndDrag(at('17:00'), [1, -1])
    expect(told.ticks).equals(1)
    // It moved nothing, so its let-go ends it as a cancel: the day keeps
    // what it has.
    expect(told.ends).deep.equals([])
    expect(told.cancels).equals(1)
  })

  it('does nothing for a swipe that moves before the hold', async () => {
    const told = heard()
    await render(<PanHost heard={told} />)
    // The pan fails before it activates: it begins and finalizes only.
    await act(async () => {
      pan.onBegin({ handlerTag: TAG, y: at('12:00'), pointerType: finger })
      pan.onFinalize()
    })
    // On the block's middle, the press itself fails nothing.
    expect(told).deep.equals({
      starts: 0,
      moves: [],
      ends: [],
      cancels: 0,
      ticks: 0,
      failed: []
    })
    // Nor is that press picked up by a later activation.
    await act(async () => {
      pan.onActivate()
    })
    expect(told.starts).equals(0)
  })

  it('fails the pan at a press off the block and its grab areas, so the screen scrolls', async () => {
    const told = heard()
    await render(<PanHost heard={told} />)
    // 8 AM is 16 points above the 9:00 AM top: past a finger's 12.
    await act(async () => {
      pan.onBegin({ handlerTag: 3, y: at('08:00'), pointerType: finger })
      pan.onFinalize()
    })
    // 7 points under the 5:00 PM end is past a mouse's 6.
    await act(async () => {
      pan.onBegin({
        handlerTag: 4,
        y: at('17:00') + 7,
        pointerType: PointerType.MOUSE
      })
      pan.onFinalize()
    })
    expect(told.failed).deep.equals([3, 4])
    expect(told.starts).equals(0)
    // A press on the end takes it: the pan is left to the hold, which picks
    // the block up.
    await holdAndDrag(at('17:00') + 2, [16])
    expect(told.failed).deep.equals([3, 4])
    expect(told.starts).equals(1)
    expect(told.ends).deep.equals([['09:00', '18:00']])
  })

  it('moves the start by the top edge and the block by its middle, at 30 minutes', async () => {
    const told = heard()
    await render(<PanHost heard={told} minuteStep={30} />)
    // 11 points above the edge is a finger's.
    await holdAndDrag(at('09:00') - 11, [-16])
    expect(told.ends).deep.equals([['08:00', '17:00']])
    expect(shown.at(-2)).deep.equals({ start: 480, end: 1020 })
    await holdAndDrag(at('12:00'), [9])
    expect(told.ends.at(-1)).deep.equals(['09:30', '17:30'])
  })

  it('gives a finger 12 points beside an edge and a mouse or pen 6', async () => {
    const told = heard()
    await render(<PanHost heard={told} />)
    await holdAndDrag(at('09:00') - 13, [-16])
    await holdAndDrag(at('09:00') - 7, [-16], PointerType.MOUSE)
    await holdAndDrag(at('09:00') - 7, [-16], PointerType.STYLUS)
    expect(told.starts).equals(0)
    expect(told.ticks).equals(0)
    expect(told.failed).deep.equals([TAG, TAG, TAG])
    await holdAndDrag(at('09:00') - 5, [-16], PointerType.STYLUS)
    expect(told.ends).deep.equals([['08:00', '17:00']])
  })

  it('splits a short block between its edges at its half', async () => {
    const told = heard()
    await render(<PanHost heard={told} start="09:00" end="10:00" />)
    // An hour is 16 points, under a finger's 24: no middle.
    await holdAndDrag(at('09:00') + 7, [-16])
    expect(told.ends).deep.equals([['08:00', '10:00']])
  })

  it('cancels a drag when the day turns off, ending nothing', async () => {
    const told = heard()
    await render(<PanHost heard={told} />)
    await act(async () => {
      pan.onBegin({ handlerTag: TAG, y: at('12:00'), pointerType: finger })
      pan.onActivate()
      pan.onUpdate({ translationY: 16 })
    })
    await rerender(<PanHost heard={told} disabled />)
    // A cancel, not a let-go: the day just turned off is not put back.
    expect(told.cancels).equals(1)
    expect(told.ends).deep.equals([])
    await act(async () => {
      pan.onDeactivate()
      pan.onFinalize()
    })
    expect(told.ends).deep.equals([])
    expect(told.cancels).equals(1)
  })

  it('keeps its gesture over renders until the day turns off or on', async () => {
    const view = (start: string, off = false): React.ReactElement => (
      <WeekScheduleTrack
        day={MONDAY}
        label="Hours"
        start={start}
        end="17:00"
        off={off}
        readOnly={false}
        minuteStep={5}
        onDragStart={() => {}}
        onDragMove={() => {}}
        onDragEnd={() => {}}
        onDragCancel={() => {}}
        onAdjust={() => {}}
      />
    )
    /** The gesture the detector was last given, from the committed tree. */
    function gesture(): unknown {
      interface Fiber {
        memoizedProps: Record<string, unknown> | null
        child: Fiber | null
        sibling: Fiber | null
      }
      const host = document.body.querySelector('div')!
      const key = Object.keys(host).find(name =>
        name.startsWith('__reactContainer')
      )!
      const stack: Fiber[] = [
        (host as unknown as Record<string, { stateNode: { current: Fiber } }>)[
          key
        ].stateNode.current
      ]
      while (stack.length > 0) {
        const fiber = stack.pop()!
        if (fiber.memoizedProps?.gesture != null)
          return fiber.memoizedProps.gesture
        if (fiber.sibling != null) stack.push(fiber.sibling)
        if (fiber.child != null) stack.push(fiber.child)
      }
      throw new Error('no gesture')
    }
    await render(view('09:00'))
    const first = gesture()
    // A snap of a drag, or a keystroke: the week draws its tracks again.
    await rerender(view('09:15'))
    await rerender(view('09:30'))
    expect(gesture()).equals(first)
    await rerender(view('09:30', true))
    expect(gesture()).not.equals(first)
  })

  it('draws the track and its block, an adjustable element', async () => {
    await render(
      <WeekScheduleTrack
        day={MONDAY}
        label="Hours"
        start="09:00"
        end="17:00"
        off={false}
        readOnly={false}
        minuteStep={5}
        onDragStart={() => {}}
        onDragMove={() => {}}
        onDragEnd={() => {}}
        onDragCancel={() => {}}
        onAdjust={() => {}}
      />
    )
    const track = byTestId('week-track-mon')!
    expect(getComputedStyle(track).height).equals('384px')
    const block = byTestId('week-block-mon')!
    expect(block.getAttribute('aria-label')).equals(
      'Hours: Monday, 9:00 AM to 5:00 PM'
    )
    // Its frame in its own style, from start to end.
    expect(getComputedStyle(block).top).equals(`${at('09:00')}px`)
    expect(getComputedStyle(block).height).equals(
      `${at('17:00') - at('09:00')}px`
    )
    expect(block.getAttribute('role')).equals('slider')
  })

  it('greys an off day and names its block, with no actions', async () => {
    await render(
      <WeekScheduleTrack
        day={MONDAY}
        label="Hours"
        start="00:00"
        end="24:00"
        off
        readOnly={false}
        minuteStep={30}
        onDragStart={() => {}}
        onDragMove={() => {}}
        onDragEnd={() => {}}
        onDragCancel={() => {}}
        onAdjust={() => {}}
      />
    )
    expect(getComputedStyle(byTestId('week-track-mon')!).opacity).equals('0.5')
    const block = byTestId('week-block-mon')!
    expect(block.getAttribute('role')).equals('img')
    expect(block.getAttribute('aria-label')).equals(
      'Hours: Monday, 12:00 AM to 12:00 AM'
    )
  })

  describe('the adjustable block', () => {
    const action = (actionName: string): AccessibilityActionEvent => {
      const event: Pick<AccessibilityActionEvent, 'nativeEvent'> = {
        nativeEvent: { actionName }
      }
      return event as AccessibilityActionEvent
    }

    it('moves the whole block one step on increment and decrement', () => {
      const adjusted: Array<[string, string]> = []
      const props = blockAccessibility({
        label: 'Hours',
        day: MONDAY,
        span: { start: 540, end: 1020 },
        step: 15,
        disabled: false,
        onAdjust: (start, end) => adjusted.push([start, end])
      })
      expect(props.accessibilityRole).equals('adjustable')
      expect(props.accessibilityLabel).equals(
        'Hours: Monday, 9:00 AM to 5:00 PM'
      )
      expect(props.accessibilityValue).deep.equals({
        text: '9:00 AM to 5:00 PM'
      })
      expect(props.accessibilityActions).deep.equals([
        { name: 'increment' },
        { name: 'decrement' }
      ])
      props.onAccessibilityAction!(action('increment'))
      props.onAccessibilityAction!(action('decrement'))
      expect(adjusted).deep.equals([
        ['09:15', '17:15'],
        ['08:45', '16:45']
      ])
    })

    it('stops at midnight, and steps 30 minutes on practice hours', () => {
      const adjusted: Array<[string, string]> = []
      const early = blockAccessibility({
        label: 'Practice hours',
        day: MONDAY,
        span: { start: 0, end: 120 },
        step: 30,
        disabled: false,
        onAdjust: (start, end) => adjusted.push([start, end])
      })
      early.onAccessibilityAction!(action('decrement'))
      expect(adjusted).deep.equals([])
      early.onAccessibilityAction!(action('increment'))
      expect(adjusted).deep.equals([['00:30', '02:30']])
    })

    it('is a named image with no actions on a read-only week', () => {
      const props = blockAccessibility({
        label: 'Hours',
        day: WEEK_COLUMNS[6],
        span: { start: 540, end: 1020 },
        step: 15,
        disabled: true,
        onAdjust: () => {}
      })
      expect(props).deep.equals({
        accessible: true,
        accessibilityRole: 'image',
        accessibilityLabel: 'Hours: Sunday, 9:00 AM to 5:00 PM'
      })
    })
  })
})
