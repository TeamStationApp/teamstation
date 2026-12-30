import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useLayoutEffect } from 'react'
import { Platform } from 'react-native'

import { asRosterEntry, type RosterEntry } from '../../common/api'
import { userIdOfGumbo } from '../../common/userId'
import { propsOf, stateOf } from '../../test/fiberProps'
import {
  FRAME_MS,
  type FrameClock,
  installFrameClock,
  runFrames
} from '../../test/frameClock'
import { mount, preferMotion, redraw, unmount } from '../../test/gameFormDom'
import {
  boxOf,
  boxProps,
  contentOf,
  copiesOf,
  DIVIDER,
  drawnAt,
  layOutRows,
  LINE,
  linesMove,
  moves,
  strengthOf,
  UNDER
} from '../../test/peopleRows'
import { fakeWindowSize } from '../../test/windowSize'
import { ContentEase, type EaseContent } from './contentEase'
import { EasedRow, RowMotion } from './EasedRow'
import { leastHeightOn } from './Expanding'
import { PeopleCard, PersonRow } from './PeopleList'
import { SIZE_MOTION } from './presenceMotion'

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
/** Him again, under an id no team made here has. */
const piazza70 = someone(170, 'Mike Piazza')
const teamOf = (count: number): RosterEntry[] =>
  Array.from({ length: count }, (_, at) => someone(at + 1, `Player ${at}`))

const PHOTO = 'https://img.example.test/face'

