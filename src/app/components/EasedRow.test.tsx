import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Platform } from 'react-native'

import { asRosterEntry, type RosterEntry } from '../../common/api'
import { userIdOfGumbo } from '../../common/userId'
import { propsOf } from '../../test/fiberProps'
import {
  FRAME_MS,
  type FrameClock,
  installFrameClock,
  runFrames
} from '../../test/frameClock'
import {
  endLeavingDialogs,
  mount,
  preferMotion,
  redraw,
  unmount
} from '../../test/gameFormDom'
import {
  boxOf,
  boxProps,
  contentOf,
  copiesOf,
  layOutRows,
  LINE,
  linesMove,
  moves,
  nameNode,
  strengthOf,
  UNDER
} from '../../test/peopleRows'
import { RowMotion } from './EasedRow'
import { PeopleCard } from './PeopleList'

type Phone = 'ios' | 'android'

const LEAGUE = { level: 'league', role: 'admin' } as const
const someone = (
  id: number,
  shortName: string,
  more: Partial<RosterEntry> = {}
): RosterEntry => ({
  ...asRosterEntry({
    userId: userIdOfGumbo(id),
    shortName,
    jersey: null,
    positions: [],
    isPlayer: false,
    role: 'member',
    section: 'admin',
    staffRoles: [],
    inheritedFrom: null
  }),
  ...more
})
const ruth = someone(1, 'Babe Ruth', { inheritedFrom: LEAGUE })
const guerrero = someone(2, 'Vladimir Guerrero', { inheritedFrom: LEAGUE })
const plain = { ...guerrero, inheritedFrom: null }
const piazza = someone(3, 'Mike Piazza')

const PHOTO = 'https://img.example.test/face'

let clock: FrameClock | undefined
let restores: Array<() => void> = []
afterEach(async () => {
  await unmount()
  clock?.restore()
  clock = undefined
  for (const restore of restores.reverse()) restore()
  restores = []
})

type Opens = (person: RosterEntry) => (() => void) | undefined
const card = (
  people: RosterEntry[],
  onOpen: Opens = () => () => undefined
): React.ReactElement => (
  <PeopleCard people={people} keyOf={person => person.userId} onOpen={onOpen} />
)

/** Draws a card whose frames then run only as a test says. */
async function open(
  people: RosterEntry[],
  {
    phone,
    reduced = false,
    onOpen
  }: { phone?: Phone; reduced?: boolean; onOpen?: Opens } = {}
): Promise<void> {
  restores.push(preferMotion(reduced), layOutRows())
  if (phone != null) {
    const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    Object.defineProperty(Platform, 'OS', { ...os, value: phone })
    restores.push(() => {
      Object.defineProperty(Platform, 'OS', os)
    })
  }
  await mount(card(people, onOpen))
  clock = installFrameClock(performance.now())
}

/** Runs one frame, and draws what it changed. */
async function frame(count = 1): Promise<void> {
  await runFrames(clock!, count * FRAME_MS)
}
/** Longer than anything a row plays. */
const PLAYED = 40

interface Look {
  height: number
  /** How strong what the row shows now is, and the copy over it. */
  live: number
  copy: number | undefined
  copies: number
  words: string
}
function look(box: HTMLElement): Look {
  const copies = copiesOf(box)
  return {
    height: Number.parseFloat(box.style.height),
    live: strengthOf(contentOf(box)),
    copy: copies.length === 0 ? undefined : strengthOf(copies[0]),
    copies: copies.length,
    words: contentOf(box).textContent ?? ''
  }
}
/** How a row looks after each of the next frames. */
async function watch(box: HTMLElement, frames = PLAYED): Promise<Look[]> {
  const seen: Look[] = []
  for (let at = 0; at < frames; at++) {
    await frame()
    seen.push(look(box))
  }
  return seen
}
/** Checks heights that go one way from `from` to `to`, through some between. */
function expectEased(heights: number[], from: number, to: number): void {
  const drawn = heights.filter(height => !Number.isNaN(height))
  const way = Math.sign(to - from)
  drawn.reduce((last, next) => {
    expect((next - last) * way, `${last} to ${next}`).gte(-0.001)
    return next
  }, from)
  expect(
    drawn.some(height => height !== from && height !== to),
    `between ${from} and ${to}: ${drawn.join()}`
  ).equals(true)
  for (const height of drawn)
    expect(height).within(Math.min(from, to) - 0.01, Math.max(from, to) + 0.01)
}

