import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, createRef, useState } from 'react'

import {
  type CrossGroup,
  evenInterleagueGames
} from '../../common/divisionScheduling'
import { TEAM_TINTS } from '../../common/teamTints'
import { propsAbove, propsOf } from '../../test/fiberProps'
import { fill, mount, settle, text, unmount } from '../../test/gameFormDom'
import { movedViews, movingEverything, standStill } from '../../test/movedViews'
import { changeTextSize } from '../../test/textSize'
import { tapLabel } from '../../test/venueDom'
import { MoveScope } from '../components/Moved'
import { Reveal, type RevealProps } from '../components/Reveal'
import {
  SpreadsheetCell,
  type SpreadsheetHandle
} from '../components/SpreadsheetTable'
import {
  balanceLines,
  type GroupMember,
  GroupScheduleTable,
  type ScheduledGroup
} from './GroupScheduleTable'

const teams = (league: string, count: number): GroupMember['teams'] =>
  Array.from({ length: count }, (_, n) => ({
    id: `tem_${league}_${n + 1}`,
    name: `${league} ${n + 1}`
  }))
const MEMBERS = new Map<string, GroupMember>(
  (
    [
      ['west', 'Majors · Westside', 2],
      ['east', 'Majors · Eastside', 3],
      ['north', 'Majors · Northside', 2]
    ] as const
  ).map(([id, name, count]) => [id, { id, name, teams: teams(id, count) }])
)
const DIVISIONS = ['west', 'east', 'north']
/** One number of interleague games for each division. */
const each = (games: number): Record<string, number> =>
  evenInterleagueGames(DIVISIONS, games)
const majors: CrossGroup = {
  id: 'grp_majors',
  name: 'Majors',
  tint: TEAM_TINTS[0],
  divisionIds: DIVISIONS,
  interleagueGames: each(2),
  exhibition: false
}
const scheduled = (group: CrossGroup): ScheduledGroup => ({
  group,
  settings: { fieldSize: '46/60', gameMinutes: 120, bufferMinutes: 15 },
  ready: true
})

let saved: unknown[][] = []
let show: (groups: ScheduledGroup[]) => void = () => undefined
/** Has every league of the run read, or one still to be. */
let read: (every: boolean) => void = () => undefined
const handle = createRef<SpreadsheetHandle>()
/** Changes what stands above the table on its page. */
let above: (words: string) => void = () => undefined
function Page({ first }: { first: ScheduledGroup[] }): React.ReactElement {
  const [groups, setGroups] = useState(first)
  const [words, setWords] = useState('')
  const [every, setEvery] = useState(true)
  show = setGroups
  read = setEvery
  above = setWords
  return (
    <MoveScope
      arrangement={[words, ...groups.map(({ group }) => group.id)].join(' ')}
    >
      <GroupScheduleTable
        handle={handle}
        groups={groups}
        members={every ? MEMBERS : undefined}
        emptyNote="Group divisions in step 4."
        gap={16}
        onChooseSize={(...args) => {
          saved.push(['size', ...args])
        }}
        onSave={(...args) => {
          saved.push(args)
        }}
        onExhibition={(...args) => {
          saved.push(['exhibition', ...args])
        }}
      />
    </MoveScope>
  )
}
/** What an element is in, itself first. */
function* parents(node: Element): Generator<Element> {
  for (let at: Element | null = node; at != null; at = at.parentElement)
    yield at
}
const warnings = (): string | undefined =>
  document.querySelector('[data-testid="group-warnings"]')?.textContent ??
  undefined
const enter = async (): Promise<void> => {
  await act(async () => {
    document.querySelector('input')!.dispatchEvent(
      new window.KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true
      })
    )
  })
  await settle(20)
}