let clock: FrameClock | undefined
let restores: Array<() => void> = []
async function closeCard(): Promise<void> {
  await unmount()
  clock?.restore()
  clock = undefined
  for (const restore of restores.reverse()) restore()
  restores = []
}
afterEach(closeCard)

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
    onOpen,
    cardTop
  }: { phone?: Phone; onOpen?: Opens; cardTop?: number } = {}
): Promise<void> {
  restores.push(
    preferMotion(false),
    fakeWindowSize(),
    layOutRows(undefined, cardTop)
  )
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

/** Runs frames, and draws what each changed before the next. */
async function frame(count = 1): Promise<void> {
  for (let at = 0; at < count; at++) await runFrames(clock!, FRAME_MS)
}
/**
 * Frames until a row takes its new look: 3 for the copy's picture and, on the
 * phones, two to hear that the copy is in the row's place.
 */
const waitOn = (phone: Phone | undefined): number => (phone == null ? 3 : 5)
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
    height: drawnAt(box),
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
      // The phones have the copy take the row's place ahead of that.
      await frame(waitOn(phone) - 2)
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
      expect(getComputedStyle(contentOf(box)).position).not.equals('absolute')
      expect(propsOf(RowMotion)).has.length(1)
      // And back, from a row that has moved before.
      await redraw(card([ruth, guerrero]))
      await frame(waitOn(phone))
      expect(look(box)).deep.include({ height: LINE, live: 0.02, copy: 1 })
      expectEased(
        (await watch(box)).map(({ height }) => height),
        LINE,
        UNDER
      )
    })

    if (phone != null)
      it('is given no height until it eases', async () => {
        await open([ruth, guerrero], { phone })
        const box = boxOf('Vladimir Guerrero')
        await redraw(card([ruth, plain]))
        // One rounded to a pixel, given in the frame before the new look,
        // moved everything below the row before anything else moved.
        for (let at = 0; at < waitOn(phone); at++) {
          await frame()
          expect(['', 'auto'], `frame ${at}`).includes(box.style.height)
          expect(drawnAt(box)).equals(UNDER)
        }
        await frame(2)
        expect(Number.parseFloat(box.style.height)).lessThan(UNDER)
      })

    if (phone != null)
      it('takes its new look only once its copy is drawn in its place, however late', async () => {
        await open([ruth, guerrero], { phone })
        const box = boxOf('Vladimir Guerrero')
        await redraw(card([ruth, plain]))
        await frame(2)
        // The thread that draws is held up from the render that has the copy
        // take the row's place.
        const late: FrameRequestCallback[] = []
        const request = globalThis.requestAnimationFrame
        globalThis.requestAnimationFrame = callback =>
          copiesOf(box)[0].style.opacity === '1'
            ? late.push(callback)
            : request(callback)
        await frame(6)
        globalThis.requestAnimationFrame = request
        expect(late).has.length.gte(1)
        expect(contentOf(box).textContent).includes('League admin')
        expect(drawnAt(box)).equals(UNDER)
        for (const callback of late) request(callback)
        await frame(2)
        expect(contentOf(box).textContent).not.includes('League admin')
        const played = await watch(box)
        expect(played[0].height).within(LINE + 0.01, UNDER)
        expect(played.at(-1)).deep.include({ copies: 0, live: 1, height: LINE })
      })

    it('is drawn again by no render while its height still eases', async () => {
      await open([ruth, guerrero], { phone })
      const box = boxOf('Vladimir Guerrero')
      await redraw(card([ruth, plain]))
      await frame(waitOn(phone))
      const [copy] = copiesOf(box)
      const seen = await watch(box, 11)
      // Its copy is gone from sight by now, and its height is still on its way.
      expect(seen.at(-1)!.copy).equals(0)
      expect(copy.isConnected).equals(true)
      expect(seen.at(-1)!.height).within(LINE + 0.01, UNDER - 0.01)
      expect((await watch(box, 12)).at(-1)).deep.include({
        copies: 0,
        live: 1,
        height: LINE
      })
    })

    it('makes a new copy for a read that comes after its old one has faded', async () => {
      await open([ruth, guerrero], { phone })
      const box = boxOf('Vladimir Guerrero')
      await redraw(card([ruth, plain]))
      const faded = await watch(box, waitOn(phone) + 11)
      expect(faded.at(-1)).deep.include({ copy: 0, copies: 1 })
      await redraw(card([ruth, { ...plain, shortName: 'Ty Cobb' }]))
      const waits = look(box)
      expect(waits.copies).equals(1)
      expect(copiesOf(box)[0].textContent).not.includes('League admin')
      await frame(waitOn(phone))
      expect(look(box)).deep.include({ copies: 1, copy: 1, live: 0.02 })
      expect((await watch(box)).at(-1)).deep.include({
        copies: 0,
        live: 1,
        height: LINE
      })
    })

    it('gives the row its place back when its change is taken back in its last frame', async () => {
      await open([ruth, guerrero], { phone })
      const box = boxOf('Vladimir Guerrero')
      await redraw(card([ruth, plain]))
      await frame(phone == null ? 2 : 3)
      await redraw(card([ruth, guerrero]))
      for (const seen of [look(box), ...(await watch(box))]) {
        expect(seen.height).equals(UNDER)
        expect(seen.words).includes('League admin')
        expect(seen.live + (seen.copy ?? 0)).gte(0.5)
      }
      expect(look(box)).deep.include({ copies: 0, live: 1 })
      expect(getComputedStyle(contentOf(box)).position).not.equals('absolute')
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
      await frame(waitOn(phone))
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

    it('crosses at once for a read that comes in the render of its turn', async () => {
      await open([ruth, guerrero], { phone })
      await redraw(card([ruth, plain]))
      await frame(waitOn(phone) - 1)
      // One render for both, so Babe Ruth's row has waited under no copy.
      await act(async () => {
        await frame()
        await redraw(card([{ ...ruth, shortName: 'Ty Cobb' }, plain]))
      })
      const box = boxOf('Ty Cobb')
      expect(look(box)).deep.include({ live: 0.02, copy: 1, copies: 1 })
      expect(copiesOf(box)[0].textContent).includes('Babe Ruth')
      expect((await watch(box)).at(-1)).deep.include({ live: 1, copies: 0 })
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
      await frame(waitOn(phone))
      expect(box.querySelector('[role="button"]')).not.equals(null)
      expect(contentOf(box)).equals(content)
      expect(look(box)).deep.include({ live: 0.02, copy: 1 })
      for (const seen of await watch(box, 2))
        expect(seen).deep.include({ live: 0.02, copy: 1 })
      const played = await watch(box)
      expect(played.at(-1)).deep.include({ live: 1, copies: 0 })
      // Changed again while its fades still wait, they come all the same.
      await redraw(card([ruth], () => undefined))
      await frame(waitOn(phone) + 1)
      await redraw(card([{ ...ruth, shortName: 'Ty Cobb' }], () => undefined))
      const again = await watch(box)
      expect(again.at(-1)).deep.include({ live: 1, copies: 0 })
      expect(again.at(-1)!.words).includes('Ty Cobb')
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
      // On the phones it stays given until it is over.
      if (phone != null) await frame(PLAYED)
      await redraw(card([...after]))
      expect(moves(['Babe Ruth', 'Vladimir Guerrero'])).deep.equals([
        false,
        false
      ])
      await closeCard()
    }
  })

  /** A team with its last person first, and then as it was. */
  const bothWays = (team: RosterEntry[]): RosterEntry[][] => [
    [team.at(-1)!, ...team.slice(0, -1)],
    team
  ]
  const placeOf = (name: string): { top: number; bottom: number } => {
    const { top, height } = boxOf(name).getBoundingClientRect()
    return { top, bottom: top + height }
  }

  for (const phone of [undefined, 'ios'] as const)
    it(`slides only what can be seen to on ${phone ?? 'the web'}`, async () => {
      // The page is scrolled by eight rows, each with the line above it.
      const team = teamOf(26)
      const names = team.map(person => person.shortName)
      await open(team, { phone, cardTop: -8 * (LINE + DIVIDER) })
      // An eighth of the window counts as in sight on either side of it. Five
      // people at the top never come that near, nor five at the end.
      const near = window.innerHeight / 8
      expect(placeOf('Player 5').bottom).lessThan(-near)
      expect(placeOf('Player 6').bottom).within(-near, 0)
      expect(placeOf('Player 19').top).within(
        window.innerHeight,
        window.innerHeight + near
      )
      expect(placeOf('Player 20').top).greaterThan(window.innerHeight + near)
      for (const next of bothWays(team)) {
        await redraw(card(next))
        const move = moves(names)
        // Who can be seen, who comes or goes a place at the edge, and who
        // passes from one end of the card to the other.
        expect(names.filter((_, at) => move[at])).deep.equals([
          ...names.slice(5, 20),
          'Player 25'
        ])
        const lines = linesMove()
        expect(lines).has.length(25)
        expect(lines.flatMap((line, at) => (line ? [at + 1] : []))).deep.equals(
          Array.from({ length: 13 }, (_, at) => at + 7)
        )
      }
    })

  const far = { ...plain, userId: userIdOfGumbo(99) }
  const badged = { ...far, inheritedFrom: LEAGUE }
  for (const phone of [undefined, 'ios', 'android'] as const) {
    it(`changes a row above the window at once on ${phone ?? 'the web'}, and eases only its height`, async () => {
      const over = (first: RosterEntry): RosterEntry[] => [first, ...teamOf(25)]
      await open(over(far), { phone, cardTop: -8 * (LINE + DIVIDER) })
      const box = boxOf('Vladimir Guerrero')
      expect(placeOf('Vladimir Guerrero').bottom).lessThan(
        -window.innerHeight / 8
      )
      // A change that keeps its height makes nothing of Reanimated's for it.
      await redraw(card(over({ ...far, shortName: 'Vladimir Guerrero Jr.' })))
      expect(look(box)).deep.include({ live: 1, copies: 0, height: LINE })
      expect(look(box).words).includes('Guerrero Jr.')
      expect(propsOf(RowMotion)).deep.equals([])
      await redraw(card(over(badged)))
      expect(look(box)).deep.include({ live: 1, copies: 0 })
      expect(look(box).words).includes('League admin')
      const played = await watch(box)
      expectEased(
        played.map(({ height }) => height),
        LINE,
        UNDER
      )
      for (const seen of played)
        expect(seen).deep.include({ live: 1, copies: 0 })
      expect(propsOf(RowMotion)).has.length(1)
      // And one that has eased before does the same.
      await redraw(card(over(far)))
      expect(look(box)).deep.include({ live: 1, copies: 0 })
      expect((await watch(box)).at(-1)!.height).equals(LINE)
    })

    it(`eases nothing below the window on ${phone ?? 'the web'}`, async () => {
      const team = teamOf(25)
      const more = Array.from({ length: 5 }, (_, at) =>
        someone(at + 50, `Joiner ${at}`)
      )
      await open([...team, far], { phone })
      expect(placeOf('Vladimir Guerrero').top).greaterThan(
        window.innerHeight * 1.125
      )
      const rows = (): number =>
        document.querySelectorAll('[data-testid="person-row"]').length
      await redraw(card([...team, badged, ...more]))
      expect(look(boxOf('Vladimir Guerrero')).height).equals(UNDER)
      for (const { shortName } of more)
        expect(look(boxOf(shortName))).deep.include({ live: 1, height: LINE })
      expect(rows()).equals(31)
      await redraw(card(team))
      expect(rows()).equals(25)
      expect(linesMove()).has.length(24)
      expect(propsOf(RowMotion)).deep.equals([])
      // At the top, where it can be seen, one comes and goes as ever.
      await redraw(card([far, ...team]))
      expect(look(boxOf('Vladimir Guerrero')).height).lessThan(LINE)
      await frame(PLAYED)
      await redraw(card(team))
      expect(rows()).equals(26)
      await frame(PLAYED)
      expect(rows()).equals(25)
    })
  }

  it('shows what is around a card in a browser no height but the old one and the ease', async () => {
    const seen: number[] = []
    function Around({ people }: { people: RosterEntry[] }): React.ReactElement {
      // As a `Reveal` does: it reads heights once what is in it is drawn.
      useLayoutEffect(() => {
        seen.push(drawnAt(boxOf('Vladimir Guerrero')))
      })
      return card(people)
    }
    await open([], { cardTop: -8 * (LINE + DIVIDER) })
    await redraw(<Around people={[far, ...teamOf(25)]} />)
    await redraw(<Around people={[badged, ...teamOf(25)]} />)
    expect(seen).deep.equals([LINE, LINE])
    await frame(PLAYED)
    expect(drawnAt(boxOf('Vladimir Guerrero'))).equals(UNDER)
  })

  for (const phone of [undefined, 'ios', 'android'] as const)
    it(`gives the slide one end to go to as a row comes from out of sight on ${phone ?? 'the web'}`, async () => {
      const last = { ...guerrero, userId: userIdOfGumbo(99) }
      const own = { ...last, inheritedFrom: null }
      await open([...teamOf(25), last], { phone })
      const box = boxOf('Vladimir Guerrero')
      // To the top with no badge, and back to the end with one, now that
      // something has animated him or not.
      for (const [people, from, to] of [
        [[own, ...teamOf(25)], UNDER, LINE],
        [[...teamOf(25), last], LINE, UNDER]
      ] as const) {
        await redraw(card([...people]))
        const heights = [
          look(box).height,
          ...(await watch(box)).map(({ height }) => height)
        ]
        expect(heights.at(-1)).equals(to)
        const between = heights.filter(
          height => height !== from && height !== to
        )
        // At the top he is in sight, and eases as he leaves.
        if (phone == null || from === LINE) expect(between).not.deep.equals([])
        else expect(between).deep.equals([])
      }
    })

  it('draws a row once for a read that left it as it was, though others change and move', async () => {
    for (const phone of [undefined, 'ios', 'android'] as const) {
      await open([ruth, guerrero, piazza], { phone })
      // Each read makes every person anew, and comes with its own `onOpen`.
      const fresh = (...people: RosterEntry[]): RosterEntry[] =>
        people.map(person => ({ ...person }))
      // Drawn again, a row is given props anew.
      const drawn = (): unknown =>
        propsOf<{ person: RosterEntry }>(PersonRow).find(
          ({ person }) => person.shortName === 'Mike Piazza'
        )
      for (const people of [
        [ruth, plain, piazza],
        [guerrero, ruth, piazza]
      ]) {
        await redraw(card(fresh(...people)))
        const once = drawn()
        for (let at = 0; at < waitOn(phone) + PLAYED; at++) {
          await frame()
          expect(drawn() === once, `${phone ?? 'web'}, frame ${at}`).equals(
            true
          )
        }
      }
      await closeCard()
    }
  })

  it('opens whom the newest read says from a row it did not draw again', async () => {
    await open([ruth, guerrero])
    const opened: string[] = []
    await redraw(
      card([ruth, guerrero], ({ shortName }) => () => {
        opened.push(shortName)
      })
    )
    await act(async () => {
      boxOf('Babe Ruth').querySelector<HTMLElement>('[role="button"]')!.click()
    })
    expect(opened).deep.equals(['Babe Ruth'])
  })

  it('waits for no copy where a read only changes places', async () => {
    await open([ruth, guerrero])
    await redraw(card([guerrero, ruth]))
    expect(moves(['Babe Ruth', 'Vladimir Guerrero'])).deep.equals([true, true])
    expect(copiesOf(boxOf('Babe Ruth'))).deep.equals([])
    expect(propsOf(RowMotion)).deep.equals([])
  })
})

