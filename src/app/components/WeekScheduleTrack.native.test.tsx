import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { type AccessibilityActionEvent, Platform, View } from 'react-native'
import { PointerType } from 'react-native-gesture-handler'
import Animated from 'react-native-reanimated'

import { eachFrame } from '../../test/easedColors'
import { installFrameClock } from '../../test/frameClock'
import { onSteadyClock } from '../../test/steadyClock'
import { byTestId, render, rerender, unmount } from '../../test/tessTestKit'
import { SharedMotionPreference } from './useMotionPreference'
import { WeekDayDim } from './WeekDayDim'
import { WEEK_COLUMNS } from './weekScheduleDays'
import type { BlockSpan } from './weekScheduleGeometry'
import {
  blockAccessibility,
  type TrackPan,
  type TrackTouch,
  useBlockFrame,
  useTrackPan,
  WeekScheduleTrack
} from './WeekScheduleTrack.native'
import { blockFrame, shownSpan, useBlockDrag } from './weekScheduleTrackParts'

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

/** Points down the window at which the track begins. */
const TRACK_TOP = 300

/** Fingers `y` points down the track, on average. */
const touch = (y: number, numberOfPointers = 1): TrackTouch => ({
  y,
  absoluteY: TRACK_TOP + y,
  numberOfPointers
})

/** One finger's press `y` points down the track. */
const press = (y: number): TrackTouch & { pointerType: PointerType } => ({
  ...touch(y),
  pointerType: finger
})

/** The let-go of the last finger, `y` points down the track, as iOS gives it. */
const letGo = (
  y: number,
  canceled = false
): TrackTouch & { canceled: boolean } => ({ ...touch(y, 0), canceled })

