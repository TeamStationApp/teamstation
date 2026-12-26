import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { GestureDetector } from 'react-native-gesture-handler'

import { propsOf } from '../../test/fiberProps'
import { mount, preferMotion, settle, unmount } from '../../test/gameFormDom'
import { hasLabel, tapLabel } from '../../test/venueDom'
import { thumbAt, VerticalToggle } from './VerticalToggle'

const OPTIONS = [
  { value: 'weekend', label: 'Weekend' },
  { value: 'weekdays', label: 'Weekday' }
] as const

type Days = (typeof OPTIONS)[number]['value']

async function toggle(
  props: { value: Days; locked?: Days; disabled?: boolean },
  chosen: Days[]
): Promise<HTMLElement> {
  await mount(
    <VerticalToggle
      label="Preferred days"
      options={OPTIONS}
      {...props}
      onChange={next => {
        chosen.push(next)
      }}
    />
  )
  return document.querySelector<HTMLElement>('[role="switch"]')!
}

describe('the vertical toggle', () => {
  afterEach(unmount)

  it('shows both labels inside it and moves to the other end on a tap', async () => {
    const chosen: Days[] = []
    const node = await toggle({ value: 'weekend' }, chosen)
    expect(node.textContent).equals('WeekendWeekday')
    expect(node.getAttribute('aria-checked')).equals('false')
    await tapLabel('Preferred days: Weekend')
    expect(chosen).deep.equals(['weekdays'])
  })

  it('reads the bottom end as on', async () => {
    const chosen: Days[] = []
    const node = await toggle({ value: 'weekdays' }, chosen)
    expect(hasLabel('Preferred days: Weekday')).equals(true)
    expect(node.getAttribute('aria-checked')).equals('true')
    await tapLabel('Preferred days: Weekday')
    expect(chosen).deep.equals(['weekend'])
  })

  for (const [locked, shown] of [
    ['weekdays', 'Weekend'],
    ['weekend', 'Weekday']
  ] as const)
    it(`sits on ${shown}, greyed out, with ${locked} locked`, async () => {
      const chosen: Days[] = []
      // Whatever is stored, the locked end can't be shown.
      const node = await toggle({ value: locked, locked }, chosen)
      expect(hasLabel(`Preferred days: ${shown}`)).equals(true)
      expect(node.getAttribute('aria-disabled')).equals('true')
      await act(async () => {
        node.click()
      })
      expect(chosen).deep.equals([])
    })

  it('does nothing when disabled', async () => {
    const chosen: Days[] = []
    const node = await toggle({ value: 'weekend', disabled: true }, chosen)
    await act(async () => {
      node.click()
    })
    expect(chosen).deep.equals([])
  })

  const thumb = (): HTMLElement =>
    document.querySelector<HTMLElement>(
      '[data-testid="vertical-toggle-thumb"]'
    )!
  const drop = (): number =>
    Number(/translateY\((-?[\d.]+)px\)/.exec(thumb().style.transform)?.[1])

  it('follows a drag between its ends', () => {
    expect(thumbAt(0, 11, 22)).equals(0.5)
    expect(thumbAt(1, -11, 22)).equals(0.5)
    expect(thumbAt(0, 40, 22)).equals(1)
    expect(thumbAt(0, -5, 22)).equals(0)
  })

  it('sets its drag up once, however often its row is drawn', async () => {
    let draw: () => void = () => undefined
    function Row(): React.ReactElement {
      const [count, setCount] = React.useState(0)
      draw = () => {
        setCount(count + 1)
      }
      return (
        <VerticalToggle
          label={`Preferred days ${count}`}
          options={OPTIONS}
          value="weekend"
          onChange={() => undefined}
        />
      )
    }
    await mount(<Row />)
    const gesture = (): unknown =>
      propsOf<{ gesture: unknown }>(GestureDetector)[0].gesture
    const first = gesture()
    await act(async () => {
      draw()
    })
    expect(hasLabel('Preferred days 1: Weekend')).equals(true)
    expect(gesture()).equals(first)
  })

  it('sends its thumb to the end a drag chose, and back from one too short', async () => {
    const back = preferMotion(false)
    const chosen: Days[] = []
    try {
      await toggle({ value: 'weekend' }, chosen)
      /** The handlers the detector was last drawn with. */
      const pan = (): {
        onActivate: () => void
        onUpdate: (event: { translationY: number }) => void
        onDeactivate: (event: {
          translationY: number
          canceled: boolean
        }) => void
      } =>
        propsOf<{ gesture: { config: unknown } }>(GestureDetector)[0].gesture
          .config as Record<string, unknown> as never
      const drag = async (points: number, canceled = false): Promise<void> => {
        await act(async () => {
          pan().onActivate()
          pan().onUpdate({ translationY: points })
        })
        await settle(40)
        await act(async () => {
          pan().onDeactivate({ translationY: points, canceled })
        })
        await settle(300)
      }
      await drag(4)
      expect(chosen).deep.equals([])
      expect(drop()).equals(0)
      await drag(20, true)
      expect(chosen).deep.equals([])
      await drag(20)
      expect(chosen).deep.equals(['weekdays'])
      // Its host still says the weekend: it stands there again.
      expect(drop()).equals(0)
    } finally {
      back()
    }
  })

  it('stands at the new end while it is saved, and at its value once that settles', async () => {
    const back = preferMotion(false)
    let refuse: () => void = () => undefined
    try {
      await mount(
        <VerticalToggle
          label="Preferred days"
          options={OPTIONS}
          value="weekend"
          onChange={async () => {
            await new Promise<void>((_resolve, reject) => {
              refuse = () => {
                reject(new Error('down'))
              }
            })
          }}
        />
      )
      await tapLabel('Preferred days: Weekend')
      await settle(300)
      expect(hasLabel('Preferred days: Weekday')).equals(true)
      expect(drop()).greaterThan(10)
      await act(async () => {
        refuse()
      })
      await settle(300)
      expect(hasLabel('Preferred days: Weekend')).equals(true)
      expect(drop()).equals(0)
    } finally {
      back()
    }
  })

  it('fades one thumb into another with Reduce Motion on', async () => {
    const back = preferMotion(true)
    try {
      await toggle({ value: 'weekdays' }, [])
      await settle(50)
      expect(thumb().style.opacity).equals('0')
      expect(drop()).equals(0)
    } finally {
      back()
    }
  })
})
