import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, createRef, useState } from 'react'
import { Platform, TextInput } from 'react-native'

import type { CrossGroup, SetupDivision } from '../../common/divisionScheduling'
import { TEAM_TINTS } from '../../common/teamTints'
import { firstStanding, standing, standingText } from '../../test/fadingCopy'
import { propsOf } from '../../test/fiberProps'
import {
  mount,
  preferMotion,
  press,
  settle,
  unmount
} from '../../test/gameFormDom'
import { layOutEach } from '../../test/revealDom'
import { fakeWindowSize } from '../../test/windowSize'
import { GroupEmblem } from '../components/GroupEmblem'
import { MoveScope } from '../components/Moved'
import {
  SpreadsheetCell,
  type SpreadsheetHandle
} from '../components/SpreadsheetTable'
import {
  InterleagueGamesTable,
  interleagueGroups,
  type InterleagueLeague,
  leagueLines,
  useInterleagueView
} from './InterleagueGamesTable'

const division = (
  id: string,
  name: string,
  participants: number,
  regularGames: number
): SetupDivision => ({
  id,
  name,
  year: 2027,
  timezone: 'UTC',
  participants,
  teams: [],
  saved: false,
  settings: {
    fieldSize: '46/60',
    gameMinutes: 120,
    bufferMinutes: 15,
    regularGames,
    exhibitionGames: 0,
    doubleheaders: 'never',
    startsOn: '2027-03-01',
    endsOn: '2027-05-31',
    blackouts: [],
    windows: []
  }
})
const league = (
  id: string,
  name: string,
  divisions: SetupDivision[] | undefined,
  failed = false
): InterleagueLeague => ({ id, name, imageUrl: null, divisions, failed })
const group = (
  id: string,
  name: string,
  interleagueGames: Record<string, number>
): CrossGroup => ({
  id,
  name,
  tint: TEAM_TINTS[0],
  divisionIds: Object.keys(interleagueGames),
  interleagueGames,
  exhibition: false
})

/** Westside has two divisions in the Majors, Eastside one, Northside none. */
const LEAGUES = [
  league('west', 'Westside', [
    division('w1', 'Majors', 9, 20),
    division('w2', 'Majors B', 0, 12)
  ]),
  league('east', 'Eastside', [
    division('e1', 'Majors', 5, 20),
    division('e2', 'Minors', 4, 10)
  ]),
  league('north', 'Northside', [division('n2', 'Minors', 4, 10)])
]
const MAJORS = group('grp_majors', 'Majors', { w1: 5, w2: 3, e1: 9 })
const MINORS = group('grp_minors', 'Minors', { e2: 2, n2: 2 })

interface Shown {
  leagues: InterleagueLeague[]
  groups: CrossGroup[]
}
let show: (next: Partial<Shown>) => void = () => undefined
let saved: unknown[] = []
const handle = createRef<SpreadsheetHandle>()

let pages = 0

function Page(first: Shown): React.ReactElement {
  pages++
  const [{ leagues, groups }, setShown] = useState(first)
  show = next => {
    setShown(before => ({ ...before, ...next }))
  }
  const counted = interleagueGroups(groups, leagues)
  const { view, leave, forget } = useInterleagueView()
  const balance = view(counted)
  return (
    <MoveScope arrangement={JSON.stringify([balance, groups.length])}>
      <InterleagueGamesTable
        handle={handle}
        heading={null}
        leagues={leagues}
        groups={counted}
        view={balance}
        emptyNote="Group divisions in step 4."
        gap={16}
        columnStyle={null}
        tableStyle={null}
        onGames={(...args) => {
          saved.push(args)
        }}
        onInterleague={(groupId, numbers) => {
          saved.push([groupId, numbers])
          setShown(before => ({
            ...before,
            groups: before.groups.map(each =>
              each.id === groupId
                ? {
                    ...each,
                    interleagueGames: { ...each.interleagueGames, ...numbers }
                  }
                : each
            )
          }))
        }}
        onLeave={leave}
        onForget={forget}
      />
    </MoveScope>
  )
}

const named = (testID: string): HTMLElement | null =>
  firstStanding(`[data-testid="${testID}"]`)