/** A 250 ms hold at `y`, the finger's travels from there, then the let-go. */
async function holdAndDrag(
  y: number,
  travels: number[],
  pointerType = finger
): Promise<void> {
  await act(async () => {
    pan.onBegin({ handlerTag: TAG, ...touch(y), pointerType })
    pan.onActivate(touch(y))
  })
  for (const travel of travels)
    await act(async () => {
      pan.onUpdate(touch(y + travel))
    })
  await act(async () => {
    pan.onDeactivate(letGo(y + (travels.at(-1) ?? 0)))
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

  it('lands an end at the finger, wherever on its grab area it was pressed', async () => {
    // Midnight's end dragged up seven hours, its first update already most
    // of the way: every point of the finger's travel counts.
    for (const off of [-11, -2, 0]) {
      const told = heard()
      await render(<PanHost heard={told} start="00:00" end="24:00" />)
      await holdAndDrag(at('24:00') + off, [-96, -7 * 16])
      expect(told.ends).deep.equals([['00:00', '17:00']])
      await unmount()
    }
  })

  it('counts the let-go, the only word of a drag quick and short', async () => {
    // Android still counts the finger that lifts; iOS does not.
    for (const numberOfPointers of [0, 1]) {
      const told = heard()
      await render(<PanHost heard={told} />)
      const from = at('17:00')
      await act(async () => {
        pan.onBegin({ ...press(from), handlerTag: TAG })
        pan.onActivate(touch(from))
        pan.onDeactivate({ ...letGo(from - 16), numberOfPointers })
        pan.onFinalize()
      })
      expect(told.moves).deep.equals([['09:00', '16:00']])
      expect(told.ends).deep.equals([['09:00', '16:00']])
      expect(told.ticks).equals(2)
      await unmount()
    }
  })

  it('leaves out the place of a drag the system cancels, or of two fingers lifted at once', async () => {
    for (const fingers of [1, 2]) {
      const told = heard()
      await render(<PanHost heard={told} />)
      const from = at('17:00')
      await act(async () => {
        pan.onBegin({ ...press(from), handlerTag: TAG })
        pan.onActivate(touch(from))
        pan.onUpdate(touch(from + 16))
      })
      await act(async () => {
        if (fingers === 2) pan.onUpdate(touch(from - 34, 2))
        pan.onDeactivate(letGo(from + 64, fingers === 1))
        pan.onFinalize()
      })
      expect(told.moves).deep.equals([['09:00', '18:00']])
      expect(told.ends).deep.equals([['09:00', '18:00']])
      await unmount()
    }
  })

  it('stays put as a second finger joins and leaves, and drags on', async () => {
    const told = heard()
    await render(<PanHost heard={told} />)
    const from = at('17:00')
    await act(async () => {
      pan.onBegin({ ...press(from), handlerTag: TAG })
      pan.onActivate(touch(from))
    })
    const update = async (
      y: number,
      numberOfPointers: number
    ): Promise<void> => {
      await act(async () => {
        pan.onUpdate(touch(y, numberOfPointers))
      })
    }
    await update(from + 16, 1)
    expect(told.moves).deep.equals([['09:00', '18:00']])
    // Another finger 100 points up: the average is 50 points up.
    await update(from - 34, 2)
    expect(told.moves.length).equals(1)
    // Both move down an hour together.
    await update(from - 18, 2)
    expect(told.moves.at(-1)).deep.equals(['09:00', '19:00'])
    await update(from + 32, 1)
    expect(told.moves.length).equals(2)
    await update(from + 16, 1)
    await act(async () => {
      pan.onDeactivate(letGo(from + 16))
      pan.onFinalize()
    })
    expect(told.ends).deep.equals([['09:00', '18:00']])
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

  it('changes nothing for a finger that stirs as it holds and is let go', async () => {
    // How far it drifts during the hold, and rolls as it lifts.
    for (const [settles, rolls] of [
      [0, 3],
      [4, -1],
      [3, 2],
      [9, 2],
      [-9, -3]
    ]) {
      const told = heard()
      await render(<PanHost heard={told} />)
      const from = at('17:00')
      await act(async () => {
        pan.onBegin({ ...press(from), handlerTag: TAG })
        pan.onActivate(touch(from + settles))
        // As iOS sends in the call that activates it.
        pan.onUpdate(touch(from + settles))
      })
      await act(async () => {
        pan.onUpdate(touch(from + settles + rolls / 2))
        pan.onDeactivate(letGo(from + settles + rolls))
        pan.onFinalize()
      })
      expect(told.moves).deep.equals([])
      expect(told.ends).deep.equals([])
      expect(told.cancels).equals(1)
      expect(told.ticks).equals(1)
      await unmount()
    }
  })

  it('lands an end at a finger that stirred before it dragged', async () => {
    const told = heard()
    await render(<PanHost heard={told} />)
    const from = at('17:00')
    await act(async () => {
      pan.onBegin({ ...press(from), handlerTag: TAG })
      pan.onActivate(touch(from + 4))
      pan.onUpdate(touch(from + 32))
      pan.onDeactivate(letGo(from + 32))
      pan.onFinalize()
    })
    expect(told.ends).deep.equals([['09:00', '19:00']])
  })

  it('follows a short drag after a hold that drifted', async () => {
    const told = heard()
    await render(<PanHost heard={told} />)
    const from = at('17:00')
    await act(async () => {
      pan.onBegin({ ...press(from), handlerTag: TAG })
      pan.onActivate(touch(from + 8))
      pan.onUpdate(touch(from + 16))
    })
    expect(told.moves).deep.equals([['09:00', '18:00']])
    await act(async () => {
      pan.onUpdate(touch(from + 8))
      pan.onDeactivate(letGo(from + 8))
      pan.onFinalize()
    })
    expect(told.ends).deep.equals([['09:00', '17:30']])
  })

  it('drags from where another finger took the first one’s place in the hold', async () => {
    for (const away of [100, -100]) {
      const told = heard()
      await render(<PanHost heard={told} />)
      const from = at('17:00')
      await act(async () => {
        pan.onBegin({ ...press(from), handlerTag: TAG })
        pan.onActivate(touch(from + away))
        pan.onUpdate(touch(from + away))
      })
      expect(told.moves).deep.equals([])
      await act(async () => {
        pan.onUpdate(touch(from + away + 16))
        pan.onDeactivate(letGo(from + away + 16))
        pan.onFinalize()
      })
      expect(told.ends).deep.equals([['09:00', '18:00']])
      await unmount()
    }
  })

  it('follows a finger back over where it drifted from', async () => {
    const told = heard()
    await render(<PanHost heard={told} />)
    const from = at('17:00')
    await act(async () => {
      pan.onBegin({ ...press(from), handlerTag: TAG })
      pan.onActivate(touch(from + 6))
      pan.onUpdate(touch(from - 4))
      pan.onDeactivate(letGo(from - 4))
      pan.onFinalize()
    })
    expect(told.ends).deep.equals([['09:00', '16:45']])
  })

  it('keeps its times under a still finger as the page moves the track', async () => {
    const told = heard()
    await render(<PanHost heard={told} />)
    const from = at('17:00')
    await act(async () => {
      pan.onBegin({ ...press(from), handlerTag: TAG })
      pan.onActivate(touch(from))
      pan.onUpdate(touch(from + 16))
      // The track slides 51 points down, the finger where it was.
      const moved = { ...touch(from + 16), y: from + 16 - 51 }
      pan.onUpdate(moved)
      pan.onDeactivate({ ...moved, numberOfPointers: 0, canceled: false })
      pan.onFinalize()
    })
    expect(told.moves).deep.equals([['09:00', '18:00']])
    expect(told.ends).deep.equals([['09:00', '18:00']])
  })

  it('does nothing for a swipe that moves before the hold', async () => {
    const told = heard()
    await render(<PanHost heard={told} />)
    // The pan fails before it activates: it begins and finalizes only.
    await act(async () => {
      pan.onBegin({ ...press(at('12:00')), handlerTag: TAG })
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
      pan.onActivate(touch(at('12:00')))
    })
    expect(told.starts).equals(0)
  })

  it('fails the pan at a press off the block and its grab areas, so the screen scrolls', async () => {
    const told = heard()
    await render(<PanHost heard={told} />)
    // 8 AM is 16 points above the 9:00 AM top: past a finger's 12.
    await act(async () => {
      pan.onBegin({ ...press(at('08:00')), handlerTag: 3 })
      pan.onFinalize()
    })
    // 7 points under the 5:00 PM end is past a mouse's 6.
    await act(async () => {
      pan.onBegin({
        ...press(at('17:00') + 7),
        handlerTag: 4,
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
      pan.onBegin({ ...press(at('12:00')), handlerTag: TAG })
      pan.onActivate(touch(at('12:00')))
      pan.onUpdate(touch(at('13:00')))
    })
    await rerender(<PanHost heard={told} disabled />)
    // A cancel, not a let-go: the day just turned off is not put back.
    expect(told.cancels).equals(1)
    expect(told.ends).deep.equals([])
    await act(async () => {
      pan.onDeactivate(letGo(at('13:00')))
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

  describe('changes that no drag makes', () => {
    onSteadyClock()
    const column = (
      start: string,
      { off = false, reduced = false } = {}
    ): React.ReactElement => (
      <SharedMotionPreference.Provider value={reduced}>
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
      </SharedMotionPreference.Provider>
    )
    const block = (): CSSStyleDeclaration =>
      getComputedStyle(byTestId('week-block-mon')!)
    /** The block's top, bottom and opacity as drawn, each frame for `ms`. */
    async function frames(
      ms: number
    ): Promise<Array<{ top: number; bottom: number; opacity: number }>> {
      const drawn: Array<{ top: number; bottom: number; opacity: number }> = []
      await act(async () => {
        const until = Date.now() + ms
        while (Date.now() < until) {
          const { top, height, opacity } = block()
          drawn.push({
            top: parseFloat(top),
            bottom: parseFloat(top) + parseFloat(height),
            opacity: Number(opacity)
          })
          await new Promise(resolve => setTimeout(resolve, 8))
        }
      })
      return drawn
    }

    /** Whether the block, standing at `top`, is seen part-way through a fade. */
    const fadesAt = (
      drawn: Array<{ top: number; opacity: number }>,
      top: number
    ): boolean =>
      drawn.some(
        each => each.top === top && each.opacity > 0.01 && each.opacity < 0.99
      )

    it('eases the edge to a typed time, the other staying put, with no overshoot', async () => {
      await render(column('09:00'))
      await rerender(column('12:00'))
      const drawn = await frames(450)
      const tops = drawn.map(({ top }) => top)
      expect(tops.some(top => top > at('09:00') && top < at('12:00'))).equals(
        true
      )
      expect(Math.max(...tops)).at.most(at('12:00'))
      expect(tops).deep.equals([...tops].sort((a, b) => a - b))
      expect(tops.at(-1)).equals(at('12:00'))
      for (const { bottom, opacity } of drawn) {
        expect(bottom).closeTo(at('17:00'), 0.01)
        expect(opacity).equals(1)
      }
    })

    it('goes on from where the block is when its times change again', async () => {
      await render(column('09:00'))
      await rerender(column('12:00'))
      // Past the four frames it waits, and on its way.
      const before = (await frames(130)).at(-1)!.top
      expect(before).greaterThan(at('09:00')).and.lessThan(at('12:00'))
      await rerender(column('09:00'))
      const after = await frames(400)
      expect(after[0].top).at.most(before + 24)
      expect(
        after.some(({ top }) => top > at('09:00') && top < after[0].top),
        'eases back'
      ).equals(true)
      expect(Math.max(...after.map(({ top }) => top))).lessThan(at('12:00'))
      expect(after.at(-1)!.top).equals(at('09:00'))
    })

    it('fades out and in at its new times with Reduce Motion on, never between', async () => {
      await render(column('09:00', { reduced: true }))
      await rerender(column('12:00', { reduced: true }))
      const drawn = await frames(400)
      for (const { top } of drawn)
        expect(top).to.be.oneOf([at('09:00'), at('12:00')])
      expect(Math.min(...drawn.map(({ opacity }) => opacity))).lessThan(0.5)
      expect(fadesAt(drawn, at('09:00')), 'fades out').equals(true)
      expect(fadesAt(drawn, at('12:00')), 'fades in').equals(true)
      expect(drawn.at(-1)).deep.equals({
        top: at('12:00'),
        bottom: at('17:00'),
        opacity: 1
      })
    })

    it('dims the track as the day turns off, and brightens it', async () => {
      const shade = (): number =>
        Number(getComputedStyle(byTestId('week-track-mon')!).opacity)
      await render(column('09:00'))
      expect(shade()).equals(1)
      await rerender(column('09:00', { off: true }))
      // Not in the frame that turned it off.
      expect(shade()).greaterThan(0.5)
      await frames(96)
      expect(shade(), 'dimming').within(0.501, 0.999)
      await frames(600)
      expect(shade()).equals(0.5)
      await rerender(column('09:00'))
      expect(shade()).lessThan(1)
      await frames(96)
      expect(shade(), 'brightening').within(0.501, 0.999)
      await frames(600)
      expect(shade()).equals(1)
    })

    it('dims and brightens a day’s fields after the four frames its track waits', async () => {
      const field = (off: boolean): React.ReactElement => (
        <WeekDayDim off={off}>
          <View testID="field" />
        </WeekDayDim>
      )
      const shade = (): number =>
        Number(getComputedStyle(byTestId('field')!.parentElement!).opacity)
      const was = Platform.OS
      const clock = installFrameClock(performance.now())
      try {
        Platform.OS = 'ios'
        await render(field(false))
        expect(shade()).equals(1)
        for (const [off, from, to] of [
          [true, 1, 0.5],
          [false, 0.5, 1]
        ] as const) {
          await rerender(field(off))
          expect(shade()).equals(from)
          expect(await eachFrame(clock, 4, shade)).deep.equals(
            Array(4).fill(from)
          )
          const seen = await eachFrame(clock, 30, shade)
          expect(
            seen.filter(each => each > 0.5 && each < 1).length,
            seen.join(' ')
          ).greaterThan(2)
          expect(seen.at(-1)).equals(to)
        }
      } finally {
        Platform.OS = was
        clock.restore()
      }
    })

    function Block({
      top,
      held,
      landed
    }: {
      top: number
      held: boolean
      landed?: React.RefObject<boolean>
    }): React.ReactElement {
      const style = useBlockFrame({ top, height: 40 }, held, landed)
      return <Animated.View testID="week-block-mon" style={style} />
    }
    const shown = (top: number, held: boolean): React.ReactElement => (
      <SharedMotionPreference.Provider value={false}>
        <Block top={top} held={held} />
      </SharedMotionPreference.Provider>
    )

    it('waits four frames before it eases, for the commits to be drawn', async () => {
      await render(shown(16, false))
      await frames(60)
      const { requestAnimationFrame: ask, cancelAnimationFrame: cancel } =
        globalThis
      let queued = new Map<number, FrameRequestCallback>()
      let id = 0
      globalThis.requestAnimationFrame = run => {
        queued.set(++id, run)
        return id
      }
      globalThis.cancelAnimationFrame = handle => {
        if (handle != null) queued.delete(handle)
      }
      const round = async (): Promise<number> => {
        // Long enough that an ease begun by now would show.
        await frames(40)
        const due = queued
        queued = new Map()
        await act(async () => {
          for (const run of due.values()) run(performance.now())
        })
        return parseFloat(block().top)
      }
      try {
        await rerender(shown(64, false))
        for (let frame = 0; frame < 4; frame++) expect(await round()).equals(16)
        await round()
        expect(await round())
          .greaterThan(16)
          .and.lessThan(64)
        for (let frame = 0; frame < 8; frame++) await round()
        expect(parseFloat(block().top)).equals(64)
      } finally {
        globalThis.requestAnimationFrame = ask
        globalThis.cancelAnimationFrame = cancel
      }
    })

    it('drops a start still waiting for a drag or a newer change', async () => {
      await render(shown(16, false))
      await rerender(shown(64, false))
      await rerender(shown(32, true))
      const dragged = (await frames(300)).map(({ top }) => top)
      expect(dragged.every(top => top === 16 || top === 32)).equals(true)
      expect(dragged.at(-1)).equals(32)
      await rerender(shown(96, false))
      await rerender(shown(48, false))
      const eased = (await frames(400)).map(({ top }) => top)
      expect(eased.some(top => top > 32 && top < 48)).equals(true)
      expect(Math.max(...eased)).equals(48)
      // A render that changes no time leaves the start waiting.
      await rerender(shown(80, false))
      await rerender(shown(80, false))
      expect((await frames(400)).at(-1)!.top).equals(80)
    })

    it('draws at once the snap a drag is let go at, then eases again', async () => {
      const landed = { current: false }
      const at = (top: number): React.ReactElement => (
        <SharedMotionPreference.Provider value={false}>
          <Block top={top} held={false} landed={landed} />
        </SharedMotionPreference.Provider>
      )
      await render(at(16))
      landed.current = true
      await rerender(at(64))
      expect(landed.current).equals(false)
      for (const { top } of await frames(300))
        expect(top === 16 || top === 64).equals(true)
      expect(parseFloat(block().top)).equals(64)
      // Let go where it was drawn already, the next change still eases.
      landed.current = true
      await rerender(at(64))
      await rerender(at(16))
      const eased = (await frames(400)).map(({ top }) => top)
      expect(eased.some(top => top > 16 && top < 64)).equals(true)
      expect(eased.at(-1)).equals(16)
    })

    it('draws at once a snap that comes with the let-go, back where it was picked up included', async () => {
      // The track's own parts, wired as it wires them, over a host that keeps
      // what a drag ends at.
      function Dragged(): React.ReactElement {
        const [end, setEnd] = useState('17:00')
        const drag = useBlockDrag({
          start: '09:00',
          end,
          minuteStep: 5,
          height: HEIGHT,
          disabled: false,
          onDragStart: () => {},
          onDragMove: () => {},
          onDragEnd: (_, to) => {
            setEnd(to)
          },
          onDragCancel: () => {}
        })
        pan = useTrackPan(
          drag,
          () => {},
          () => {}
        )
        const span = shownSpan(drag.live, '09:00', end)
        const style = useBlockFrame(
          blockFrame(span, HEIGHT),
          drag.live != null,
          drag.landed
        )
        return <Animated.View testID="week-block-mon" style={style} />
      }
      await render(
        <SharedMotionPreference.Provider value={false}>
          <Dragged />
        </SharedMotionPreference.Provider>
      )
      const from = at('17:00')
      const hold = async (): Promise<void> => {
        await act(async () => {
          pan.onBegin({ ...press(from), handlerTag: TAG })
          pan.onActivate(touch(from))
        })
      }
      const bottoms = async (): Promise<number[]> =>
        (await frames(350)).map(({ bottom }) => Math.round(bottom * 10) / 10)
      // Out by a snap, then back with the let-go alone.
      await hold()
      await act(async () => {
        pan.onUpdate(touch(from + 4))
      })
      expect((await bottoms()).at(-1)).equals(from + 4)
      await act(async () => {
        pan.onDeactivate(letGo(from))
        pan.onFinalize()
      })
      for (const bottom of await bottoms())
        expect([from, from + 4]).includes(bottom)
      expect((await bottoms()).at(-1)).equals(from)
      // An hour up, with the let-go alone.
      await hold()
      await act(async () => {
        pan.onDeactivate(letGo(from - 16))
        pan.onFinalize()
      })
      const last = await bottoms()
      for (const bottom of last) expect([from, from - 16]).includes(bottom)
      expect(last.at(-1)).equals(from - 16)
      // Drawn at once, not after the four frames an ease waits.
      expect(last.filter(bottom => bottom === from).length).lessThan(5)
    })

    it('stands where it is for a change that turns an ease back, until that starts', async () => {
      await render(shown(16, false))
      await rerender(shown(160, false))
      await frames(130)
      await rerender(shown(16, false))
      await frames(40)
      const stood = parseFloat(block().top)
      expect(stood).greaterThan(16)
      expect(stood).lessThan(160)
      const back = (await frames(500)).map(({ top }) => top)
      expect(back.some(top => top > 16 && top < stood)).equals(true)
      expect(Math.max(...back)).equals(stood)
      expect(back.at(-1)).equals(16)
    })

    it('stops an ease that waits or runs as Reduce Motion turns on, and fades the rest', async () => {
      const at = (top: number, reduced: boolean): React.ReactElement => (
        <SharedMotionPreference.Provider value={reduced}>
          <Block top={top} held={false} />
        </SharedMotionPreference.Provider>
      )
      for (const ran of [0, 130]) {
        await render(at(16, false))
        await rerender(at(160, false))
        await frames(ran)
        await rerender(at(160, true))
        await frames(40)
        const stood = parseFloat(block().top)
        expect(stood).lessThan(160)
        if (ran > 0) expect(stood).greaterThan(16)
        const drawn = await frames(500)
        for (const { top } of drawn) expect([stood, 160]).includes(top)
        expect(Math.min(...drawn.map(({ opacity }) => opacity))).lessThan(0.5)
        expect(fadesAt(drawn, stood), 'fades out').equals(true)
        expect(fadesAt(drawn, 160), 'fades in').equals(true)
        expect(drawn.at(-1)).deep.include({ top: 160, bottom: 200, opacity: 1 })
        await unmount()
      }
      // Turned on at rest, it does nothing.
      await render(at(16, false))
      await rerender(at(16, true))
      for (const { top, opacity } of await frames(200))
        expect([top, opacity]).deep.equals([16, 1])
    })

    it('draws a dragged frame at once', async () => {
      await render(shown(16, false))
      await rerender(shown(64, true))
      const drawn = await frames(120)
      expect(
        drawn.every(({ top }) => top === 16 || top === 64),
        'never between'
      ).equals(true)
      expect(drawn.at(-1)!.top).equals(64)
      // Let go where it is: nothing moves.
      await rerender(shown(64, false))
      for (const { top } of await frames(80)) expect(top).equals(64)
    })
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
