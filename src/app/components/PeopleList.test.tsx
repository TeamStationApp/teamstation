import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React from 'react'
import { View, type ViewStyle } from 'react-native'
import { LayoutAnimationConfig } from 'react-native-reanimated'

import {
  asRosterEntry,
  type RosterEntry,
  type TeamStationClient
} from '../../common/api'
import { userIdOfGumbo } from '../../common/userId'
import { nativeProp } from '../../test/assessmentUiHarness'
import { leaves, standingText } from '../../test/fadingCopy'
import { propsAbove, propsOf } from '../../test/fiberProps'
import {
  endLeavingDialogs,
  find,
  layOutAll,
  mount,
  preferMotion,
  press,
  redraw,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { moverOf, moves, nameNode, revealOf } from '../../test/peopleRows'
import { LevelPeopleTab } from '../screens/LevelPeopleTab'
import { getTheme } from '../theme/ThemeContext'
import { PeopleList, PersonRow } from './PeopleList'
import { Reveal, type RevealProps } from './Reveal'

const BADGE = '[data-testid="settings-pill-badge"]'

afterEach(async () => {
  await unmount()
})

describe('a people list’s empty section', function () {
  it('offers its add as the blue Add Game pill under the header, with no card', async function () {
    let pressed = 0
    await mount(
      <PeopleList
        people={[]}
        kept={['staff']}
        adds={{
          staff: {
            label: 'Add Staff',
            accessibilityLabel: 'Add Staff to Demo Playoffs',
            onPress: () => {
              pressed += 1
            }
          }
        }}
      />
    )
    expect(text()).includes('Add Staff')
    const add = find('Add Staff to Demo Playoffs')!
    expect(add.closest('[data-testid="people-add-staff"]')).not.equals(null)
    expect(nativeProp<string>(add, 'color')).equals(getTheme().scoreActionColor)
    await press('Add Staff to Demo Playoffs')
    expect(pressed).equals(1)
  })

  it('draws nothing under an empty kept section with no add', async function () {
    await mount(<PeopleList people={[]} kept={['spectator']} />)
    expect(
      document.querySelector('[data-testid="people-add-spectator"]')
    ).equals(null)
  })
})

describe('where a person’s badge stands', function () {
  type Person = React.ComponentProps<typeof PersonRow>['person']
  const row = async (person: Partial<Person>): Promise<Element> => {
    await mount(
      <PersonRow
        person={{
          userId: userIdOfGumbo(1),
          shortName: 'Babe Ruth',
          section: 'admin',
          staffRoles: [],
          isHeadCoach: false,
          positions: [],
          avatarUrl: null,
          jersey: null,
          inheritedFrom: { level: 'league', role: 'admin' },
          ...person
        }}
      />
    )
    return document.querySelector(BADGE)!
  }
  /** Whether the badge shares a wrapping box with the name. */
  const wraps = (badge: Element): boolean =>
    getComputedStyle(badge.parentElement!).flexWrap === 'wrap'

  it('may go under the name when nothing else is there', async function () {
    for (const affiliations of [undefined, '']) {
      const badge = await row({ affiliations })
      expect(badge.textContent).equals('League admin')
      expect(wraps(badge), String(affiliations)).equals(true)
      await unmount()
    }
  })

  it('stands straight in the row beside an affiliation line or roles', async function () {
    const lines: Array<[Partial<Person>, string]> = [
      [{ affiliations: 'Guardian of Mookie' }, 'Guardian of Mookie'],
      [{ staffRoles: ['scorekeeper'] }, 'Scorekeeper']
    ]
    for (const [person, line] of lines) {
      const badge = await row(person)
      expect(wraps(badge), line).equals(false)
      const holder = badge.parentElement!
      expect(holder.querySelector('[data-testid="emblem"]'), line).not.equals(
        null
      )
      expect(text()).includes(line)
      await unmount()
    }
  })
})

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

/** Long enough for every fade and ease of a row to be over. */
const PLAYED_MS = 700

describe('a people list read again while it shows', function () {
  let restore: (() => void) | undefined
  afterEach(() => {
    restore?.()
    restore = undefined
  })

  type Opens = React.ComponentProps<typeof PeopleList>['onOpen']
  const list = (people: RosterEntry[], onOpen?: Opens): React.ReactElement => (
    <PeopleList people={people} onOpen={onOpen} />
  )
  /** The list drawn for the first time, with motion on or off. */
  async function open(
    people: RosterEntry[],
    { reduced = false, onOpen }: { reduced?: boolean; onOpen?: Opens } = {}
  ): Promise<void> {
    restore = preferMotion(reduced)
    await mount(list(people, onOpen))
  }
  /** The elements drawn that read exactly `words`, in a leaving copy or not. */
  const drawn = (words: string): Element[] =>
    [...document.querySelectorAll('[dir="auto"]')].filter(
      node => node.textContent === words
    )

  it('draws the first people standing, whether motion is on or off', async function () {
    for (const reduced of [false, true]) {
      await open([someone(1, 'Babe Ruth'), someone(2, 'Ty Cobb')], { reduced })
      for (const name of ['Babe Ruth', 'Ty Cobb']) {
        expect(revealOf(name).appear, name).equals(false)
        expect(revealOf(name).resizes, name).equals(true)
        expect(moverOf(name) == null, name).equals(reduced)
      }
      expect(moves(['Babe Ruth', 'Ty Cobb'])).deep.equals([false, false])
      await unmount()
      restore?.()
    }
  })

  it('crosses to a row’s new badge, name, number or second line, the old one out of reach', async function () {
    const ruth = someone(1, 'Babe Ruth', { avatarUrl: null })
    const changes: Array<
      [Partial<RosterEntry>, Partial<RosterEntry>, string, string]
    > = [
      [{ inheritedFrom: LEAGUE }, {}, 'League admin', ''],
      [{}, { shortName: 'Ty Cobb' }, 'Babe Ruth', 'Ty Cobb'],
      [{ jersey: '3' }, { jersey: ' 7 ' }, '#3', '#7'],
      [
        { section: 'staff', staffRoles: ['coach'] },
        { section: 'staff', staffRoles: ['scorekeeper'] },
        'Coach',
        'Scorekeeper'
      ],
      [
        { affiliations: 'Guardian of Mookie' },
        { affiliations: 'Guardian of Aaron' },
        'Guardian of Mookie',
        'Guardian of Aaron'
      ]
    ]
    for (const [before, after, old, next] of changes) {
      await open([{ ...ruth, ...before }])
      await redraw(list([{ ...ruth, ...after }]))
      const going = [...document.querySelectorAll('*')].filter(
        node => node.childElementCount === 0 && node.textContent === old
      )
      expect(going, `${old}, leaving`).not.deep.equals([])
      for (const node of going) {
        expect(leaves(node), old).equals(true)
        const copy = node.closest<HTMLElement>('[aria-hidden="true"]')!
        expect(getComputedStyle(copy).pointerEvents, old).equals('none')
      }
      expect(standingText(), next).includes(next)
      expect(standingText(), old).not.includes(old)
      await settle(PLAYED_MS)
      expect(text(), `${old}, gone`).not.includes(old)
      await unmount()
      restore?.()
    }
  })

  it('draws nothing new for the same people, nor for a picture’s new address', async function () {
    const people = (address: string): RosterEntry[] => [
      someone(1, 'Babe Ruth', {
        avatarUrl: `https://img.example.test/${address}`
      }),
      someone(2, 'Ty Cobb')
    ]
    await open(people('a'))
    const before = ['Babe Ruth', 'Ty Cobb'].map(nameNode)
    await redraw(list(people('b')))
    expect(['Babe Ruth', 'Ty Cobb'].map(nameNode)).deep.equals(before)
    expect(drawn('Babe Ruth')).has.length(1)
    expect(drawn('Ty Cobb')).has.length(1)
    // A picture where there was none does fade in, with its row.
    await redraw(
      list([
        people('b')[0],
        someone(2, 'Ty Cobb', { avatarUrl: 'https://img.example.test/c' })
      ])
    )
    expect(drawn('Babe Ruth')).has.length(1)
    expect(drawn('Ty Cobb')).has.length(2)
  })

  it('fades each row to one with a chevron when rows begin to open', async function () {
    const people = [someone(1, 'Babe Ruth'), someone(2, 'Ty Cobb')]
    await open(people)
    await redraw(list(people, () => () => undefined))
    for (const name of ['Babe Ruth', 'Ty Cobb']) {
      expect(drawn(name), name).has.length(2)
      expect(nameNode(name).closest('[role="button"]'), name).not.equals(null)
    }
  })

  it('grows in who joins, and keeps who leaves until they have gone', async function () {
    const [ruth, cobb, piazza] = [
      someone(1, 'Babe Ruth'),
      someone(2, 'Ty Cobb'),
      someone(3, 'Mike Piazza')
    ]
    await open([ruth, cobb])
    await layOutAll()
    await redraw(list([piazza, ruth, cobb]))
    expect(revealOf('Mike Piazza').appear).equals(true)
    expect(revealOf('Babe Ruth').appear).equals(false)
    expect(moves(['Mike Piazza', 'Babe Ruth', 'Ty Cobb'])).deep.equals([
      false,
      false,
      false
    ])
    await settle(PLAYED_MS)
    await redraw(list([piazza, cobb]))
    const leaving = drawn('Babe Ruth')
    expect(leaving).has.length(1)
    expect(leaving[0].closest('[aria-hidden="true"]')).not.equals(null)
    expect(propsAbove<RevealProps>(leaving[0], Reveal)[0].shown).equals(false)
    expect(moves(['Mike Piazza', 'Ty Cobb'])).deep.equals([false, false])
    await settle(PLAYED_MS)
    expect(drawn('Babe Ruth')).deep.equals([])
  })

  it('slides the rows that change places, on the view around each `Reveal`', async function () {
    const ruth = someone(1, 'Babe Ruth', { inheritedFrom: LEAGUE })
    const guerrero = someone(2, 'Vladimir Guerrero', { inheritedFrom: LEAGUE })
    await open([ruth, guerrero])
    await redraw(list([{ ...guerrero, inheritedFrom: null }, ruth]))
    const read = standingText()
    expect(read.indexOf('Vladimir Guerrero')).lessThan(
      read.indexOf('Babe Ruth')
    )
    for (const name of ['Babe Ruth', 'Vladimir Guerrero']) {
      expect(moverOf(name)?.layout, name).not.equals(undefined)
      expect(revealOf(name).layout, name).equals(undefined)
    }
  })

  it('makes its rows again, standing, when the reader changes the motion setting', async function () {
    const [ruth, cobb] = [someone(1, 'Babe Ruth'), someone(2, 'Ty Cobb')]
    await open([ruth])
    await redraw(list([ruth, cobb]))
    expect(revealOf('Ty Cobb').appear).equals(true)
    await settle(PLAYED_MS)
    restore?.()
    restore = preferMotion(true)
    // A view that starts to watch asks through the setting's new functions.
    await redraw(
      <>
        {list([ruth, cobb])}
        <Reveal />
      </>
    )
    await settle(20)
    expect(moverOf('Ty Cobb')).equals(undefined)
    expect(revealOf('Ty Cobb').appear).equals(false)
  })

  describe('with Reduce Motion on', function () {
    it('cross-fades a moved row that shows the same, and only fades one that changed', async function () {
      const ruth = someone(1, 'Babe Ruth', { inheritedFrom: LEAGUE })
      const cobb = someone(2, 'Ty Cobb', { inheritedFrom: LEAGUE })
      await open([ruth, cobb], { reduced: true })
      await redraw(list([{ ...cobb, inheritedFrom: null }, ruth]))
      expect(moverOf('Ty Cobb')).equals(undefined)
      expect(revealOf('Ty Cobb').layout).equals(undefined)
      expect(revealOf('Babe Ruth').layout).not.equals(undefined)
      expect(drawn('Ty Cobb')).has.length(2)
    })

    it('fades out a row that leaves', async function () {
      const [ruth, cobb] = [someone(1, 'Babe Ruth'), someone(2, 'Ty Cobb')]
      await open([ruth, cobb], { reduced: true })
      // Reanimated's copy of a view that fades out stands in its parent.
      const proto = window.HTMLElement.prototype
      const own = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
      Object.defineProperty(proto, 'offsetParent', {
        configurable: true,
        get: () => document.body
      })
      try {
        await redraw(list([cobb]))
        expect(drawn('Babe Ruth')).has.length(1)
        expect(
          drawn('Babe Ruth')[0].closest('[aria-hidden="true"]')
        ).not.equals(null)
        await endLeavingDialogs()
        expect(drawn('Babe Ruth')).deep.equals([])
      } finally {
        Object.defineProperty(proto, 'offsetParent', own)
      }
    })
  })

  describe('laid out as a browser lays it out', function () {
    /** A row of one line, and one with its badge under the name. */
    const [LINE, UNDER] = [72, 83]
    const DIVIDER = 1
    interface Read {
      top: number
      height: number
      /** What the card was held at, as it was read. */
      held: string
    }
    /** Each row's box as it was read, in order, by the name in it. */
    let read: Map<string, Read[]>
    let putBack: () => void
    const wrapper = (): HTMLElement =>
      document.querySelector('[data-testid="host"]')!.children[0]
        .children[1] as HTMLElement
    const rowsOf = (): HTMLElement[] =>
      [...wrapper().children[0].children] as HTMLElement[]

    beforeEach(() => {
      read = new Map()
      const proto = window.HTMLElement.prototype
      const parent = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
      const height = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')!
      const nameIn = (row: Element): string =>
        row.querySelector('[data-testid="emblem"]') == null
          ? ''
          : [...row.querySelectorAll('[dir="auto"]')]
              .filter(node => node.closest('[data-testid="emblem"]') == null)
              .find(node => !leaves(node))!.textContent!
      /** What a row's words are as tall as. */
      const natural = (row: Element): number =>
        standingText(row).includes('League admin') &&
        nameIn(row).length > 'Babe Ruth'.length
          ? UNDER
          : LINE
      const tall = (row: Element): number => {
        if (row.querySelector('[data-testid="emblem"]') == null) return DIVIDER
        const box = row.firstElementChild as HTMLElement
        const given = Number.parseFloat(box.style.height)
        return Number.isNaN(given) ? natural(row) : given
      }
      /** The children's own view of a row's `Reveal`. */
      const inner = (node: Element): Element | undefined =>
        rowsOf().find(row => row.firstElementChild?.firstElementChild === node)
      const shown = (): boolean =>
        (document.querySelector('[data-testid="host"]')?.children[0]
          ?.childElementCount ?? 0) > 1
      Object.defineProperty(proto, 'offsetParent', {
        configurable: true,
        get(this: HTMLElement) {
          return shown() && inner(this) != null ? document.body : null
        }
      })
      Object.defineProperty(proto, 'offsetHeight', {
        configurable: true,
        get(this: HTMLElement) {
          const row = shown() ? inner(this) : undefined
          return row == null ? 0 : natural(row)
        }
      })
      Object.defineProperty(proto, 'getBoundingClientRect', {
        configurable: true,
        value(this: HTMLElement) {
          const box = (top: number, size: number): object => ({
            x: 0,
            y: top,
            top,
            left: 0,
            width: 300,
            height: size
          })
          if (!shown()) return box(0, 0)
          const rows = rowsOf()
          const total = rows.reduce((sum, row) => sum + tall(row), 0)
          if (this === wrapper()) return box(0, total)
          const at = rows.indexOf(this)
          if (at < 0) return box(0, 0)
          const top = rows.slice(0, at).reduce((sum, row) => sum + tall(row), 0)
          const name = nameIn(this)
          read.set(name, [
            ...(read.get(name) ?? []),
            { top, height: tall(this), held: wrapper().style.minHeight }
          ])
          return box(top, tall(this))
        }
      })
      putBack = () => {
        Object.defineProperty(proto, 'offsetParent', parent)
        Object.defineProperty(proto, 'offsetHeight', height)
        Reflect.deleteProperty(proto, 'getBoundingClientRect')
      }
    })
    afterEach(() => {
      putBack()
    })

    const ruth = someone(1, 'Babe Ruth', { inheritedFrom: LEAGUE })
    const other = (shortName: string, badge = true): RosterEntry =>
      someone(2, shortName, { inheritedFrom: badge ? LEAGUE : null })
    const host = (people: RosterEntry[]): React.ReactElement => (
      <View testID="host">{list(people)}</View>
    )

    const ways: Array<[string, RosterEntry[], RosterEntry[]]> = [
      [
        'up and taller',
        [ruth, other('Ty Cobb')],
        [other('Andrelton Simmons'), ruth]
      ],
      [
        'down and shorter',
        [other('Andrelton Simmons'), ruth],
        [ruth, other('Ty Cobb')]
      ],
      [
        'up and shorter',
        [ruth, other('Vladimir Guerrero')],
        [other('Vladimir Guerrero', false), ruth]
      ],
      [
        'down and taller',
        [other('Vladimir Guerrero', false), ruth],
        [ruth, other('Vladimir Guerrero')]
      ]
    ]
    for (const [way, before, after] of ways)
      it(`starts each row where it stood, at its old height: ${way}`, async function () {
        restore = preferMotion(false)
        await mount(host(before))
        const heights = before.map(person =>
          person.shortName.length > 'Babe Ruth'.length &&
          person.inheritedFrom != null
            ? UNDER
            : LINE
        )
        const card = heights[0] + heights[1] + DIVIDER
        read = new Map()
        await redraw(host(after))
        const wasAt = (person: RosterEntry): number =>
          before.findIndex(each => each.userId === person.userId)
        for (const [at, person] of after.entries()) {
          const was = wasAt(person)
          const other = 1 - was
          // Read before the change, by the name it had, and once measured.
          const old = read.get(before[was].shortName)!.at(0)!
          const now = read.get(person.shortName)!.at(-1)!
          expect(old, `${person.shortName}, before`).deep.include({
            top: was === 0 ? 0 : heights[0] + DIVIDER,
            height: heights[was]
          })
          expect(now.height / old.height, `${person.shortName}'s scale`).equals(
            1
          )
          expect(
            now.held,
            `the card, as ${person.shortName} is measured`
          ).equals(`${card}px`)
          // The first row measured stands above one not put back yet; the
          // second is under it at its old height.
          expect(old.top - now.top, `${person.shortName}'s offset`).equals(
            at === 0 ? heights[0] + DIVIDER : -(heights[other] + DIVIDER)
          )
        }
        expect(wrapper().style.minHeight).equals('')
      })
  })
})

describe('a league’s or a division’s people', function () {
  let restore: (() => void) | undefined
  afterEach(() => {
    restore?.()
    restore = undefined
  })

  const client = (people: RosterEntry[]): TeamStationClient =>
    ({
      levelPeople: async () => ({ people, admin: false, manages: false })
    }) as unknown as TeamStationClient
  const tab = (
    kind: 'league' | 'division',
    from: TeamStationClient
  ): React.ReactElement => (
    <View testID="page">
      <LevelPeopleTab client={from} kind={kind} id="demo" />
    </View>
  )

  it('eases to what changed when a league’s is read again', async function () {
    restore = preferMotion(false)
    const ruth = someone(1, 'Babe Ruth', { inheritedFrom: LEAGUE })
    const cobb = someone(2, 'Ty Cobb', { inheritedFrom: LEAGUE })
    const judge = someone(3, 'Aaron Judge', { section: 'spectator' })
    await mount(tab('league', client([ruth, cobb, judge])))
    expect(text()).not.includes('Aaron Judge')
    await redraw(
      tab('league', client([{ ...cobb, inheritedFrom: null }, ruth, judge]))
    )
    await settle(0)
    expect(moves(['Ty Cobb', 'Babe Ruth'])).deep.equals([true, true])
    expect(revealOf('Ty Cobb').appear).equals(false)
  })

  for (const kind of ['league', 'division'] as const)
    for (const reduced of [false, true])
      it(`goes whole when the reader may not see a ${kind}’s, with Reduce Motion ${reduced ? 'on' : 'off'}`, async function () {
        restore = preferMotion(reduced)
        await mount(tab(kind, client([someone(1, 'Babe Ruth')])))
        expect(text()).includes('Babe Ruth')
        expect(text()).includes('ADMINS')
        const config = propsAbove<{ skipExiting?: boolean }>(
          nameNode('Babe Ruth'),
          LayoutAnimationConfig
        )
        expect(config.map(each => each.skipExiting)).deep.equals([true])
        const page = document.querySelector('[data-testid="page"]')!
        expect(page.childElementCount).equals(1)
        const [column] = propsAbove<{ style: ViewStyle }>(
          page.children[0],
          View
        )
        expect(column.style.gap).equals(getTheme().rem(getTheme().spaceLgRem))
        await redraw(<View testID="page" />)
        expect(text()).equals('')
        expect(propsOf(LayoutAnimationConfig)).deep.equals([])
      })
})
