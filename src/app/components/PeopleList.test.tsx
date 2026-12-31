import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React from 'react'
import { View } from 'react-native'

import {
  asRosterEntry,
  type RosterEntry,
  type TeamStationClient
} from '../../common/api'
import { userIdOfGumbo } from '../../common/userId'
import { nativeProp } from '../../test/assessmentUiHarness'
import { leaves, standing, standingText, wordsOf } from '../../test/fadingCopy'
import { propsAbove, propsOf } from '../../test/fiberProps'
import {
  type FrameClock,
  installFrameClock,
  runFrames
} from '../../test/frameClock'
import {
  find,
  mount,
  preferMotion,
  press,
  redraw,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import {
  boxOf,
  copiesOf,
  DIVIDER,
  layOutRows,
  LINE,
  linesMove,
  type Measured,
  moves,
  nameNode,
  stackedHeight,
  strutHeight,
  UNDER
} from '../../test/peopleRows'
import { boxIn, layOutEach, layOutWide } from '../../test/revealDom'
import { LevelPeopleTab } from '../screens/LevelPeopleTab'
import { getTheme } from '../theme/ThemeContext'
import { CardDivider } from './Card'
import { RowMotion } from './EasedRow'
import { peopleAdds, PeopleList, PersonRow } from './PeopleList'
import { Reveal } from './Reveal'
import { SectionHeader } from './SectionHeader'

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
/** The three frames a row's new look waits for the copy of its old one. */
const TURN_MS = 48

describe('a people list read again while it shows', function () {
  let restore: (() => void) | undefined
  let clock: FrameClock | undefined
  afterEach(async () => {
    await close()
  })
  async function close(): Promise<void> {
    await unmount()
    clock?.restore()
    clock = undefined
    restore?.()
    restore = undefined
  }
  /** Runs `ms` of frames: none run otherwise once the list is open. */
  const play = async (ms: number): Promise<void> => {
    await runFrames(clock!, ms)
  }

  type Opens = React.ComponentProps<typeof PeopleList>['onOpen']
  const list = (people: RosterEntry[], onOpen?: Opens): React.ReactElement => (
    <PeopleList people={people} onOpen={onOpen} />
  )
  /** The list drawn for the first time. */
  async function open(people: RosterEntry[], onOpen?: Opens): Promise<void> {
    await start(list(people, onOpen))
  }
  async function start(first: React.ReactElement): Promise<void> {
    restore = preferMotion(false)
    await mount(first)
    clock = installFrameClock(performance.now())
  }
  /** The elements drawn that read exactly `words`, in a leaving copy or not. */
  const drawn = (words: string): Element[] =>
    [...document.querySelectorAll('[dir="auto"]')].filter(
      node => node.textContent === words
    )

  it('draws the first people standing', async function () {
    await open([someone(1, 'Babe Ruth'), someone(2, 'Ty Cobb')])
    expect(propsOf(RowMotion)).deep.equals([])
    expect(moves(['Babe Ruth', 'Ty Cobb'])).deep.equals([false, false])
    expect(linesMove()).deep.equals([false])
    for (const name of ['Babe Ruth', 'Ty Cobb'])
      expect(boxOf(name).style.height, name).equals('')
  })

  it('draws the lines between its rows as `ListCard` does', async function () {
    await open([1, 2, 3].map(id => someone(id, `Person ${id}`)))
    const lines = [
      ...document.querySelectorAll('[data-testid="person-line"]')
    ].map(line => getComputedStyle(line))
    expect(lines).has.length(2)
    const look = lines.map(({ height, marginLeft, backgroundColor }) => ({
      height,
      marginLeft,
      backgroundColor
    }))
    await close()
    await mount(
      <View testID="own">
        <CardDivider />
      </View>
    )
    const { height, marginLeft, backgroundColor } = getComputedStyle(
      document.querySelector('[data-testid="own"]')!.children[0]
    )
    const own = { height, marginLeft, backgroundColor }
    expect(look).deep.equals([own, own])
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
      expect(standingText(), `${old}, waiting`).includes(old)
      await play(TURN_MS)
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
      await play(PLAYED_MS)
      expect(text(), `${old}, gone`).not.includes(old)
      await close()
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
    await play(TURN_MS)
    expect(propsOf(RowMotion)).has.length(1)
    expect(drawn('Babe Ruth')).has.length(1)
    expect(drawn('Ty Cobb')).has.length(2)
  })

  it('fades each row to one with a chevron when rows begin to open', async function () {
    const people = [someone(1, 'Babe Ruth'), someone(2, 'Ty Cobb')]
    await open(people)
    await redraw(list(people, () => () => undefined))
    await play(TURN_MS)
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
    const putBack = layOutRows()
    try {
      await open([ruth, cobb])
      await redraw(list([piazza, ruth, cobb]))
      expect(boxOf('Mike Piazza').style.height).equals('0px')
      expect(boxOf('Babe Ruth').style.height).equals('')
      expect(moves(['Mike Piazza', 'Babe Ruth', 'Ty Cobb'])).deep.equals([
        false,
        false,
        false
      ])
      expect(linesMove()).deep.equals([false, false])
      await play(PLAYED_MS)
      await redraw(list([piazza, cobb]))
      const leaving = drawn('Babe Ruth')
      expect(leaving).has.length(1)
      expect(leaving[0].closest('[aria-hidden="true"]')).not.equals(null)
      expect(moves(['Mike Piazza', 'Ty Cobb'])).deep.equals([false, false])
      expect(propsOf(RowMotion)).has.length(2)
      await play(PLAYED_MS)
      expect(drawn('Babe Ruth')).deep.equals([])
    } finally {
      putBack()
    }
  })

  it('slides the rows that change places, and the line between them', async function () {
    const ruth = someone(1, 'Babe Ruth', { inheritedFrom: LEAGUE })
    const guerrero = someone(2, 'Vladimir Guerrero', { inheritedFrom: LEAGUE })
    await open([ruth, guerrero])
    await redraw(list([{ ...guerrero, inheritedFrom: null }, ruth]))
    expect(moves(['Babe Ruth', 'Vladimir Guerrero'])).deep.equals([
      false,
      false
    ])
    await play(TURN_MS)
    const read = standingText()
    expect(read.indexOf('Vladimir Guerrero')).lessThan(
      read.indexOf('Babe Ruth')
    )
    expect(moves(['Babe Ruth', 'Vladimir Guerrero'])).deep.equals([true, true])
    expect(linesMove()).deep.equals([true])
    await redraw(list([{ ...guerrero, inheritedFrom: null }, { ...ruth }]))
    expect(moves(['Babe Ruth', 'Vladimir Guerrero'])).deep.equals([
      false,
      false
    ])
    expect(linesMove()).deep.equals([false])
  })

  describe('its sections', function () {
    const ruth = someone(1, 'Babe Ruth')
    const raines = someone(2, 'Tim Raines', { section: 'staff' })
    const judge = someone(3, 'Aaron Judge', { section: 'spectator' })
    let putBack: () => void
    beforeEach(() => {
      putBack = layOutEach(stackedHeight)
    })
    afterEach(() => {
      putBack()
    })

    /** A list that keeps Admins and Staff, whose reader may add to both. */
    const keeps = (
      people: RosterEntry[],
      mayAdd = true
    ): React.ReactElement => (
      <PeopleList
        people={people}
        kept={['admin', 'staff']}
        adds={mayAdd ? peopleAdds('Demo Playoffs', () => undefined) : {}}
      />
    )
    const header = (heading: string): Element =>
      standing('[dir="auto"]').find(node => node.textContent === heading)!
        .parentElement!
    /** The box that grows a section in and collapses it. */
    const sectionBox = (heading: string): HTMLElement =>
      header(heading).parentElement!.parentElement!
    /** The part of a section that holds `node`: its card, or its add. */
    const part = (heading: string, node: Element): HTMLElement =>
      boxIn(header(heading).parentElement!, node)
    const pressable = (label: string): Element =>
      document.querySelector(`[aria-label="${label}"]`)!
    const goes = (box: Element): boolean =>
      box.getAttribute('aria-hidden') === 'true'
    /** Drawn at its own height, with nothing playing. */
    const rests = (box: HTMLElement): boolean =>
      ['', 'auto'].includes(box.style.height) && !goes(box)

    it('comes with its first person and goes with its last, header and card together', async function () {
      await open([ruth])
      await redraw(list([ruth, judge]))
      const box = sectionBox('SPECTATORS')
      expect(box.style.height).equals('0px')
      expect(rests(part('SPECTATORS', boxOf('Aaron Judge')))).equals(true)
      expect(rests(sectionBox('ADMINS'))).equals(true)
      await play(64)
      expect(Number.parseFloat(box.style.height)).greaterThan(0)
      await play(PLAYED_MS)
      expect(rests(box)).equals(true)

      await redraw(list([ruth]))
      expect(goes(box)).equals(true)
      // Drawn as it last was, its count too.
      expect(box.textContent).includes('SPECTATORS1')
      expect(box.textContent).includes('Aaron Judge')
      await play(PLAYED_MS)
      expect(text()).not.includes('SPECTATORS')
      expect(text()).not.includes('Aaron Judge')
    })

    it('has no fade to play on show, for a list that is taken away whole', async function () {
      const reveals = (
        node: Element
      ): Array<{ shown?: boolean; leavesAtOnce?: boolean }> =>
        propsAbove<{ shown?: boolean; leavesAtOnce?: boolean }>(
          node,
          Reveal
        ).map(({ shown, leavesAtOnce }) => ({ shown, leavesAtOnce }))
      await open([ruth, judge])
      const row = boxOf('Aaron Judge')
      for (const box of [boxOf('Babe Ruth'), row])
        expect(reveals(box)).deep.equals([
          { shown: true, leavesAtOnce: true },
          { shown: true, leavesAtOnce: true }
        ])
      // Emptied, a section still goes as any does.
      await redraw(list([ruth]))
      expect(row.isConnected).equals(true)
      expect(reveals(row).at(-1)).deep.equals({
        shown: false,
        leavesAtOnce: false
      })
      await redraw(<></>)
      expect(text()).equals('')
    })

    it('follows the window’s edge as it is dragged, easing nothing after it', async function () {
      putBack()
      let width = 402
      // Narrower, his badge goes under his name: a taller row.
      const wrapped = (node: Element): number =>
        width < 402 && node.contains(boxOf('Babe Ruth')) ? 11 : 0
      const heights = layOutEach(node => stackedHeight(node) + wrapped(node))
      const widths = layOutWide(() => width)
      putBack = () => {
        heights()
        widths()
      }
      await open([ruth, judge])
      for (const to of [390, 402]) {
        width = to
        await redraw(list([ruth, judge]))
        expect(rests(sectionBox('ADMINS'))).equals(true)
        expect(rests(part('ADMINS', boxOf('Babe Ruth')))).equals(true)
      }
    })

    it('exchanges its card for its add where it is kept, and back', async function () {
      await start(keeps([ruth]))
      const add = part('STAFF', pressable('Add Staff to Demo Playoffs'))
      expect(rests(add)).equals(true)
      await redraw(keeps([ruth, raines]))
      const card = part('STAFF', boxOf('Tim Raines'))
      expect(card.style.height).equals('0px')
      expect(goes(add)).equals(true)
      expect(rests(sectionBox('STAFF'))).equals(true)
      expect(wordsOf(header('STAFF'))).equals('STAFFAdd Staff1')
      await play(PLAYED_MS)
      expect(rests(card)).equals(true)
      expect(add.isConnected).equals(false)

      await redraw(keeps([ruth]))
      expect(goes(card)).equals(true)
      expect(card.textContent).includes('Tim Raines')
      expect(wordsOf(header('STAFF'))).equals('STAFF0')
      const again = document.querySelectorAll(
        '[aria-label="Add Staff to Demo Playoffs"]'
      )
      // The header's own fades out as the one under it grows in.
      expect(again).has.length(2)
      expect(part('STAFF', again[1]).style.height).equals('0px')
      await play(PLAYED_MS)
      expect(text()).not.includes('Tim Raines')
      expect(rests(sectionBox('STAFF'))).equals(true)
    })

    it('stands at once with the first people, though nothing was drawn before', async function () {
      await open([])
      expect(text()).equals('')
      await redraw(list([ruth, judge]))
      for (const [heading, name] of [
        ['ADMINS', 'Babe Ruth'],
        ['SPECTATORS', 'Aaron Judge']
      ]) {
        expect(rests(sectionBox(heading)), heading).equals(true)
        expect(rests(part(heading, boxOf(name))), name).equals(true)
      }
    })

    it('has each header with people grow for the adds a reader gains', async function () {
      await start(keeps([ruth], false))
      expect(
        propsOf<{ easesHeight?: boolean }>(SectionHeader).map(
          props => props.easesHeight
        )
      ).deep.equals([true, true])
      await redraw(keeps([ruth]))
      const heights = (): number[] =>
        ['ADMINS', 'STAFF'].map(heading => strutHeight(header(heading)))
      expect(heights()).deep.equals([24, 24])
      const add = part('STAFF', pressable('Add Staff to Demo Playoffs'))
      expect(add.style.height).equals('0px')
      await play(64)
      expect(heights()[0]).within(25, 47)
      await play(PLAYED_MS)
      expect(heights()).deep.equals([48, 24])
      expect(rests(add)).equals(true)
    })
  })

  describe('laid out as a browser lays it out', function () {
    /** Each row's box as it was measured, in order, by the name in it. */
    let read: Map<string, Measured[]>
    let putBack: () => void
    beforeEach(() => {
      read = new Map()
      putBack = layOutRows(row => {
        read.set(row.name, [...(read.get(row.name) ?? []), row])
      })
    })
    afterEach(() => {
      putBack()
    })

    const ruth = someone(1, 'Babe Ruth', { inheritedFrom: LEAGUE })
    const other = (shortName: string, badge = true): RosterEntry =>
      someone(2, shortName, { inheritedFrom: badge ? LEAGUE : null })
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
        await open(before)
        const heights = before.map(person =>
          person.shortName.length > 'Babe Ruth'.length &&
          person.inheritedFrom != null
            ? UNDER
            : LINE
        )
        read = new Map()
        await redraw(list(after))
        await play(TURN_MS)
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
          // Each stands at its old height as any of them is measured.
          expect(old.top - now.top, `${person.shortName}'s offset`).equals(
            at === 0 ? heights[0] + DIVIDER : -(heights[other] + DIVIDER)
          )
        }
        await play(PLAYED_MS)
        for (const { shortName } of after) {
          expect(copiesOf(boxOf(shortName)), shortName).deep.equals([])
          expect(['', 'auto'], shortName).includes(
            boxOf(shortName).style.height
          )
        }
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
    const clock = installFrameClock(performance.now())
    try {
      await redraw(
        tab('league', client([{ ...cobb, inheritedFrom: null }, ruth, judge]))
      )
      await settle(0)
      await runFrames(clock, TURN_MS)
      expect(moves(['Ty Cobb', 'Babe Ruth'])).deep.equals([true, true])
      expect(copiesOf(boxOf('Ty Cobb'))).has.length(1)
    } finally {
      clock.restore()
    }
  })

  for (const kind of ['league', 'division'] as const)
    it(`goes whole when the reader may not see a ${kind}’s`, async function () {
      restore = preferMotion(false)
      await mount(tab(kind, client([someone(1, 'Babe Ruth')])))
      expect(text()).includes('Babe Ruth')
      expect(text()).includes('ADMINS')
      await redraw(<View testID="page" />)
      expect(text()).equals('')
    })
})
