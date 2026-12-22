import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Pressable, Text, View } from 'react-native'

import { mount, preferMotion, settle, unmount } from '../../test/gameFormDom'
import { onPhone } from '../../test/revealDom'
import { ActionRow } from './ActionRow'
import { DateRangePicker } from './DateRangePicker'
import {
  CarriedFade,
  GoesWhole,
  Moved,
  MoveScope,
  nextFrame,
  useErrorLine
} from './Moved'
import { MOVE_FADE_MS } from './presenceMotion'
import { Reveal } from './Reveal'

describe('what moves with a page', () => {
  let undo: Array<() => void> = []
  afterEach(async () => {
    await unmount()
    for (const one of undo.reverse()) one()
    undo = []
  })
  const find = (id: string): HTMLElement =>
    document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!

  it('forgets a fade that has ended, so a card that leaves never plays it again', async () => {
    await mount(
      <MoveScope arrangement="">
        <View testID="faded" />
        <View testID="fading" />
      </MoveScope>
    )
    for (const id of ['faded', 'fading'])
      find(id).style.animationName = 'FadeIn'
    find('faded').dispatchEvent(
      new window.Event('animationend', { bubbles: true })
    )
    expect(find('faded').style.animationName).equals('')
    expect(find('fading').style.animationName).equals('FadeIn')
  })

  it('takes what it holds away as it stands, playing no exit in it', async () => {
    undo.push(preferMotion(true))
    let show: (held: boolean) => void = () => undefined
    function Page({ whole }: { whole: boolean }): React.ReactElement {
      const [held, setHeld] = React.useState(true)
      show = setHeld
      const lines = (
        <Reveal testID="line">
          <Text>One line</Text>
        </Reveal>
      )
      return (
        <View testID="page">
          {held && (
            <View testID="holder">
              {whole ? <GoesWhole>{lines}</GoesWhole> : lines}
            </View>
          )}
        </View>
      )
    }
    for (const whole of [false, true]) {
      await mount(<Page whole={whole} />)
      const holder = find('holder')
      const line = find('line')
      await act(async () => {
        show(false)
      })
      expect(holder.isConnected).equals(false)
      // Its own exit empties the line, for a copy that fades on its own.
      expect(line.textContent === 'One line', `whole: ${whole}`).equals(false)
      expect(holder.contains(line)).equals(!whole)
      if (whole) expect(holder.textContent).equals('One line')
      await unmount()
    }
  })

  it('keeps an error line while what went with it fades, only with Reduce Motion on', async () => {
    let say: (error: string) => void = () => undefined
    function Line(): React.ReactElement {
      const [error, setError] = React.useState('')
      say = setError
      return <Text testID="line">{useErrorLine(error)}</Text>
    }
    const told = async (error: string): Promise<string | null> => {
      await act(async () => {
        say(error)
      })
      return find('line').textContent
    }
    for (const reduced of [true, false]) {
      undo.push(preferMotion(reduced))
      await mount(<Line />)
      expect(await told('Refused')).equals('Refused')
      expect(await told('')).equals(reduced ? 'Refused' : '')
      // Another one meanwhile takes its place at once, and stays.
      expect(await told('Refused again')).equals('Refused again')
      await settle(420)
      expect(find('line').textContent).equals('Refused again')
      await told('')
      await settle(420)
      expect(find('line').textContent).equals('')
      await unmount()
    }
  })

  it('leaves what it holds alone on the phones', async () => {
    undo.push(onPhone())
    await mount(
      <GoesWhole>
        <View testID="inside" />
      </GoesWhole>
    )
    const inside = find('inside')
    const box = inside.parentElement!
    await unmount()
    expect(box.firstElementChild).equals(inside)
  })

  it('waits for the next frame on the web, and not at all on the phones', async () => {
    const ran: string[] = []
    nextFrame(() => ran.push('web'))
    expect(ran).deep.equals([])
    await settle(60)
    expect(ran).deep.equals(['web'])
    undo.push(onPhone())
    nextFrame(() => ran.push('phone'))
    expect(ran).deep.equals(['web', 'phone'])
  })

  it('goes on from how much of a view shows when it moves again as it fades', async () => {
    undo.push(preferMotion(true))
    let place = 0
    HTMLElement.prototype.getBoundingClientRect = () =>
      new window.DOMRect(0, place, 300, 40)
    undo.push(() => {
      Reflect.deleteProperty(HTMLElement.prototype, 'getBoundingClientRect')
    })
    let draw: (arrangement: string) => void = () => undefined
    function Page(): React.ReactElement {
      const [arrangement, set] = React.useState('')
      draw = set
      return (
        <MoveScope arrangement={arrangement}>
          <Moved>
            <View testID="moved" />
          </Moved>
        </MoveScope>
      )
    }
    await mount(<Page />)
    const moved = find('moved').parentElement!
    const change = async (arrangement: string, to: number): Promise<void> => {
      const before = place
      let reads = 0
      HTMLElement.prototype.getBoundingClientRect = () =>
        new window.DOMRect(0, reads++ === 0 ? before : to, 300, 40)
      await act(async () => {
        draw(arrangement)
      })
      place = to
    }
    await change('a', 100)
    const first = moved.style.animationName
    expect(first).includes('REA-LAYOUT')
    expect(moved.style.animationDelay).equals('0s')
    // A quarter of it still shows.
    moved.style.opacity = '0.25'
    await change('b', 200)
    expect(moved.style.animationName).not.equals(first)
    expect(moved.style.animationDelay).equals(`${-0.75 * MOVE_FADE_MS * 0.2}ms`)
    // A change that leaves it where it is leaves its fade alone.
    const second = moved.style.animationName
    moved.style.animationDelay = '0s'
    await change('c', 200)
    expect([moved.style.animationName, moved.style.animationDelay]).deep.equals(
      [second, '0s']
    )
  })

  it('keeps old words where they stood in what holds them as the same change moves it', async () => {
    undo.push(preferMotion(false))
    // What holds the words stands 50 px further down each time it is read.
    let top = 0
    HTMLElement.prototype.getBoundingClientRect = () =>
      new window.DOMRect(0, (top += 50), 300, 20)
    undo.push(() => {
      Reflect.deleteProperty(HTMLElement.prototype, 'getBoundingClientRect')
    })
    const parent = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'offsetParent'
    )!
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
      configurable: true,
      get(this: HTMLElement) {
        return this.parentElement
      }
    })
    undo.push(() => {
      Object.defineProperty(HTMLElement.prototype, 'offsetParent', parent)
    })
    for (const view of [
      (after: boolean) => (
        <ActionRow fades title={after ? 'Mar 29' : 'Mar 15'} />
      ),
      (after: boolean) => (
        <DateRangePicker
          singleDay={after}
          onChoose={() => undefined}
          onCancel={() => undefined}
        />
      ),
      (after: boolean) => (
        <CarriedFade id={String(after)}>
          <Text>{String(after)}</Text>
        </CarriedFade>
      )
    ]) {
      let change: () => void = () => undefined
      function Holder(): React.ReactElement {
        const [after, setAfter] = React.useState(false)
        change = () => {
          setAfter(true)
        }
        return view(after)
      }
      await mount(<Holder />)
      await act(async () => {
        change()
      })
      const copies = [
        ...document.querySelectorAll<HTMLElement & { isDummy?: boolean }>(
          '[aria-hidden="true"]'
        )
      ].filter(node => node.isDummy === true)
      expect(copies.map(node => node.style.top)).deep.equals(['0px'])
      await unmount()
    }
  })

  describe('words in a card', () => {
    /** Where every view on the page is laid out. */
    let place = 0
    let pressed: string[] = []
    /** What waits for a card that fades out to be out of sight. */
    let waiting: Map<object, () => void>
    let draw: (words: string, arrangement: string) => void

    function Page({ anchor }: { anchor?: 'end' }): React.ReactElement {
      const [[words, arrangement], set] = React.useState(['one', ''])
      draw = (next, around) => {
        set([next, around])
      }
      return (
        <MoveScope arrangement={arrangement}>
          <Moved>
            <CarriedFade id={words} anchor={anchor}>
              <Pressable
                testID={words}
                onPress={() => {
                  pressed.push(words)
                }}
              >
                <Text>{words}</Text>
              </Pressable>
            </CarriedFade>
          </Moved>
        </MoveScope>
      )
    }

    async function open(reduced = true, anchor?: 'end'): Promise<void> {
      place = 0
      pressed = []
      holdWaits()
      HTMLElement.prototype.getBoundingClientRect = () =>
        new window.DOMRect(0, place, 300, 40)
      undo.push(() => {
        Reflect.deleteProperty(HTMLElement.prototype, 'getBoundingClientRect')
      })
      undo.push(preferMotion(reduced))
      await mount(<Page anchor={anchor} />)
    }

    /** Keeps each wait until the card is hidden until `hide`. */
    function holdWaits(): void {
      const waits = (waiting = new Map<object, () => void>())
      const { setTimeout: start, clearTimeout: stop } = globalThis
      globalThis.setTimeout = ((
        then: () => void,
        delay?: number,
        ...rest: unknown[]
      ) => {
        if (delay !== MOVE_FADE_MS * 0.4)
          return (start as (...all: unknown[]) => unknown)(then, delay, ...rest)
        const key = {}
        waits.set(key, then)
        return key
      }) as typeof setTimeout
      globalThis.clearTimeout = ((key: NodeJS.Timeout | undefined) => {
        if (key == null || !waits.delete(key)) stop(key)
      }) as typeof clearTimeout
      undo.push(() => {
        globalThis.setTimeout = start
        globalThis.clearTimeout = stop
      })
    }

    /** The card that moves is out of sight. */
    async function hide(): Promise<void> {
      const due = [...waiting.values()]
      expect(due).length(1)
      waiting.clear()
      await act(async () => {
        due[0]()
      })
    }

    /** New words, in a change that puts the card `to`, or leaves it. */
    async function change(
      words: string,
      arrangement: string,
      to = place
    ): Promise<void> {
      await act(async () => {
        draw(words, arrangement)
        // Laid out anew only once the change is drawn.
        const before = place
        let reads = 0
        HTMLElement.prototype.getBoundingClientRect = () =>
          new window.DOMRect(0, reads++ === 0 ? before : to, 300, 40)
      })
      place = to
    }

    /** The words that can be seen, as far as their own styles say. */
    const seen = (): string[] =>
      [...document.querySelectorAll<HTMLElement>('[dir="auto"]')]
        .filter(node => {
          for (
            let at: HTMLElement | null = node;
            at != null;
            at = at.parentElement
          )
            if (getComputedStyle(at).opacity === '0') return false
          return true
        })
        .map(node => node.textContent!)
    const fadesAlone = (words: string): boolean => {
      for (
        let at: HTMLElement | null = find(words);
        at != null;
        at = at.parentElement
      )
        if (at.style.animationName === 'FadeIn') return true
      return false
    }

    it('stay the old ones until the card that moves can’t be seen, the new pressed at once', async () => {
      await open()
      await change('two', 'a', 100)
      expect(seen()).deep.equals(['one'])
      expect(find('one').closest('[aria-hidden="true"]')).not.equals(null)
      expect(find('two').closest('[aria-hidden="true"]')).equals(null)
      await act(async () => {
        find('two').click()
      })
      expect(pressed).deep.equals(['two'])
      expect(seen()).deep.equals(['one'])
      await hide()
      expect(seen()).deep.equals(['two'])
      expect(find('one')).equals(null)
      expect(fadesAlone('two')).equals(false)
    })

    it('fade on their own in a card that stays, and with motion on', async () => {
      for (const reduced of [true, false]) {
        await open(reduced)
        await change('two', 'a', reduced ? 0 : 100)
        await settle(40)
        expect(seen()).includes('two')
        expect(fadesAlone('two')).equals(true)
        // So do words that change with nothing else on the page.
        await settle(300)
        await change('three', 'a')
        await settle(40)
        expect(fadesAlone('three')).equals(true)
        await unmount()
      }
    })

    it('are the latest once the card is out of sight, whatever changes meanwhile', async () => {
      await open()
      await change('two', 'a', 100)
      // Another change that leaves the card where it is going.
      await change('three', 'b')
      expect(seen()).deep.equals(['one'])
      await change('four', 'b')
      expect(seen()).deep.equals(['one'])
      await hide()
      expect(seen()).deep.equals(['four'])
    })

    it('wait for the card’s new move when it moves again', async () => {
      await open()
      await change('two', 'a', 100)
      const [first] = waiting.keys()
      await change('three', 'b', 200)
      // The first move's wait gives way to the second's.
      expect(waiting.has(first)).equals(false)
      expect(seen()).deep.equals(['one'])
      await hide()
      expect(seen()).deep.equals(['three'])
    })

    it('fade on their own when they change again as the card comes back in', async () => {
      await open()
      await change('two', 'a', 100)
      await hide()
      await change('three', 'b')
      await settle(40)
      expect(seen()).includes('three')
      expect(fadesAlone('three')).equals(true)
    })

    it('leave with a page that goes as its card moves', async () => {
      await open()
      await change('two', 'a', 100)
      expect(waiting.size).equals(1)
      await unmount()
      expect(waiting.size).equals(0)
      expect(find('one')).equals(null)
      expect(find('two')).equals(null)
    })

    it('stand at the end of their row', async () => {
      await open(true, 'end')
      await change('two', 'a', 100)
      const box = getComputedStyle(find('one').closest('[aria-hidden="true"]')!)
      expect([box.position, box.right, box.left]).deep.equals([
        'absolute',
        '0px',
        'auto'
      ])
    })

    it('fade on their own on the phones', async () => {
      undo.push(onPhone())
      await open()
      await change('two', 'a', 100)
      expect(seen()).includes('two')
      expect(find('two').closest('[aria-hidden="true"]')).equals(null)
    })
  })
})