for (const phone of [undefined, 'ios', 'android'] as const)
  describe(`a person’s row on ${phone ?? 'the web'}`, () => {
    it('is two views at rest, with nothing of Reanimated’s made for it', async () => {
      await open([ruth, guerrero], { phone })
      expect(propsOf(RowMotion)).deep.equals([])
      for (const name of ['Babe Ruth', 'Vladimir Guerrero']) {
        const { layout, style } = boxProps(name)
        expect(layout).equals(undefined)
        expect(JSON.stringify(style)).not.includes('height')
        expect(boxOf(name).style.height).equals('')
        expect(boxOf(name).childElementCount).equals(1)
      }
      // The same people again, their pictures signed anew.
      await redraw(card([{ ...ruth }, { ...guerrero }]))
      await frame(PLAYED)
      expect(propsOf(RowMotion)).deep.equals([])
    })

    it('waits three frames under a faint copy, then eases from its old height', async () => {
      await open([ruth, guerrero], { phone })
      const box = boxOf('Vladimir Guerrero')
      await redraw(card([ruth, plain]))
      expect(propsOf(RowMotion)).has.length(1)
      const waiting = [look(box), ...(await watch(box, 2))]
      for (const seen of waiting) {
        expect(seen.words).includes('League admin')
        expect(seen).deep.include({ live: 1, copy: 0.02, copies: 1 })
      }
      const [copy] = copiesOf(box)
      expect(copy.getAttribute('aria-hidden')).equals('true')
      expect(getComputedStyle(copy).position).equals('absolute')
      expect(getComputedStyle(copy).pointerEvents).equals('none')
      expect(copy.hasAttribute('inert')).equals(phone == null)
      // The phones have the copy take the row's place a frame ahead.
      await frame(phone == null ? 1 : 2)
      const changed = look(box)
      expect(changed.words).not.includes('League admin')
      expect(changed).deep.include({ height: UNDER, live: 0.02, copy: 1 })
      expect(copiesOf(box)[0]).equals(copy)
      const played = await watch(box)
      expectEased(
        played.map(({ height }) => height),
        UNDER,
        LINE
      )
      for (const { live, copy: strength } of played) {
        expect(live).gte(0.02)
        if (strength != null) expect(live + strength).gte(0.5)
      }
      expect(played.at(-1)).deep.include({ live: 1, copies: 0 })
      expect(['', 'auto']).includes(box.style.height)
      expect(propsOf(RowMotion)).has.length(1)
      // And back, from a row that has moved before.
      await redraw(card([ruth, guerrero]))
      await frame(phone == null ? 3 : 4)
      expect(look(box)).deep.include({ height: LINE, live: 0.02, copy: 1 })
      expectEased(
        (await watch(box)).map(({ height }) => height),
        LINE,
        UNDER
      )
    })

    it('keeps its views, its focus and its picture through a new look and a new place', async () => {
      const photo = { avatarUrl: PHOTO }
      await open([ruth, { ...guerrero, ...photo }], { phone })
      const box = boxOf('Vladimir Guerrero')
      const button = box.querySelector<HTMLElement>('[role="button"]')!
      const views = [
        box,
        contentOf(box),
        button,
        contentOf(box).querySelector('img')!
      ]
      const now = (): Element[] => [
        box,
        contentOf(box),
        contentOf(box).querySelector('[role="button"]')!,
        contentOf(box).querySelector('img')!
      ]
      button.focus()
      const holds = async (people: RosterEntry[]): Promise<void> => {
        await redraw(card(people))
        for (let at = 0; at < PLAYED; at++) {
          expect(now()).deep.equals(views)
          expect(box.isConnected).equals(true)
          expect(document.activeElement).equals(button)
          await frame()
        }
      }
      await holds([ruth, { ...plain, ...photo }])
      await holds([{ ...plain, ...photo }, ruth])
      await holds([ruth, { ...guerrero, ...photo }])
    })

    it('opens once for a press begun before a read changes it and let go after', async () => {
      let opened = 0
      const opens: Opens = () => () => {
        opened++
      }
      await open([ruth, guerrero], { phone, onOpen: opens })
      const button =
        boxOf('Vladimir Guerrero').querySelector('[role="button"]')!
      const mouse = async (type: string): Promise<void> => {
        await act(async () => {
          button.dispatchEvent(
            new window.MouseEvent(type, {
              bubbles: true,
              cancelable: true,
              button: 0,
              detail: 1
            })
          )
        })
      }
      await mouse('mousedown')
      await redraw(card([ruth, plain], opens))
      await frame(8)
      await mouse('mouseup')
      await mouse('click')
      expect(opened).equals(1)
    })

    it('grows from nothing as its person joins, and eases on when they change', async () => {
      await open([ruth, guerrero], { phone })
      await redraw(card([piazza, ruth, guerrero]))
      const box = boxOf('Mike Piazza')
      expect(look(box).height).lessThan(1)
      expect(look(box).live).equals(0.02)
      expect(moves(['Mike Piazza', 'Babe Ruth'])).deep.equals([false, false])
      expectEased(
        (await watch(box)).map(({ height }) => height),
        0,
        LINE
      )
      await redraw(card([{ ...piazza, inheritedFrom: LEAGUE }, ruth, guerrero]))
      await frame(phone == null ? 3 : 4)
      expect(look(box).height).equals(LINE)
      const played = await watch(box)
      expectEased(
        played.map(({ height }) => height),
        LINE,
        UNDER
      )
      expect(['', 'auto']).includes(box.style.height)
    })

    it('collapses as its person leaves, and grows back from there', async () => {
      await open([ruth, piazza], { phone })
      const box = boxOf('Mike Piazza')
      await redraw(card([ruth]))
      expect(box.getAttribute('aria-hidden')).equals('true')
      await frame(8)
      const { height, live } = look(box)
      expect(height).within(1, LINE - 1)
      await redraw(card([ruth, piazza]))
      expect(boxOf('Mike Piazza')).equals(box)
      await frame()
      // One frame's step of an ease that starts fast.
      expect(look(box).height).closeTo(height, 16)
      expect(look(box).live).gte(live)
      expectEased(
        (await watch(box)).map(each => each.height),
        height - 8,
        LINE
      )
      expect(look(box).live).equals(1)
      await redraw(card([ruth]))
      expectEased(
        (await watch(box)).map(each => each.height),
        LINE,
        0
      )
      expect(box.isConnected).equals(false)
    })

    it('comes back with what is new about its person', async () => {
      await open([ruth, piazza], { phone })
      const box = boxOf('Mike Piazza')
      await redraw(card([ruth]))
      await frame(8)
      const { height } = look(box)
      await redraw(card([ruth, { ...piazza, inheritedFrom: LEAGUE }]))
      expect(look(box).words).includes('League admin')
      // Nothing of the old look is whole by now, to be a copy of.
      expect(look(box).copies).equals(0)
      expectEased(
        (await watch(box)).map(each => each.height),
        height - 8,
        UNDER
      )
      expect(look(box)).deep.include({ live: 1, copies: 0 })
    })

    it('shows only the newest of two reads that come before its turn', async () => {
      await open([ruth, guerrero], { phone })
      const box = boxOf('Vladimir Guerrero')
      const words = new Set<string>()
      const read = async (frames: number): Promise<void> => {
        for (const seen of await watch(box, frames)) {
          words.add(seen.words)
          expect(seen.copies).lte(1)
        }
      }
      await redraw(card([ruth, { ...guerrero, shortName: 'Ty Cobb' }]))
      await read(2)
      await redraw(card([ruth, { ...guerrero, shortName: 'Mike Trout' }]))
      await read(PLAYED)
      expect([...words].some(each => each.includes('Ty Cobb'))).equals(false)
      expect([...words].at(-1)).includes('Mike Trout')
      // One that takes the change back before its turn leaves nothing.
      await redraw(card([ruth, { ...guerrero, shortName: 'Ty Cobb' }]))
      await frame(2)
      await redraw(card([ruth, { ...guerrero, shortName: 'Mike Trout' }]))
      expect(look(box)).deep.include({ copies: 0, live: 1 })
    })

    it('eases on from where it is when a read comes as it plays', async () => {
      await open([ruth, guerrero], { phone })
      const box = boxOf('Vladimir Guerrero')
      await redraw(card([ruth, plain]))
      await frame(6)
      await redraw(card([ruth, guerrero]))
      let last = look(box).height
      for (const seen of await watch(box)) {
        expect(seen.copies).lte(1)
        expect(seen.live).gte(0.02)
        if (Number.isNaN(seen.height)) continue
        expect(Math.abs(seen.height - last), 'one frame’s step').lessThan(7)
        last = seen.height
      }
      expect(last).closeTo(UNDER, 0.6)
      expect(look(box)).deep.include({ copies: 0, live: 1 })
      expect(look(box).words).includes('League admin')
    })

    it('covers its new picture for three frames more as it begins to open', async () => {
      await open([ruth], { phone, onOpen: () => undefined })
      const box = boxOf('Babe Ruth')
      const content = contentOf(box)
      await redraw(card([ruth]))
      await frame(phone == null ? 3 : 4)
      expect(box.querySelector('[role="button"]')).not.equals(null)
      expect(contentOf(box)).equals(content)
      expect(look(box)).deep.include({ live: 0.02, copy: 1 })
      for (const seen of await watch(box, 2))
        expect(seen).deep.include({ live: 0.02, copy: 1 })
      const played = await watch(box)
      expect(played.at(-1)).deep.include({ live: 1, copies: 0 })
      // Changed again while its fades still wait, they come all the same.
      await redraw(card([ruth], () => undefined))
      await frame(phone == null ? 4 : 5)
      await redraw(card([{ ...ruth, shortName: 'Ty Cobb' }], () => undefined))
      const again = await watch(box)
      expect(again.at(-1)).deep.include({ live: 1, copies: 0 })
      expect(again.at(-1)!.words).includes('Ty Cobb')
    })

    it('holds no height with Reduce Motion on, and only fades', async () => {
      await open([ruth, guerrero], { phone, reduced: true })
      const box = boxOf('Vladimir Guerrero')
      await redraw(card([ruth, plain]))
      const played = await watch(box)
      expect(played.map(({ height }) => height)).satisfies((all: number[]) =>
        all.every(Number.isNaN)
      )
      expect(played.some(({ live }) => live > 0.02 && live < 1)).equals(true)
      expect(played.at(-1)).deep.include({ live: 1, copies: 0 })
      // Someone who leaves then goes by Reanimated's own fade.
      await redraw(card([ruth]))
      await frame()
      await endLeavingDialogs()
      expect(() => nameNode('Vladimir Guerrero')).throws()
      await redraw(card([ruth, piazza]))
      // Android is told of the new order a frame ahead of it.
      if (phone === 'android') await frame()
      expect(boxProps('Mike Piazza').entering).not.equals(undefined)
      await frame()
      expect(look(boxOf('Mike Piazza')).copies).equals(0)
      // The phones' own fade, not drawn here, shows the row there.
      if (phone == null)
        expect(boxOf('Mike Piazza').style.visibility).equals('initial')
    })

    it('stands once Reduce Motion is turned on as it moves', async () => {
      await open([ruth, guerrero], { phone })
      const box = boxOf('Vladimir Guerrero')
      await redraw(card([ruth, plain]))
      await frame(6)
      expect(look(box).height).within(LINE, UNDER)
      restores.push(preferMotion(true))
      // A second card asks the setting's new functions, for them all.
      await redraw(
        <>
          {card([ruth, plain])}
          {card([piazza])}
        </>
      )
      await frame(2)
      expect(['', 'auto']).includes(box.style.height)
      await frame(PLAYED)
      expect(look(box)).deep.include({ live: 1, copies: 0 })
    })
  })