describe('the division groups’ table', () => {
  afterEach(async () => {
    await unmount()
    saved = []
  })

  it('has columns as wide as their words at a larger text size, their cells as wide as their heads', async () => {
    await mount(<Page first={[scheduled(majors)]} />)
    const width = (node: Element): string => getComputedStyle(node).width
    /** How wide a column's head is, and the box of its cell around a control. */
    const widths = (
      title: string,
      inside: string
    ): Array<string | undefined> => [
      width(
        [...document.querySelectorAll('[dir="auto"]')].find(
          node => node.textContent === title
        )!
      ),
      [...parents(document.querySelector(inside)!)]
        .map(width)
        // Not the check box's own target, 48 points at any text size.
        .find(size => parseFloat(size) > 48)
    ]
    const columns = (size: string, exhibition: string): void => {
      expect([
        widths('Field size', '[data-testid="group-cell-grp_majors-fieldSize"]'),
        widths(
          'Make interleague exhibition',
          '[aria-label="Majors: Make interleague exhibition"]'
        )
      ]).deep.equals([
        [size, size],
        [exhibition, exhibition]
      ])
    }
    const names = (): string =>
      width(
        document.querySelector('[data-testid="group-schedule-table"]')!
          .firstElementChild!.firstElementChild!
      )
    columns('96px', '136px')
    // As wide as the division grids' under it.
    expect(names()).equals('164px')
    const back = await changeTextSize(1.5)
    columns('144px', '204px')
    expect(names()).equals('246px')
    await back()
  })

  it('has a row a group under its headers, and saves each cell typed in it', async () => {
    await mount(<Page first={[scheduled(majors)]} />)
    for (const header of [
      'Group',
      'Field size',
      'Game minutes',
      'Between-game mins',
      'Number interleague games',
      'Make interleague exhibition'
    ])
      expect(text()).includes(header)
    await tapLabel('Majors Field size: 46/60')
    await tapLabel('Majors: Make interleague exhibition')
    const cells: Array<[string, string, string, string | undefined]> = [
      ['Game minutes', '120', '90', undefined],
      ['Between-game mins', '15', '20', undefined],
      ['Number interleague games', '2', '4', undefined],
      ['Game minutes', '120', '91', 'choose 30 to 600, in 5-minute steps.'],
      ['Number interleague games', '2', '41', 'choose 0 to 40.']
    ]
    for (const [column, before, typed, refusal] of cells) {
      await tapLabel(`Majors ${column}: ${before}`)
      await settle(20)
      await fill(`Edit Majors ${column}`, typed)
      if (refusal == null) await enter()
      else {
        expect(handle.current!.commit()).equals(false)
        await settle(20)
        expect(text()).includes(`${column}: ${refusal}`)
        // Left as it was, it is taken again.
        await fill(`Edit Majors ${column}`, before)
        await act(async () => {
          expect(handle.current!.commit()).equals(true)
        })
        await settle(20)
      }
    }
    expect(saved).deep.equals([
      ['size', 'grp_majors'],
      ['exhibition', 'grp_majors', true],
      ['grp_majors', 'gameMinutes', 90],
      ['grp_majors', 'bufferMinutes', 20],
      ['grp_majors', 'interleagueGames', 4]
    ])
  })

  it('stands a group’s check box under its heading, where the other cells’ values start', async () => {
    await mount(<Page first={[scheduled(majors)]} />)
    // The square is centred in its target: 12 of its 48 points in.
    const box = document.querySelector('[role="checkbox"]')!.parentElement!
    const cell = document.querySelector(
      '[data-testid="group-cell-grp_majors-gameMinutes"]'
    )!
    const padded = [...parents(cell)].find(
      node => getComputedStyle(node).paddingLeft !== '0px'
    )!
    expect(parseFloat(getComputedStyle(box).left) + 12).equals(
      parseFloat(getComputedStyle(padded).paddingLeft)
    )
  })

  it('draws only the cells a tap changes, and none for a change of its page', async () => {
    const minors = { ...majors, id: 'grp_minors', name: 'Minors' }
    await mount(<Page first={[scheduled(majors), scheduled(minors)]} />)
    const cells = (): Array<{ testID: string }> => propsOf(SpreadsheetCell)
    let before = cells()
    expect(before).length(8)
    /** Each cell drawn since the last ask. */
    const drawn = (): string[] => {
      const now = cells()
      const changed = now.filter(props => !before.includes(props))
      before = now
      return changed.map(({ testID }) => testID)
    }
    await act(async () => {
      above('An alert')
      show([scheduled(majors), scheduled(minors)])
    })
    expect(drawn()).deep.equals([])
    await tapLabel('Majors Game minutes: 120')
    await settle(20)
    expect(drawn()).deep.equals(['group-cell-grp_majors-gameMinutes'])
    await act(async () => {
      show([
        scheduled({ ...majors, interleagueGames: each(4) }),
        scheduled(minors)
      ])
    })
    expect(drawn()).deep.equals(['group-cell-grp_majors-interleagueGames'])
  })

  it('says why a group cannot pair up, in the yellow card, while it cannot', async () => {
    await mount(<Page first={[scheduled(majors)]} />)
    expect(warnings()).equals(undefined)
    await act(async () => {
      show([scheduled({ ...majors, interleagueGames: each(1) })])
    })
    expect(warnings()).equals(
      'Majors can’t pair up: 7 teams × 1 interleague game is odd. east 3 plays 0.'
    )
    const card = document.querySelector('[data-testid="group-warnings"]')!
    expect(getComputedStyle(card).backgroundColor).equals('rgb(255, 213, 79)')
    expect(propsAbove<RevealProps>(card, Reveal)[0].shown).equals(true)
    await act(async () => {
      show([scheduled(majors)])
    })
    await settle(300)
    expect(warnings()).equals(undefined)
  })

  it('says nothing of pairing, and changes nothing of a group, until every division of it is read', async () => {
    await mount(<Page first={[]} />)
    const group = { ...majors, interleagueGames: each(1) }
    await act(async () => {
      read(false)
      show([{ group, ready: false }])
    })
    await settle(300)
    const cell = (column: string): HTMLElement =>
      document.querySelector(`[data-testid="group-cell-grp_majors-${column}"]`)!
    const unread = ['fieldSize', 'gameMinutes', 'bufferMinutes']
    const words = (): Array<string | null> =>
      unread.map(column => cell(column).textContent)
    /** Whether each cell, the check box last, can't be changed. */
    const held = (): boolean[] =>
      [
        ...[...unread, 'interleagueGames'].map(cell),
        document.querySelector('[role="checkbox"]')!
      ].map(node => node.getAttribute('aria-disabled') === 'true')
    expect(words()).deep.equals(['', '', ''])
    expect(cell('interleagueGames').textContent).equals('1')
    expect(held()).deep.equals([true, true, true, true, true])
    // One of its divisions is read, and another not yet.
    await act(async () => {
      show([{ ...scheduled(group), ready: false }])
    })
    await settle(300)
    expect(words()).deep.equals(['46/60', '120', '15'])
    expect(held()).deep.equals([true, true, true, true, true])
    expect(warnings()).equals(undefined)
    await act(async () => {
      read(true)
      show([scheduled(group)])
    })
    const card = document.querySelector('[data-testid="group-warnings"]')!
    expect(propsAbove<RevealProps>(card, Reveal)[0].shown).equals(true)
    await settle(300)
    expect(words()).deep.equals(['46/60', '120', '15'])
    expect(held()).deep.equals([false, false, false, false, false])
    expect(warnings()).includes('Majors can’t pair up: 7 teams')
  })

  it('names a division that needs more than the others can play, and nothing of one unread', () => {
    const lines = (changes: Partial<CrossGroup>): string[] =>
      balanceLines({ ...majors, ...changes }, MEMBERS)
    // Three teams of 3 want 9; the other two play 6.
    expect(
      lines({ divisionIds: ['west', 'east'], interleagueGames: each(3) })
    ).deep.equals([
      'Majors can’t pair up: Majors · Eastside needs 9 interleague games, and the other divisions can play 6.'
    ])
    expect(lines({ interleagueGames: each(0) })).deep.equals([])
    expect(
      lines({
        divisionIds: ['gone', 'left'],
        interleagueGames: { gone: 2, left: 2 }
      })
    ).deep.equals([])
    // 2 × 2, 3 × 1 and 2 × 1 are 9.
    expect(
      lines({ interleagueGames: { west: 2, east: 1, north: 1 } })
    ).deep.equals([
      'Majors can’t pair up: its teams’ interleague games add up to an odd number. east 3 plays 0.'
    ])
  })

  it('says where to group divisions while there is no group, and goes whole with the last', async () => {
    await mount(<Page first={[]} />)
    expect(text()).equals('Group divisions in step 4.')
    await act(async () => {
      show([scheduled(majors)])
    })
    await settle(300)
    expect(text()).not.includes('Group divisions in step 4.')
    expect(text()).includes('Majors')
    await act(async () => {
      show([])
    })
    await settle(300)
    expect(text()).equals('Group divisions in step 4.')
  })

  it('moves the note and the table with the page with Reduce Motion on, unless a group makes the table taller', async () => {
    await mount(<Page first={[]} />)
    const back = movingEverything()
    const change = async (made: () => void): Promise<string> => {
      standStill()
      await act(async () => {
        made()
      })
      return movedViews().join()
    }
    try {
      expect(
        await change(() => {
          above('An alert')
        })
      ).equals('Group divisions in step 4.')
      await change(() => {
        show([scheduled(majors)])
      })
      await settle(600)
      expect(
        await change(() => {
          above('')
        })
      ).includes('Majors')
      expect(
        await change(() => {
          show([scheduled(majors), scheduled({ ...majors, id: 'grp_minors' })])
        })
      ).equals('')
    } finally {
      back()
    }
  })
})