describe('a card read again on a phone', () => {
  const rows = (): number =>
    document.querySelectorAll('[data-testid="person-row"]').length

  for (const phone of ['ios', 'android'] as const) {
    it(`tells the pinned head once of each change of a row’s height on ${phone}`, async () => {
      let told: Array<[change: number, ms: number]> = []
      const hear: EaseContent = (change, ms) => {
        told.push([change, ms])
        return undefined
      }
      const under = (people: RosterEntry[]): React.ReactElement => (
        <ContentEase.Provider value={hear}>{card(people)}</ContentEase.Provider>
      )
      await open([], { phone })
      await redraw(under([ruth, guerrero]))
      await frame(PLAYED)
      told = []
      const least = leastHeightOn(phone)
      for (const [people, change] of [
        [[ruth, plain], LINE - UNDER],
        [[ruth, plain, piazza], LINE - least],
        [[ruth, plain], least - LINE],
        [[ruth, { ...plain, shortName: 'Ty Cobb' }], undefined]
      ] as const) {
        await redraw(under([...people]))
        await frame(waitOn(phone) + PLAYED)
        expect(told).deep.equals(
          change == null ? [] : [[change, SIZE_MOTION.duration]]
        )
        told = []
      }
    })

    it(`tells it the change though a height just given reads back late on ${phone}`, async () => {
      const told: number[] = []
      const under = (people: RosterEntry[]): React.ReactElement => (
        <ContentEase.Provider
          value={change => {
            told.push(change)
            return undefined
          }}
        >
          {card(people)}
        </ContentEase.Provider>
      )
      await open([], { phone })
      await redraw(under([ruth, guerrero]))
      const renamed = { ...guerrero, shortName: 'Vladimir Guerrero Jr.' }
      await redraw(under([ruth, renamed]))
      await frame(waitOn(phone) + PLAYED)
      // The row's height, the first value it made.
      const height = stateOf<{ value: unknown }>(
        RowMotion,
        held =>
          (held as { _isReanimatedSharedValue?: true } | null)
            ?._isReanimatedSharedValue === true
      )
      const own = Object.getOwnPropertyDescriptor(height, 'value')!
      let before: { value: unknown } | undefined
      Object.defineProperty(height, 'value', {
        configurable: true,
        get: () => (before == null ? own.get!.call(height) : before.value),
        set: (next: unknown) => {
          before ??= { value: own.get!.call(height) }
          queueMicrotask(() => {
            before = undefined
          })
          own.set!.call(height, next)
        }
      })
      told.length = 0
      await redraw(under([ruth, plain]))
      await frame(waitOn(phone) + PLAYED)
      expect(told).deep.equals([LINE - UNDER])
    })

    it(`gives a row that changes in a later read its own wait on ${phone}`, async () => {
      await open([ruth, guerrero], { phone })
      await redraw(card([ruth, plain]))
      await frame(3)
      // This copy has the row's place by now; the next has not been drawn.
      expect(look(boxOf('Vladimir Guerrero'))).deep.include({ copy: 1 })
      const box = boxOf('Babe Ruth')
      await redraw(card([{ ...ruth, shortName: 'Ty Cobb' }, plain]))
      expect(look(box)).deep.include({ live: 1, copy: 0.02 })
      for (const seen of await watch(box, 2))
        expect(seen).deep.include({ live: 1, copy: 0.02 })
      await frame(waitOn(phone) - 2)
      expect(look(box)).deep.include({ live: 0.02, copy: 1 })
      expect(look(box).words).includes('Ty Cobb')
      expect((await watch(box)).at(-1)).deep.include({ live: 1, copies: 0 })
    })

    it(`keeps no set height once a change is taken back as another fades on ${phone}`, async () => {
      const named = (shortName: string): RosterEntry[] => [
        ruth,
        { ...plain, shortName }
      ]
      await open(named('Ty Cobb'), { phone })
      const box = boxOf('Ty Cobb')
      await redraw(card(named('Mike Trout')))
      await frame(waitOn(phone) + 1)
      await redraw(card(named('Ken Griffey')))
      await frame(4)
      expect(Number.parseFloat(box.style.height)).equals(LINE)
      await redraw(card(named('Mike Trout')))
      expect((await watch(box)).at(-1)).deep.include({ live: 1, copies: 0 })
      expect(['', 'auto']).includes(box.style.height)
    })
  }

  it('does not bring back who has gone as Android draws the old order', async () => {
    await open([ruth, guerrero, piazza], { phone: 'android' })
    const shows = (): boolean =>
      document.body.textContent?.includes('Mike Piazza') === true
    await redraw(card([ruth, guerrero]))
    await frame(12)
    expect(shows()).equals(true)
    await redraw(card([plain, ruth]))
    let gone = false
    for (let at = 0; at < PLAYED; at++) {
      await frame()
      if (gone) expect(shows(), `frame ${at}`).equals(false)
      gone ||= !shows()
    }
    expect(gone).equals(true)
    expect(rows()).equals(2)
  })

  it('grows in who joins though another read comes as Android draws the old order', async () => {
    await open([ruth, guerrero], { phone: 'android' })
    await redraw(card([guerrero, ruth, piazza]))
    await redraw(card([{ ...guerrero }, { ...ruth }, { ...piazza }]))
    await frame()
    const box = boxOf('Mike Piazza')
    expect(look(box).height).lessThan(LINE / 2)
    expectEased(
      (await watch(box)).map(({ height }) => height),
      0,
      LINE
    )
  })

  it('reads every height of a browser page before it writes one', async () => {
    const above = Array.from({ length: 6 }, (_, at) => ({
      ...someone(at + 60, `Above ${at} Encarnacion`),
      inheritedFrom: LEAGUE
    }))
    const team = (first: RosterEntry[]): RosterEntry[] => [
      ...first,
      ...teamOf(25)
    ]
    await open(team(above), { cardTop: -12 * (UNDER + DIVIDER) })
    const boxes = above.map(({ shortName }) => boxOf(shortName))
    const heights = (): string => boxes.map(box => box.style.height).join(' ')
    const seen = new Set<string>()
    // What a row asks first for its height; `layOutRows` puts it back.
    const proto = window.HTMLElement.prototype
    const parent = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
    Object.defineProperty(proto, 'offsetParent', {
      configurable: true,
      get(this: HTMLElement) {
        seen.add(heights())
        return parent.get!.call(this) as Element | null
      }
    })
    await redraw(
      card(team(above.map(person => ({ ...person, inheritedFrom: null }))))
    )
    Object.defineProperty(proto, 'offsetParent', parent)
    // As the render asks, and once that is drawn: never with some of them written.
    for (const stood of seen)
      expect(new Set(stood.split(' ')).size, stood).equals(1)
    expect(seen.size).within(1, 2)
  })

  for (const phone of [undefined, 'ios', 'android'] as const) {
    it(`grows in only who can be seen of many that join under a row in sight on ${phone ?? 'the web'}`, async () => {
      const more = Array.from({ length: 60 }, (_, at) =>
        someone(at + 50, `Joiner ${at}`)
      )
      const rows = (): number =>
        document.querySelectorAll('[data-testid="person-row"]').length
      const fits = Math.ceil((window.innerHeight * 1.125) / LINE)
      await open(teamOf(3), { phone })
      await redraw(card([...teamOf(3), ...more]))
      expect(propsOf(RowMotion)).has.length.within(5, fits)
      const grown = rows()
      expect(grown).lessThanOrEqual(fits + 1)
      await frame(12)
      expect(rows()).equals(grown)
      await frame(PLAYED)
      expect(rows()).equals(63)
      expect(propsOf(RowMotion)).has.length.at.most(fits)
      for (const { shortName } of more)
        expect(look(boxOf(shortName)).height, shortName).equals(LINE)
      await closeCard()
    })

    it(`grows in no more of them though the card is drawn again on ${phone ?? 'the web'}`, async () => {
      const more = Array.from({ length: 60 }, (_, at) =>
        someone(at + 50, `Joiner ${at}`)
      )
      const fits = Math.ceil((window.innerHeight * 1.125) / LINE)
      const [first, ...others] = teamOf(3)
      const long = teamOf(25)
      const reads: Array<[string, RosterEntry[], RosterEntry[], number]> = [
        // Somebody in sight leaves, and is gone before the others have grown.
        ['leaves', [first, ...others], [first, others[0], ...more], -1],
        // Somebody below the window does, and is gone at once.
        [
          'below',
          long,
          [...long.slice(0, 3), ...more, ...long.slice(3, -1)],
          -1
        ],
        // What holds the card is drawn again.
        ...[0, 1, 4, 10].map(
          (at): [string, RosterEntry[], RosterEntry[], number] => [
            `again at ${at}`,
            teamOf(3),
            [...teamOf(3), ...more],
            at
          ]
        )
      ]
      for (const [name, before, after, again] of reads) {
        await open(before, { phone })
        await redraw(card(after))
        if (again >= 0) {
          await frame(again)
          await redraw(card(after))
        }
        await frame(PLAYED * 2)
        expect(propsOf(RowMotion).length, name).lessThanOrEqual(fits + 1)
        expect(
          document.querySelectorAll('[data-testid="person-row"]').length,
          name
        ).equals(after.length)
        await closeCard()
      }
    })

    it(`grows in who joins in sight as somebody comes up from far below on ${phone ?? 'the web'}`, async () => {
      const team = teamOf(25)
      const [last, rest] = [team.at(-1)!, team.slice(0, -1)]
      const other = someone(70, 'Ty Cobb')
      const reads = [
        [last, rest[0], piazza70, ...rest.slice(1)],
        [other, last, rest[0], piazza70, ...rest.slice(1)]
      ]
      for (const read of reads) {
        await open(team, { phone })
        await redraw(card(read))
        // Android draws the old order once more first.
        if (phone === 'android') await frame()
        let before = drawnAt(boxOf('Mike Piazza'))
        expect(before).lessThan(LINE / 2)
        for (const { height } of await watch(boxOf('Mike Piazza'))) {
          if (Number.isNaN(height)) continue
          expect(height - before).lessThan(LINE / 2)
          before = height
        }
        expect(before).equals(LINE)
        await closeCard()
      }
    })

    it(`grows in who joins in sight down a card whose first row was its tallest on ${phone ?? 'the web'}`, async () => {
      const more = Array.from({ length: 40 }, (_, at) =>
        someone(at + 80, `Joiner ${at}`)
      )
      await open([guerrero], {
        phone,
        cardTop: 600 - UNDER - 40 * (LINE + DIVIDER)
      })
      await redraw(card([guerrero, ...more]))
      await frame(PLAYED * 2)
      // All stand by then, past what the last change had play.
      await redraw(card([guerrero, ...more, piazza70]))
      expect(drawnAt(boxOf('Mike Piazza'))).lessThan(LINE / 2)
      await frame(PLAYED)
      expect(look(boxOf('Mike Piazza')).height).equals(LINE)
    })

    it(`grows in who is back as their going ends, while another row waits on ${phone ?? 'the web'}`, async () => {
      const back = [guerrero, ruth, piazza]
      for (let at = 8; at < 20; at++) {
        await open(back, { phone })
        await redraw(card([guerrero, ruth]))
        await frame(at)
        await redraw(card([plain, ruth, piazza]))
        let before = 0
        for (let next = 0; next < PLAYED; next++) {
          // Going or standing, his row is the one box with his name.
          const box = [
            ...document.querySelectorAll<HTMLElement>(
              '[data-testid="person-row"]'
            )
          ].find(row => row.textContent?.includes('Mike Piazza') === true)
          const height = box == null ? 0 : drawnAt(box)
          expect(height - before, `back at ${at}, frame ${next}`).lessThan(
            LINE / 2
          )
          before = height
          await frame()
        }
        expect(before).equals(LINE)
        await closeCard()
      }
    })

    it(`goes on from the strength of a row still coming as it changes on ${phone ?? 'the web'}`, async () => {
      await open([ruth, guerrero], { phone })
      await redraw(card([ruth, guerrero, piazza]))
      await frame(4)
      const box = boxOf('Mike Piazza')
      await redraw(
        card([ruth, guerrero, { ...piazza, shortName: 'Mike Piazza Jr.' }])
      )
      let before: number | undefined
      for (let at = 0; at < PLAYED; at++) {
        const { live, copy } = look(box)
        const strength = Math.max(live, copy ?? 0)
        if (before != null)
          expect(strength - before, `frame ${at}`).lessThan(0.3)
        before = strength
        await frame()
      }
      expect(look(box)).deep.include({ live: 1, copies: 0 })
    })
  }

  it('eases no height below a browser’s window though two rows in sight change places', async () => {
    const low = Array.from({ length: 6 }, (_, at) => ({
      ...someone(at + 60, `Below ${at}`),
      inheritedFrom: LEAGUE
    }))
    const [first, second, ...others] = teamOf(25)
    await open([first, second, ...others, ...low])
    await redraw(
      card([
        second,
        first,
        ...others,
        ...low.map(person => ({ ...person, inheritedFrom: null }))
      ])
    )
    expect(propsOf(RowMotion)).deep.equals([])
    for (const { shortName } of low)
      expect(look(boxOf(shortName)).height, shortName).equals(LINE)
  })

  for (const phone of ['ios', 'android'] as const)
    it(`stands again on its content though it left as its copy took its place on ${phone}`, async () => {
      for (let leaves = 1; leaves < 8; leaves++)
        for (const back of [1, 6, 10])
          for (const person of [guerrero, plain]) {
            const name = `left at ${leaves}, back after ${back}`
            await open([ruth, guerrero], { phone })
            await redraw(card([ruth, plain]))
            await frame(leaves)
            await redraw(card([ruth]))
            await frame(back)
            await redraw(card([ruth, person]))
            await frame(PLAYED)
            const box = boxOf('Vladimir Guerrero')
            expect(contentOf(box).style.position, name).not.equals('absolute')
            expect(look(box), name).deep.include({
              live: 1,
              copies: 0,
              height: person === plain ? LINE : UNDER
            })
            await closeCard()
          }
    })

  it('gives a row that changes as Android draws the old order a wait of its own', async () => {
    for (let at = 3; at < 9; at++) {
      await open([ruth, guerrero, piazza], { phone: 'android' })
      await redraw(card([plain, ruth, piazza]))
      await frame(at)
      const renamed = { ...piazza, shortName: 'Mike Piazza Jr.' }
      await redraw(card([plain, ruth, renamed]))
      const box = boxOf('Mike Piazza')
      for (let next = 0; next < 3; next++) {
        expect(
          look(box).words.includes('Piazza Jr.'),
          `read at ${at}, frame ${next}`
        ).equals(false)
        await frame()
      }
      await frame(PLAYED)
      expect(look(box).words).includes('Piazza Jr.')
      expect(boxOf('Vladimir Guerrero').textContent).not.includes('League')
      await closeCard()
    }
  })

  for (const phone of ['ios', 'android'] as const)
    it(`keeps a copy in its row's place as an older ease ends on ${phone}`, async () => {
      for (let at = 10; at < 20; at++) {
        await open([ruth, guerrero], { phone })
        await redraw(card([ruth, plain]))
        const box = boxOf('Vladimir Guerrero')
        await frame(at)
        await redraw(card([ruth, guerrero]))
        let place = ''
        for (let next = 0; next < 12; next++) {
          const isNew = contentOf(box).textContent?.includes('League admin')
          if (isNew === true) break
          place = contentOf(box).style.position
          await frame()
        }
        expect(place, `read at ${at}`).equals('absolute')
        await frame(PLAYED)
        expect(look(box)).deep.include({ live: 1, copies: 0, height: UNDER })
        await closeCard()
      }
    })

  for (const phone of ['ios', 'android'] as const)
    it(`leaves rows their slide though another render comes as it starts on ${phone}`, async () => {
      // Reanimated holds a row where it was until its slide starts, on another
      // thread: a render that took the slide away first left the row there.
      const slide = (): number =>
        propsOf<{ layout?: unknown }>(EasedRow).filter(
          ({ layout }) => layout != null
        ).length
      await open([ruth, piazza, guerrero], { phone })
      await redraw(card([guerrero, ruth, piazza]))
      await frame(2)
      expect(
        propsOf<{ person: RosterEntry }>(PersonRow)[0].person.shortName
      ).equals('Vladimir Guerrero')
      expect(slide()).equals(3)
      const again = (): React.ReactElement =>
        card([{ ...guerrero }, { ...ruth }, { ...piazza }])
      await redraw(again())
      expect(slide()).equals(3)
      // Once it is over no row has one that its next change of height would start.
      await frame(PLAYED)
      await redraw(again())
      expect(slide()).equals(0)
    })

  it('leaves nothing of who came and went while Android drew the old order', async () => {
    await open([ruth, guerrero], { phone: 'android' })
    await redraw(card([guerrero, ruth, piazza]))
    await redraw(card([guerrero, ruth]))
    await frame(PLAYED)
    expect(rows()).equals(2)
    expect(linesMove()).has.length(1)
  })
})