describe('rows that change places as one changes its look', () => {
  const after = [plain, ruth]

  it('has the new look and the new order in one render, and slides in no other', async () => {
    for (const phone of [undefined, 'ios', 'android'] as const) {
      await open([ruth, guerrero], { phone })
      const box = boxOf('Vladimir Guerrero')
      const seen: string[] = []
      await redraw(card(after))
      let slid = 0
      for (let at = 0; at < 12; at++) {
        const boxes = [
          ...document.querySelectorAll('[data-testid="person-row"]')
        ]
        const state = `${boxes.indexOf(box)} ${look(box).words.includes('League admin') ? 'old' : 'new'}`
        if (seen.at(-1) !== state) seen.push(state)
        if (moves(['Babe Ruth'])[0]) slid++
        expect(linesMove()).deep.equals(moves(['Babe Ruth']))
        await frame()
      }
      expect(seen, phone).deep.equals(['1 old', '0 new'])
      expect(slid, phone).greaterThan(0)
      await redraw(card([...after]))
      expect(moves(['Babe Ruth', 'Vladimir Guerrero'])).deep.equals([
        false,
        false
      ])
      await unmount()
      clock?.restore()
      for (const restore of restores.reverse()) restore()
      restores = []
    }
  })

  it('waits for no copy where a read only changes places', async () => {
    await open([ruth, guerrero])
    await redraw(card([guerrero, ruth]))
    expect(moves(['Babe Ruth', 'Vladimir Guerrero'])).deep.equals([true, true])
    expect(copiesOf(boxOf('Babe Ruth'))).deep.equals([])
    expect(propsOf(RowMotion)).deep.equals([])
  })

  it('tells Android of a fade to a new place a frame before it, with Reduce Motion on', async () => {
    await open([ruth, guerrero], { phone: 'android', reduced: true })
    const first = (): string | null =>
      document.querySelector('[data-testid="person-row"]')!.textContent
    const was = first()
    await redraw(card([guerrero, ruth]))
    expect(first()).equals(was)
    expect(moves(['Babe Ruth', 'Vladimir Guerrero'])).deep.equals([true, true])
    await frame()
    expect(first()).not.equals(was)
    expect(moves(['Babe Ruth', 'Vladimir Guerrero'])).deep.equals([true, true])
    await redraw(card([{ ...guerrero }, ruth]))
    expect(moves(['Babe Ruth', 'Vladimir Guerrero'])).deep.equals([
      false,
      false
    ])
  })
})