const words = (testID: string): string | undefined => {
  const node = named(testID)
  return node == null ? undefined : standingText(node)
}
const cell = (id: string): HTMLElement => named(`interleague-cell-${id}`)!
const labelled = (label: string): HTMLElement | null =>
  firstStanding(`[aria-label="${label}"]`)
const field = (): HTMLInputElement | null =>
  firstStanding<HTMLInputElement>('input')
const AUTO = 'Auto-calculate interleague games, Majors'

async function open(id: string): Promise<void> {
  await act(async () => {
    cell(id).click()
  })
  await settle(20)
}
async function type(value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(field(), value)
    field()!.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}
async function key(name: string, more = {}): Promise<void> {
  await act(async () => {
    field()!.dispatchEvent(
      new window.KeyboardEvent('keydown', {
        key: name,
        bubbles: true,
        cancelable: true,
        ...more
      })
    )
  })
  await settle(20)
}
async function pointer(name: string): Promise<void> {
  await act(async () => {
    window.dispatchEvent(new window.Event(name))
    await settle(20)
  })
}
/** Types a number in a cell, and leaves it. */
async function enter(id: string, value: string): Promise<void> {
  await open(id)
  await type(value)
  await key('Enter')
}

describe('the table of games and interleague games', () => {
  const was = Platform.OS
  afterEach(async () => {
    Platform.OS = was
    await unmount()
    saved = []
  })

  it('has three columns under each group’s name, and a row a league', async () => {
    await mount(<Page leagues={LEAGUES} groups={[MAJORS, MINORS]} />)
    const read = words('interleague-table')!
    for (const title of ['League', 'Majors', 'Minors', 'Westside', 'Northside'])
      expect(read).includes(title)
    for (const title of ['# Teams', '# Games', '# Interleague'])
      expect(read.split(title)).length(3)
    expect(labelled('Majors # Games')).not.equals(null)
    expect(
      propsOf<{ id: string }>(GroupEmblem).map(({ id }) => id)
    ).deep.equals(['west', 'east', 'north'])
    expect(labelled('Westside Majors, teams: 9')).not.equals(null)
    expect(labelled('Westside Majors, games: 20')).equals(cell('w1-games'))
    expect(labelled('Westside Majors, interleague games: 5')).equals(
      cell('w1-interleague')
    )
  })

  it('stacks a league’s divisions of one group, its row as high as they are', async () => {
    const counted = interleagueGroups([MAJORS, MINORS], LEAGUES)
    expect(leagueLines(LEAGUES, counted)).deep.equals([2, 1, 1])
    await mount(<Page leagues={LEAGUES} groups={[MAJORS, MINORS]} />)
    expect(labelled('Westside Majors B, teams: 0')).not.equals(null)
    expect(cell('w2-games').textContent).equals('12')
    // A dash in each of the group's columns.
    const none = standing('[aria-label="Northside, Majors: no division"]')
    expect(none.map(node => node.textContent)).deep.equals(['–', '–', '–'])
    expect(standing('[aria-label="Westside, Minors: no division"]')).length(3)
  })

  it('leaves a cell with Tab, Enter or either with Shift, and opens no other', async () => {
    await mount(<Page leagues={LEAGUES} groups={[MAJORS, MINORS]} />)
    const keys: Array<[string, object, string]> = [
      ['Tab', {}, '21'],
      ['Tab', { shiftKey: true }, '22'],
      ['Enter', {}, '23'],
      ['Enter', { shiftKey: true }, '24']
    ]
    for (const [name, more, value] of keys) {
      await open('w1-games')
      expect(field()).not.equals(null)
      await type(value)
      await key(name, more)
      expect(field(), name).equals(null)
      expect(saved.at(-1)).deep.equals(['w1', Number(value)])
    }
    await open('w1-games')
    await type('7')
    await key('Escape')
    expect(field()).equals(null)
    expect(saved).length(4)
  })

  it('says what a number may be, and keeps its cell open', async () => {
    await mount(<Page leagues={LEAGUES} groups={[MAJORS, MINORS]} />)
    for (const [id, text, refusal] of [
      ['w1-games', '201', '# Games: choose 0 to 200.'],
      ['w1-interleague', '41', '# Interleague: choose 0 to 40.'],
      ['w1-interleague', '', '# Interleague: choose 0 to 40.']
    ]) {
      await open(id)
      await type(text)
      await key('Enter')
      expect(standingText()).includes(refusal)
      expect(handle.current!.commit()).equals(false)
      await key('Escape')
    }
    expect(saved).deep.equals([])
  })

  for (const os of ['ios', 'android'] as const)
    it(`keeps the keyboard and the text for a number refused by Return on ${os}`, async () => {
      Platform.OS = os
      await mount(<Page leagues={LEAGUES} groups={[MAJORS, MINORS]} />)
      await open('w1-interleague')
      // As the phone calls it: a browser's field is blurred by its own Enter.
      const input = (): { submitBehavior: string; sent: () => void } => {
        const { submitBehavior, onSubmitEditing } = propsOf<{
          submitBehavior: string
          onSubmitEditing: () => void
        }>(TextInput).at(-1)!
        return { submitBehavior, sent: onSubmitEditing }
      }
      await type('99')
      expect(input().submitBehavior).equals('submit')
      await act(async () => {
        input().sent()
      })
      await settle(20)
      expect(standingText()).includes('# Interleague: choose 0 to 40.')
      const typed = field()!
      expect(document.activeElement).equals(typed)
      const { selectionStart, selectionEnd } = typed
      expect([selectionStart, selectionEnd]).deep.equals([0, 2])
      await type('7')
      await act(async () => {
        input().sent()
      })
      expect(document.activeElement).not.equals(typed)
      expect(field()).equals(null)
      expect(saved).deep.equals([['grp_majors', { w1: 7 }]])
    })

  it('names the division the engine leaves a team short in: the first as they were grouped', async () => {
    const leagues = [
      league('west', 'Westside', [division('w9', 'Nines', 5, 10)]),
      league('east', 'Eastside', [division('e9', 'Nines', 5, 10)]),
      league('north', 'Northside', [division('n9', 'Nines', 5, 10)])
    ]
    for (const [divisionIds, first] of [
      [['e9', 'w9', 'n9'], 'Eastside'],
      [['w9', 'e9', 'n9'], 'Westside']
    ] as const) {
      const nines = {
        ...group('grp_nines', 'Nines', { w9: 1, e9: 1, n9: 1 }),
        divisionIds: [...divisionIds]
      }
      await mount(<Page leagues={leagues} groups={[nines]} />)
      expect(standingText()).includes(`${first} Nines: 1 of its 5 teams`)
      await unmount()
    }
  })

  for (const [os, keyboard] of [
    ['ios', 'numbers-and-punctuation'],
    ['android', 'number-pad']
  ] as const)
    it(`closes with Return on ${os}, whose keyboard has one`, async () => {
      Platform.OS = os
      await mount(<Page leagues={LEAGUES} groups={[MAJORS, MINORS]} />)
      const { keyboardType, leaves } =
        propsOf<React.ComponentProps<typeof SpreadsheetCell>>(
          SpreadsheetCell
        )[0]
      expect({ keyboardType, leaves }).deep.equals({
        keyboardType: keyboard,
        leaves: true
      })
      await open('w1-games')
      expect(field()!.getAttribute('enterkeyhint')).equals('done')
      await type('7')
      await key('Enter')
      expect(field()).equals(null)
      expect(saved).deep.equals([['w1', 7]])
    })

  it('brings a button that gives the rest of the group an equal share, once', async () => {
    await mount(<Page leagues={LEAGUES} groups={[MAJORS, MINORS]} />)
    expect(labelled(AUTO)).equals(null)
    await enter('w1-interleague', '4')
    // 36 games over five teams: 7 leaves one, 8 leaves four.
    expect(words('interleague-auto-numbers')).equals('Eastside Majors 7')
    expect(labelled(AUTO)).not.equals(null)
    saved = []
    await press(AUTO)
    await settle(20)
    // A division with no teams keeps its number.
    expect(saved).deep.equals([['grp_majors', { e1: 7 }]])
    expect(cell('e1-interleague').textContent).includes('7')
    expect(cell('w2-interleague').textContent).equals('3')
    await settle(400)
    expect(labelled(AUTO)).equals(null)
  })

  it('brings none where it would change nothing, nor from a # Games cell', async () => {
    const even = group('grp_majors', 'Majors', { w1: 5, e1: 9 })
    await mount(<Page leagues={LEAGUES} groups={[even]} />)
    await enter('w1-interleague', '5')
    expect(labelled(AUTO)).equals(null)
    await enter('w1-interleague', '4')
    expect(labelled(AUTO)).not.equals(null)
    // Any cell that opens takes it away.
    await enter('w1-games', '19')
    await settle(400)
    expect(labelled(AUTO)).equals(null)
  })

  it('takes the button away with a division that joins or leaves the group', async () => {
    await mount(<Page leagues={LEAGUES} groups={[MAJORS]} />)
    await enter('w1-interleague', '4')
    expect(labelled(AUTO)).not.equals(null)
    await act(async () => {
      show({ groups: [group('grp_majors', 'Majors', { w1: 4, e1: 9 })] })
    })
    await settle(400)
    expect(labelled(AUTO)).equals(null)
  })

  it('has the button under its group’s columns, and across the card where a phone scrolls them', async () => {
    /** Whether the button is in what scrolls the cells sideways. */
    const inside = (): boolean => {
      let at = cell('w1-games')
      while (getComputedStyle(at).overflowX !== 'auto') at = at.parentElement!
      return at.contains(named('spreadsheet-foot'))
    }
    for (const [width, scrolls] of [
      [1200, true],
      [390, false]
    ] as const) {
      const back = fakeWindowSize({ width })
      try {
        await mount(<Page leagues={LEAGUES} groups={[MAJORS, MINORS]} />)
        await enter('w1-interleague', '4')
        expect(inside(), `${width}`).equals(scrolls)
        await unmount()
      } finally {
        back()
      }
    }
  })

  it('moves nothing under a pointer that is down, and says it once it is up', async () => {
    await mount(<Page leagues={LEAGUES} groups={[MAJORS, MINORS]} />)
    for (const ends of ['pointerup', 'pointercancel']) {
      await open('w1-interleague')
      await type(ends === 'pointerup' ? '6' : '7')
      await act(async () => {
        window.dispatchEvent(new window.Event('pointerdown'))
      })
      const before = words('interleague-warnings')
      await act(async () => {
        field()!.blur()
      })
      expect(labelled(AUTO)).equals(null)
      expect(words('interleague-warnings')).equals(before)
      await pointer(ends)
      expect(labelled(AUTO)).not.equals(null)
      expect(words('interleague-warnings')).not.equals(before)
    }
  })

  it('brings its button after a press whose end the browser’s menu took', async () => {
    await mount(<Page leagues={LEAGUES} groups={[MAJORS, MINORS]} />)
    await open('w1-interleague')
    await pointer('pointerdown')
    await pointer('contextmenu')
    await type('4')
    await key('Enter')
    expect(labelled(AUTO)).not.equals(null)
  })

  it('draws its page once for a press from one cell to another', async () => {
    await mount(<Page leagues={LEAGUES} groups={[MAJORS, MINORS]} />)
    await open('w1-interleague')
    const drawn = pages
    await act(async () => {
      window.dispatchEvent(new window.Event('pointerdown'))
    })
    await act(async () => {
      field()!.blur()
    })
    await open('e1-interleague')
    expect(pages).equals(drawn)
    await pointer('pointerup')
    expect(pages).equals(drawn + 1)
    expect(field()).not.equals(null)
  })

  it('brings no button where that press opened another cell', async () => {
    await mount(<Page leagues={LEAGUES} groups={[MAJORS, MINORS]} />)
    await open('w1-interleague')
    await type('6')
    await act(async () => {
      window.dispatchEvent(new window.Event('pointerdown'))
      field()!.blur()
    })
    await open('e1-interleague')
    await pointer('pointerup')
    expect(field()).not.equals(null)
    expect(labelled(AUTO)).equals(null)
  })

  it('says what is wrong in the yellow card, over a quiet line for a game less', async () => {
    const off = group('grp_minors', 'Minors', { e2: 3, n2: 2 })
    await mount(<Page leagues={LEAGUES} groups={[off, MAJORS]} />)
    expect(words('interleague-warnings')).equals(
      'Eastside Minors: 4 of its 4 teams will play 2 interleague games instead of 3.'
    )
    expect(named('interleague-notes')).equals(null)
    await act(async () => {
      show({
        groups: [off, group('grp_majors', 'Majors', { w1: 5, w2: 3, e1: 8 })]
      })
    })
    await settle(400)
    expect(words('interleague-notes')).equals(undefined)
    expect(words('interleague-warnings')).includes(
      'Westside Majors: 5 of its 9'
    )
    await act(async () => {
      show({
        groups: [off, group('grp_majors', 'Majors', { w1: 4, w2: 3, e1: 7 })]
      })
    })
    await settle(400)
    expect(words('interleague-notes')).equals(
      'Westside Majors: 1 of its 9 teams will play 3 interleague games instead of 4.'
    )
    expect(
      named('interleague-warnings')!.compareDocumentPosition(
        named('interleague-notes')!
      ) & window.Node.DOCUMENT_POSITION_FOLLOWING
    ).greaterThan(0)
    await act(async () => {
      show({ groups: [MAJORS, MINORS] })
    })
    await settle(400)
    expect(named('interleague-warnings')).equals(null)
    expect(named('interleague-notes')).equals(null)
  })

  for (const [failed, said, drawn] of [
    [false, 'not read yet', ''],
    [true, 'not read', 'Not read']
  ] as const)
    it(`changes and says nothing of a group one of whose leagues is ${said}, until it is read`, async () => {
      const unread = [
        LEAGUES[0],
        league('east', 'Eastside', undefined, failed),
        LEAGUES[2],
        league('south', 'Southside', [
          division('s1', 'Minors', 4, 10),
          division('s2', 'Minors B', 3, 10)
        ])
      ]
      const odd = group('grp_majors', 'Majors', { w1: 5, e1: 1 })
      const ready = group('grp_south', 'South', { s1: 1, s2: 1 })
      await mount(<Page leagues={unread} groups={[odd, ready]} />)
      const blank = standing(`[aria-label="Eastside, Majors: ${said}"]`)
      expect(blank.map(node => node.textContent)).deep.equals([drawn, '', ''])
      expect(
        ['w1-games', 'w1-interleague'].map(id =>
          cell(id).getAttribute('aria-disabled')
        )
      ).deep.equals(['true', 'true'])
      expect(cell('w1-interleague').textContent).equals('5')
      expect(standingText()).not.includes('Westside Majors asks')
      // The group beside it is read, and has all of it.
      expect(words('interleague-notes')).includes(
        'Southside Minors: 1 of its 4'
      )
      expect(standing('[aria-label="Eastside, South: no division"]')).length(3)
      await enter('s1-interleague', '3')
      expect(words('interleague-auto-numbers')).equals('Southside Minors B 4')
      await act(async () => {
        show({ leagues: [unread[0], LEAGUES[1], ...unread.slice(2)] })
      })
      await settle(400)
      expect(cell('w1-interleague').getAttribute('aria-disabled')).not.equals(
        'true'
      )
      expect(cell('e1-interleague').textContent).equals('1')
      expect(words('interleague-warnings')).includes(
        'Westside Majors asks for 45 interleague games, but Eastside Majors has only 5 to give.'
      )
    })

  it('keeps a group’s and a league’s cells as they were while they go', async () => {
    const undo = [preferMotion(false), layOutEach(() => 64)]
    try {
      await mount(<Page leagues={LEAGUES} groups={[MAJORS, MINORS]} />)
      const drawn = (id: string): string | null | undefined =>
        document.querySelector(`[data-testid="interleague-cell-${id}"]`)
          ?.textContent
      await act(async () => {
        show({ groups: [MAJORS] })
      })
      expect(drawn('e2-games')).equals('10')
      await settle(600)
      expect(drawn('e2-games')).equals(undefined)
      await act(async () => {
        show({
          leagues: LEAGUES.slice(0, 1),
          groups: [group('grp_majors', 'Majors', { w1: 5, w2: 3 })]
        })
      })
      expect(drawn('e1-games')).equals('20')
      await settle(600)
      expect(drawn('e1-games')).equals(undefined)
    } finally {
      for (const one of undo.reverse()) one()
    }
  })

  it('says where to group divisions while there is no group, and goes whole with the last', async () => {
    await mount(<Page leagues={LEAGUES} groups={[]} />)
    expect(standingText()).equals('Group divisions in step 4.')
    await act(async () => {
      show({ groups: [MAJORS] })
    })
    await settle(400)
    expect(standingText()).not.includes('step 4')
    expect(standingText()).includes('Westside')
    await act(async () => {
      show({ groups: [] })
    })
    await settle(400)
    expect(standingText()).equals('Group divisions in step 4.')
  })
})
