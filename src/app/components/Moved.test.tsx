/* eslint-disable @typescript-eslint/unbound-method -- Retain accessibility functions for restoration. */
import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { AccessibilityInfo, Pressable, Text, View } from 'react-native'

import { copyOf, type FadingCopyState } from '../../test/fadingCopy'
import { propsOf } from '../../test/fiberProps'
import { mount, preferMotion, settle, unmount } from '../../test/gameFormDom'
import { onPhone } from '../../test/revealDom'
import { ActionRow } from './ActionRow'
import { DateRangePicker } from './DateRangePicker'
import { InPlaceFade } from './InPlaceFade'
import {
  CarriedFade,
  Moved,
  MoveScope,
  nextFrame,
  useCarriedWords,
  useErrorLine,
  useMoved
} from './Moved'
import {
  CROSS_FADE_MS,
  MOVE_FADE,
  MOVE_FADE_MS,
  PHONE_CROSS_FADE
} from './presenceMotion'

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

  it('changes a card’s words at once on a phone, whose views have no style to read', async () => {
    undo.push(onPhone())
    let say: (words: string) => void = () => undefined
    function Card(): React.ReactElement {
      const [words, setWords] = React.useState('one')
      say = setWords
      const box = React.useRef<React.ComponentRef<typeof View>>(
        Object.create(null)
      )
      return <Text testID="words">{useCarriedWords(words, box)}</Text>
    }
    undo.push(preferMotion(false))
    await mount(<Card />)
    expect(find('words').textContent).equals('one')
    await act(async () => {
      say('two')
    })
    expect(find('words').textContent).equals('two')
  })

  it('keeps an error line while what went with it fades, only with Reduce Motion on', async () => {
    let say: (error: string) => void = () => undefined
    function Line(): React.ReactElement {
      const [error, setError] = React.useState('')
      say = setError
      return <Text testID="line">{useErrorLine(error, true)}</Text>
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

  it('never keeps why a load failed, over what the next load brings', async () => {
    undo.push(preferMotion(true))
    let say: (error: string, loaded: boolean) => void = () => undefined
    function Line(): React.ReactElement {
      const [[error, loaded], set] = React.useState(['', false])
      say = (...next) => {
        set(next)
      }
      return <Text testID="line">{useErrorLine(error, loaded)}</Text>
    }
    await mount(<Line />)
    const told = async (error: string, loaded: boolean): Promise<string> => {
      await act(async () => {
        say(error, loaded)
      })
      return find('line').textContent!
    }
    expect(await told('Could not load', false)).equals('Could not load')
    expect(await told('', false)).equals('')
    expect(await told('', true)).equals('')
    // One the page drew stays, but not through a load of the page anew.
    expect(await told('Refused', true)).equals('Refused')
    expect(await told('', true)).equals('Refused')
    expect(await told('', false)).equals('')
    expect(await told('', true)).equals('')
  })

  /** Draws what `inside` holds in a scope, whose arrangement `change` sets. */
  async function openScope(
    inside: React.ReactElement
  ): Promise<(arrangement: string) => Promise<void>> {
    let draw: (arrangement: string) => void = () => undefined
    function Page(): React.ReactElement {
      const [arrangement, set] = React.useState('')
      draw = set
      return <MoveScope arrangement={arrangement}>{inside}</MoveScope>
    }
    await mount(<Page />)
    return async arrangement => {
      await act(async () => {
        draw(arrangement)
      })
    }
  }

  it('draws what may move for a change of the page only with Reduce Motion on, and only then looks for fades', async () => {
    for (const reduced of [true, false]) {
      undo.push(preferMotion(reduced))
      let draws = 0
      const Probe = (): React.ReactElement => {
        draws++
        return <View testID="probe" />
      }
      const Holder = (): React.ReactElement => {
        useMoved()
        return <Probe />
      }
      const change = await openScope(
        <>
          <Holder />
          <CarriedFade id="words">
            <Text>words</Text>
          </CarriedFade>
        </>
      )
      const page = find('probe').parentElement! as unknown as {
        querySelectorAll: (selector: string) => unknown
      }
      let looks = 0
      const look = page.querySelectorAll.bind(page)
      page.querySelectorAll = (selector: string) => {
        looks++
        return look(selector)
      }
      const drawn = draws
      const [words] = propsOf(InPlaceFade)
      await change('a')
      expect(draws > drawn, `reduced: ${reduced}`).equals(reduced)
      expect(propsOf(InPlaceFade)[0] !== words).equals(reduced)
      expect(looks).equals(reduced ? 1 : 0)
      await unmount()
    }
  })

  it('takes Reduce Motion turned on or off for no change of the page', async () => {
    const { isReduceMotionEnabled, addEventListener } = AccessibilityInfo
    let hear: (reduced: boolean) => void = () => undefined
    AccessibilityInfo.isReduceMotionEnabled = async () => false
    AccessibilityInfo.addEventListener = ((_: string, handler: typeof hear) => {
      hear = handler
      return { remove: () => undefined }
    }) as typeof addEventListener
    undo.push(() => {
      AccessibilityInfo.isReduceMotionEnabled = isReduceMotionEnabled
      AccessibilityInfo.addEventListener = addEventListener
    })
    const seen: unknown[] = []
    function Probe(): null {
      seen.push(useMoved())
      return null
    }
    const change = await openScope(<Probe />)
    await change('a')
    for (const reduced of [true, false])
      await act(async () => {
        hear(reduced)
      })
    expect(seen.length).greaterThan(2)
    expect(new Set(seen)).deep.equals(new Set([undefined]))
    await act(async () => {
      hear(true)
    })
    await change('b')
    expect(seen.at(-1)).equals(MOVE_FADE)
  })

  it('takes the move back from a list nothing else draws again once it has faded, on the phones', async () => {
    undo.push(onPhone())
    let draws = 0
    const seen: unknown[] = []
    const List = React.memo(function List(): React.ReactElement {
      draws++
      const layout = useMoved()
      seen.push(layout)
      return <View testID="list" />
    })
    undo.push(preferMotion(true))
    let change = await openScope(<List />)
    await change('a')
    expect(seen.at(-1)).equals(PHONE_CROSS_FADE)
    // Not while it may still fade; a change meanwhile has its own whole time.
    await settle(120)
    expect(seen.at(-1)).equals(PHONE_CROSS_FADE)
    await change('b')
    await settle(120)
    expect(seen.at(-1)).equals(PHONE_CROSS_FADE)
    await settle(160)
    expect(seen.at(-1)).equals(undefined)
    // Once, and never for one that has gone or moves with motion on.
    const drawn = draws
    await settle(260)
    expect(draws).equals(drawn)
    await change('c')
    expect(seen.at(-1)).equals(PHONE_CROSS_FADE)
    const last = draws
    await unmount()
    await settle(260)
    expect(draws).equals(last)
    undo.push(preferMotion(false))
    change = await openScope(<List />)
    const still = draws
    await change('d')
    await settle(260)
    expect(draws).equals(still)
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

  describe('a move on a page slow to draw', () => {
    /** A move as the browser holds it, whose clock only a test turns. */
    class FakeMove {
      currentTime = 0
      playState = 'running'
      effect: { getTiming: () => { duration: number; delay: number } }

      constructor(duration = MOVE_FADE_MS, delay = 0) {
        this.effect = { getTiming: () => ({ duration, delay }) }
      }

      pause(): void {
        this.playState = 'paused'
      }

      play(): void {
        this.playState = 'running'
      }
    }

    let frames: FrameRequestCallback[]
    let started: number

    /** Changes a page as `moves` start on it, its frames then `draw`n by hand. */
    async function open(moves: FakeMove[]): Promise<void> {
      undo.push(preferMotion(true))
      const change = await openScope(<View testID="inside" />)
      const page = find('inside').parentElement!
      page.getAnimations = () => moves as unknown as Animation[]
      const { requestAnimationFrame: ask } = globalThis
      frames = []
      globalThis.requestAnimationFrame = callback => frames.push(callback)
      undo.push(() => {
        globalThis.requestAnimationFrame = ask
      })
      started = performance.now()
      await change('a')
    }
    /** Draws the frame `ms` after the change. */
    const draw = (ms: number): void => {
      for (const callback of frames.splice(0)) callback(started + ms)
    }

    it('starts as it is first drawn, and plays a short step a frame until it is out of sight', async () => {
      const move = new FakeMove()
      await open([move])
      expect(move.playState).equals('paused')
      const played: number[] = []
      for (const ms of [200, 300, 310, 400]) {
        draw(ms)
        played.push(move.currentTime)
        expect(move.playState).equals('paused')
      }
      expect(played).deep.equals([0, 24, 34, 58])
      draw(500)
      expect([move.currentTime, move.playState]).deep.equals([82, 'running'])
      // The clock has it now: no frame is asked for.
      expect(frames).length(0)
    })

    it('goes by the clock on a page drawn at its full rate', async () => {
      const move = new FakeMove()
      await open([move])
      for (const frame of [1, 2, 3, 4, 5]) draw(frame * 16)
      expect([move.currentTime, move.playState]).deep.equals([64, 'running'])
    })

    it('counts what an earlier move had faded already', async () => {
      const move = new FakeMove(MOVE_FADE_MS, -48)
      await open([move])
      draw(100)
      expect(move.playState).equals('paused')
      draw(200)
      expect([move.currentTime, move.playState]).deep.equals([24, 'running'])
    })

    it('lets be what is no such move, and one cut short', async () => {
      const fade = new FakeMove(160)
      // What an earlier change started: held by it, or past its fade out.
      const held = new FakeMove()
      held.pause()
      const gone = new FakeMove()
      gone.currentTime = 100
      const cross = new FakeMove(CROSS_FADE_MS)
      await open([fade, held, gone, cross])
      expect([fade, held, gone, cross].map(move => move.playState)).deep.equals(
        ['running', 'paused', 'running', 'running']
      )
      expect(frames).length(0)
      await unmount()
      const move = new FakeMove()
      await open([move])
      move.playState = 'idle'
      draw(100)
      expect(move.currentTime).equals(0)
      expect(frames).length(0)
    })

    it('is over before Reanimated takes its keyframes away, however slow the page', async () => {
      const removal = await removalOf()
      for (const gap of [8, 16, 50, 100, 200, 300, 350, 500, 639, 640, 1000]) {
        const move = new FakeMove()
        await open([move])
        let now = 0
        while (move.playState === 'paused') draw((now += gap))
        expect(now + MOVE_FADE_MS - move.currentTime, `${gap} ms a frame`).most(
          removal
        )
        await unmount()
      }
    })

    /** How long after a change Reanimated takes a real move's keyframes away. */
    async function removalOf(): Promise<number> {
      undo.push(preferMotion(true))
      let place = 0
      HTMLElement.prototype.getBoundingClientRect = () =>
        new window.DOMRect(0, (place += 50), 300, 40)
      undo.push(() => {
        Reflect.deleteProperty(HTMLElement.prototype, 'getBoundingClientRect')
      })
      const change = await openScope(
        <Moved>
          <View testID="moved" />
        </Moved>
      )
      const waits: Array<{ then: () => void; delay: number }> = []
      const { setTimeout: start } = globalThis
      globalThis.setTimeout = ((then: () => void, delay = 0) => {
        waits.push({ then, delay })
        return start(() => undefined, 0)
      }) as unknown as typeof setTimeout
      try {
        await change('a')
      } finally {
        globalThis.setTimeout = start
      }
      const name = find('moved').parentElement!.style.animationName
      expect(name).includes('REA-LAYOUT')
      const held = (): boolean =>
        [...document.styleSheets].some(sheet =>
          [...sheet.cssRules].some(rule => rule.cssText.includes(name))
        )
      expect(held()).equals(true)
      const taking = waits.find(({ then }) => {
        then()
        return !held()
      })
      await unmount()
      return taking!.delay
    }
  })

  it('keeps old words in what holds them, however the same change moves it', async () => {
    undo.push(preferMotion(false))
    for (const [view, before, now] of [
      [
        (after: boolean) => (
          <ActionRow fades title={after ? 'Mar 29' : 'Mar 15'} />
        ),
        'Mar 15',
        'Mar 29'
      ],
      [
        (after: boolean) => (
          <DateRangePicker
            singleDay={after}
            onChoose={() => undefined}
            onCancel={() => undefined}
          />
        ),
        'Choose the first day',
        'Choose the day'
      ],
      [
        (after: boolean) => (
          <CarriedFade id={String(after)}>
            <Text>{String(after)}</Text>
          </CarriedFade>
        ),
        'false',
        'true'
      ]
    ] as const) {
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
      const copy = (words: string): FadingCopyState =>
        copyOf(
          [...document.querySelectorAll('*')].find(
            node => node.children.length === 0 && node.textContent === words
          )!
        )
      const old = copy(before)
      expect(old.leaving).equals(true)
      expect(old.view.style.top).equals('0px')
      expect(old.view.parentElement).equals(copy(now).view.parentElement)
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

    function Page({
      anchor
    }: {
      anchor?: 'end' | 'topEnd'
    }): React.ReactElement {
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

    async function open(
      reduced = true,
      anchor?: 'end' | 'topEnd'
    ): Promise<void> {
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

    /** The card's move is held, still fading out, until `go`. */
    function hold(): { go: (playState?: string) => void } {
      const move = { playState: 'paused' }
      const proto = HTMLElement.prototype
      proto.getAnimations = function (this: HTMLElement, options) {
        // The page's own look finds none to pace.
        return options == null && this.style.animationName !== ''
          ? [move as unknown as Animation]
          : []
      }
      const undoIt = (): void => {
        Reflect.deleteProperty(proto, 'getAnimations')
      }
      undo.push(undoIt)
      return {
        go: playState => {
          if (playState == null) undoIt()
          else move.playState = playState
        }
      }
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
    /** Whether the words just drawn are only starting to fade in. */
    const fadesAlone = (words: string): boolean =>
      copyOf(find(words)).opacity < 0.5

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

    it('keep Tab and its keys from the old ones, which would still be pressed', async () => {
      await open()
      expect(find('one').closest('[inert]')).equals(null)
      await change('two', 'a', 100)
      // What is `inert` a browser gives no focus, and so no key.
      const old = find('one').closest('[inert]')
      expect(old).not.equals(null)
      expect(old!.contains(find('two'))).equals(false)
      expect(find('two').closest('[inert]')).equals(null)
      await hide()
      expect(find('two').closest('[inert]')).equals(null)
    })

    it('stay the old ones while the card still fades out on a page slow to draw, and always go', async () => {
      // It plays on; or its move is cut short or taken away, in a tab that
      // draws no frame.
      for (const end of ['running', undefined]) {
        const { go } = hold()
        await open()
        const { requestAnimationFrame: ask } = globalThis
        const frames: FrameRequestCallback[] = []
        globalThis.requestAnimationFrame = frame => frames.push(frame)
        await change('two', 'a', 100)
        await hide()
        await settle(60)
        expect(seen()).deep.equals(['one'])
        go(end)
        await settle(60)
        expect(seen()).deep.equals(['two'])
        expect(find('one')).equals(null)
        globalThis.requestAnimationFrame = ask
        frames.forEach(ask)
        await unmount()
      }
    })

    it('look no more once their page has gone', async () => {
      hold()
      await open()
      await change('two', 'a', 100)
      await hide()
      await unmount()
      let looks = 0
      HTMLElement.prototype.getAnimations = () => {
        looks++
        return []
      }
      await settle(60)
      expect(looks).equals(0)
    })

    it('fade on their own in a card that stays, and with motion on', async () => {
      for (const reduced of [true, false]) {
        await open(reduced)
        await change('two', 'a', reduced ? 0 : 100)
        expect(fadesAlone('two')).equals(true)
        await settle(40)
        expect(seen()).includes('two')
        // So do words that change with nothing else on the page.
        await settle(300)
        expect(copyOf(find('two')).opacity).equals(1)
        await change('three', 'a')
        expect(fadesAlone('three')).equals(true)
        expect(copyOf(find('two')).leaving).equals(true)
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
      expect(fadesAlone('three')).equals(true)
      await settle(40)
      expect(seen()).includes('three')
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
      for (const anchor of ['end', 'topEnd'] as const) {
        await open(true, anchor)
        await change('two', 'a', 100)
        const box = getComputedStyle(
          find('one').closest('[aria-hidden="true"]')!
        )
        expect([box.position, box.right, box.left]).deep.equals([
          'absolute',
          '0px',
          'auto'
        ])
        await unmount()
      }
    })

    it('keep the old ones’ width to the fraction, so they never wrap as they go', async () => {
      await open(true, 'end')
      // The words' own copy, the view that carries it, and the box of both.
      const box = copyOf(find('one')).view.parentElement!.parentElement!
        .parentElement!
      box.style.width = '44.16px'
      await act(async () => {
        // A browser reports it to the pixel.
        ;(
          box as HTMLElement & {
            __reactLayoutHandler?: (event: unknown) => void
          }
        ).__reactLayoutHandler!({ nativeEvent: { layout: { width: 44 } } })
      })
      await change('two', 'a', 100)
      const old = find('one').closest<HTMLElement>('[inert]')!
      expect(old.style.width).equals('44.16px')
    })

    it('fade on their own on the phones', async () => {
      undo.push(onPhone())
      await open()
      await change('two', 'a', 100)
      expect(fadesAlone('two')).equals(true)
      expect(copyOf(find('one')).leaving).equals(true)
      expect(find('two').closest('[aria-hidden="true"]')).equals(null)
      await settle(40)
      expect(seen()).includes('two')
    })
  })
})
