import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { type GameDivision, TeamStationClient } from '../../common/api'
import { asGameScheduling } from '../../common/gameApprovals'
import { BASEBALL_GAME_RULES } from '../../common/gameRules/forGame'
import { asGroupDetail, asPublicGroup } from '../../common/publicGroups'
import {
  animationsEnd,
  fill,
  find,
  goingOut,
  layOutAll,
  mount as mountElement,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { softballGame } from '../../test/softballRules'
import { HeaderSlotProvider } from '../components/headerSlot'
import { GameFormScreen, type GameSettingsResult } from './GameFormScreen'

/**
 * Counts in on Game Settings: a game between teams of two divisions counts
 * in either team's division, chosen here until the first pitch, and a saved
 * swap offers to follow the new home team's.
 */

const home = asPublicGroup({
  id: 'team_home',
  kind: 'team',
  name: 'Demo Hawks',
  imageUrl: null,
  locality: {
    city: 'Demo City',
    region: 'Demo Region',
    country: 'US',
    timezone: 'UTC',
    placeId: null
  }
})
const away = asPublicGroup({ ...home, id: 'team_away', name: 'Demo Eagles' })
const north = { divisionId: 'division_north', name: 'Demo North' }
const south = { divisionId: 'division_south', name: 'Demo South' }
const game = {
  homeTeamId: home.id,
  awayTeamId: away.id,
  divisionId: north.divisionId,
  startAt: '2027-03-02T18:00:00.000Z',
  timezone: 'UTC',
  exhibition: false,
  venue: 'Demo Field',
  outsideTournament: null,
  status: 'scheduled' as const
}

type Option = Omit<GameDivision['options'][number], 'canMove'>

/**
 * Where the Hawks-at-home game counts: North, the Hawks', or South. A caller
 * who may move it may move it to each option it does not count in.
 */
function answer(
  fields: Partial<Omit<GameDivision, 'options'>> & { options?: Option[] } = {}
): GameDivision {
  const {
    options = [
      { ...north, teamId: home.id },
      { ...south, teamId: away.id }
    ],
    ...rest
  } = fields
  const read = {
    divisionId: north.divisionId,
    canMove: true,
    movable: true,
    ...rest
  }
  return {
    ...read,
    options: options.map(option => ({
      ...option,
      canMove: read.canMove && option.divisionId !== read.divisionId
    }))
  }
}

/**
 * A game hosted in a third division, which the caller may move to South
 * only.
 */
const hosted: GameDivision = {
  divisionId: 'division_host',
  options: [
    { ...north, teamId: home.id, canMove: false },
    { ...south, teamId: away.id, canMove: true }
  ],
  canMove: true,
  movable: true
}

/** The same game, which the caller may move to North only. */
const hostedNorthOnly: GameDivision = {
  ...hosted,
  options: [
    { ...north, teamId: home.id, canMove: true },
    { ...south, teamId: away.id, canMove: false }
  ]
}

interface Fixture {
  client: TeamStationClient
  saved: GameSettingsResult[]
  moves: Array<[string, string]>
  reads: string[]
  /** Each group read, `kind:id`, and each read of the caller's own groups. */
  groupReads: string[]
  ownReads: number
  /** How many times the game's scheduling state was read. */
  scheduled: number
  swaps: unknown[]
  cancels: number
  /** What each read of the division answers, in turn; the last one stays. */
  divisions: Array<GameDivision | Error>
}

function fixture(divisions: Array<GameDivision | Error> = [answer()]): Fixture {
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  const f: Fixture = {
    client,
    saved: [],
    moves: [],
    reads: [],
    groupReads: [],
    ownReads: 0,
    scheduled: 0,
    swaps: [],
    cancels: 0,
    divisions
  }
  client.gameScheduling = async () => {
    f.scheduled += 1
    return asGameScheduling({
      // As the server answers once a move went through.
      game: { ...game, divisionId: f.moves.at(-1)?.[1] ?? game.divisionId },
      version: String(f.scheduled).repeat(64),
      canPropose: true,
      withdrawTeamIds: [home.id],
      administeredTeamIds: [home.id],
      canSwap: true,
      plays: { atBats: 0, innings: 0, playsDigest: 'digest', generation: 3 }
    })
  }
  client.group = async ref => {
    f.groupReads.push(`${ref.kind}:${ref.id}`)
    return asGroupDetail({
      nonMemberView: false,
      group: [home, away].find(group => group.id === ref.id) ?? home,
      parents: [],
      children: [],
      competingTeams: [],
      participatingDivisions: [],
      staff: [],
      games: [],
      canManage: true
    })
  }
  client.ownGroups = async () => {
    f.ownReads += 1
    return [home]
  }
  client.gameDivision = async gameId => {
    f.reads.push(gameId)
    const next = f.divisions.length > 1 ? f.divisions.shift()! : f.divisions[0]
    if (next instanceof Error) throw next
    return next
  }
  client.moveGameDivision = async (gameId, divisionId) => {
    f.moves.push([gameId, divisionId])
    return answer({ divisionId })
  }
  client.swapGameSides = async (_gameId, read) => {
    f.swaps.push(read)
    return {
      homeTeamId: away.id,
      awayTeamId: home.id,
      generation: 3,
      reset: { atBats: 0, innings: 0 },
      lineupsDigest: 'swapped'
    }
  }
  return f
}

function form(f: Fixture): React.ReactElement {
  return (
    <GameFormScreen
      client={f.client}
      mode={{ kind: 'edit', gameId: 'game_demo' }}
      onSaved={result => f.saved.push(result)}
      onCancel={() => {
        f.cancels += 1
      }}
    />
  )
}

async function mount(f: Fixture): Promise<void> {
  await mountElement(form(f))
  await settle()
}

/** Mounts the form under a header that lends its Back; reads who holds it. */
async function mountUnderHeader(
  f: Fixture
): Promise<() => (() => void) | null> {
  let back: (() => void) | null = null
  await mountElement(
    <HeaderSlotProvider
      headerHeight={48}
      onHandoff={() => undefined}
      onBackOverride={handler => {
        back = handler
      }}
    >
      {form(f)}
    </HeaderSlotProvider>
  )
  await settle()
  return () => back
}

function choice(name: string): HTMLElement {
  const found = find(`Counts in ${name}`)
  expect(found, name).not.equals(undefined)
  return found!
}
const checked = (name: string): boolean =>
  choice(name).getAttribute('aria-checked') === 'true'
const disabled = (label: string): boolean =>
  find(label)?.getAttribute('aria-disabled') === 'true'
/** The Counts in row's text: its label, choices, hint and error. */
const countsRow = (): string =>
  document.querySelector('[data-testid="counts-in"]')?.textContent ?? ''

const FIRST_PITCH = 'Counts in can change only before the first pitch.'
const UNSAVED =
  'Save or cancel your changes before changing where this game counts.'
const PROMPT = "Move this game to Demo Eagles's division too?"
const SWAPPED = 'Home and away swapped: Demo Eagles vs Demo Hawks'

describe('Counts in on Game Settings', () => {
  afterEach(unmount)

  it('shows a softball game’s rules, read again once the game counts in another division', async () => {
    const f = fixture()
    const read: string[] = []
    f.client.gameRules = async gameId => {
      read.push(gameId)
      return {
        locked: false,
        rules: softballGame({ homeRunLimit: read.length === 1 ? 3 : 7 }),
        summary: ''
      }
    }
    await mount(f)
    expect(read).deep.equals(['game_demo'])
    expect(text()).includes('Rule setiPride')
    expect(text()).includes('Home run limit3')
    await press('Counts in Demo South')
    await settle()
    expect(f.moves).deep.equals([['game_demo', south.divisionId]])
    expect(read).deep.equals(['game_demo', 'game_demo'])
    expect(text()).includes('Home run limit7')
  })
  it('takes the rules away once the game counts in a Baseball division', async () => {
    const f = fixture()
    let reads = 0
    f.client.gameRules = async () => ({
      locked: false,
      rules: reads++ === 0 ? softballGame() : BASEBALL_GAME_RULES,
      summary: ''
    })
    await mount(f)
    expect(text()).includes('Rule setiPride')
    await press('Counts in Demo South')
    await settle(600)
    expect(reads).equals(2)
    expect(text()).not.includes('Rule set')
    expect(text()).not.includes('Home run limit')
  })

  it('shows the rules to a scorekeeper, who administers neither team', async () => {
    const f = fixture()
    f.client.ownGroups = async () => []
    f.client.gameScheduling = async () =>
      asGameScheduling({
        game,
        version: '1'.repeat(64),
        canPropose: false,
        withdrawTeamIds: [],
        administeredTeamIds: [],
        canSwap: true,
        plays: { atBats: 0, innings: 0, playsDigest: 'digest', generation: 3 }
      })
    f.client.gameRules = async () => ({
      locked: false,
      rules: softballGame({ homeRunLimit: 3 }),
      summary: ''
    })
    await mount(f)
    expect(text()).includes('Rule setiPride')
    expect(text()).includes('Home run limit3')
  })

  it('shows both divisions, the home team’s first, with the game’s selected', async () => {
    const f = fixture()
    await mount(f)
    expect(f.reads).deep.equals(['game_demo'])
    // Labelled in capitals, as the form's other fields are.
    expect(text()).includes('COUNTS IN')
    // One radio group, named, as the app's other radio pills are.
    const group = document.querySelector<HTMLElement>(
      '[role="radiogroup"][aria-label="Counts in"]'
    )
    expect(group).not.equals(null)
    const radios = [
      ...group!.querySelectorAll<HTMLElement>('[role="radio"]')
    ].map(node => node.getAttribute('aria-label'))
    expect(radios).deep.equals(['Counts in Demo North', 'Counts in Demo South'])
    expect(checked('Demo North')).equals(true)
    expect(checked('Demo South')).equals(false)
    expect(disabled('Counts in Demo South')).equals(false)
    expect(text()).not.includes(FIRST_PITCH)
    expect(text()).not.includes(UNSAVED)
  })

  it('lists two long division names as rows, whole, the chosen one marked', async () => {
    const longNorth = `Demo North ${'Spring Recreational Coed Softball '.repeat(3)}Twelve and Under`
    const longSouth = `Demo South ${'Spring Recreational Coed Softball '.repeat(3)}Fourteen and Under`
    const f = fixture([
      answer({
        options: [
          { ...north, name: longNorth, teamId: home.id },
          { ...south, name: longSouth, teamId: away.id }
        ]
      })
    ])
    await mount(f)
    for (const name of [longNorth, longSouth]) {
      const label = choice(name)
      // The whole name, never cut to an ellipsis or a single line.
      expect(label.textContent).equals(name)
      const text = label.querySelector<HTMLElement>('div[dir], span, div')
      const style = getComputedStyle(text ?? label)
      expect(style.whiteSpace).not.equals('nowrap')
      expect(style.textOverflow).not.equals('ellipsis')
      // A picker's row: a line of its own and no filled pill.
      expect(getComputedStyle(label).flexDirection).equals('row')
      expect(getComputedStyle(label).minHeight).equals('48px')
      expect(getComputedStyle(label).backgroundColor).oneOf([
        '',
        'rgba(0, 0, 0, 0)',
        'transparent'
      ])
    }
    const group = document.querySelector<HTMLElement>(
      '[role="radiogroup"][aria-label="Counts in"]'
    )
    expect(getComputedStyle(group!).flexDirection).equals('column')
    // A RadioMark on each row, on for the one the game counts in.
    const marks = (testID: string): HTMLElement[] => [
      ...group!.querySelectorAll<HTMLElement>(`[data-testid="${testID}"]`)
    ]
    expect(marks('counts-mark-on')).length(1)
    expect(choice(longNorth).contains(marks('counts-mark-on')[0])).equals(true)
    expect(marks('counts-mark')).length(1)
    expect(choice(longSouth).contains(marks('counts-mark')[0])).equals(true)
    expect(checked(longNorth)).equals(true)
    // A row moves the game as a pill does.
    await press(`Counts in ${longSouth}`)
    await settle()
    expect(f.moves).deep.equals([['game_demo', south.divisionId]])
  })

  it('keeps two short division names as pills side by side, with no marks', async () => {
    await mount(fixture())
    const group = document.querySelector<HTMLElement>(
      '[role="radiogroup"][aria-label="Counts in"]'
    )
    expect(getComputedStyle(group!).flexDirection).equals('row')
    expect(group!.querySelectorAll('[data-testid^="counts-mark"]')).length(0)
  })

  for (const [what, read] of [
    ['one option', answer({ options: [{ ...north, teamId: home.id }] })],
    [
      'both options in one division',
      answer({
        options: [
          { ...north, teamId: home.id },
          { ...north, teamId: away.id }
        ]
      })
    ],
    ['no option', answer({ divisionId: null, options: [] })],
    ['a failed read', new Error('Demo division read failed')]
  ] as const)
    it(`shows no Counts in for ${what}`, async () => {
      const f = fixture([read])
      await mount(f)
      expect(find('Swap home and away')).not.equals(undefined)
      expect(find('Counts in Demo North')).equals(undefined)
      expect(text()).not.includes('COUNTS IN')
      expect(text()).not.includes('Demo division read failed')
    })

  it('moves the game when the other division is chosen, and reloads it', async () => {
    const f = fixture([answer(), answer({ divisionId: south.divisionId })])
    await mount(f)
    const groupReads = f.groupReads.length
    // The division it counts in already asks for nothing.
    await press('Counts in Demo North')
    expect(f.moves).length(0)
    await press('Counts in Demo South')
    await settle()
    expect(f.moves).deep.equals([['game_demo', south.divisionId]])
    // The move's own answer says where it counts: no read of it, nor of the
    // teams or the caller's groups, which a move does not change. Only the
    // game's version and its new division are read again.
    expect(f.reads).deep.equals(['game_demo'])
    expect(f.scheduled).equals(2)
    expect(f.groupReads.slice(groupReads)).deep.equals([
      `division:${south.divisionId}`
    ])
    expect(f.ownReads).equals(1)
    expect(checked('Demo South')).equals(true)
    expect(checked('Demo North')).equals(false)
    expect(f.saved).length(0)
  })

  it('reads where the game counts beside its scheduling state, not after it', async () => {
    const f = fixture()
    let scheduled: (() => void) | undefined
    const read = f.client.gameScheduling.bind(f.client)
    f.client.gameScheduling = async gameId => {
      await new Promise<void>(resolve => {
        scheduled = resolve
      })
      return await read(gameId)
    }
    await mountElement(form(f))
    expect(f.reads).deep.equals(['game_demo'])
    scheduled!()
    await settle()
    expect(checked('Demo North')).equals(true)
    expect(f.reads).deep.equals(['game_demo'])
  })

  it('shows a move on its way beside Counts in, not on Save', async () => {
    const f = fixture([answer(), answer({ divisionId: south.divisionId })])
    let answered: (() => void) | undefined
    f.client.moveGameDivision = async (gameId, divisionId) => {
      f.moves.push([gameId, divisionId])
      await new Promise<void>(resolve => {
        answered = resolve
      })
      return answer({ divisionId })
    }
    await mount(f)
    await press('Counts in Demo South')
    const row = document.querySelector('[data-testid="counts-in"]')!
    expect(row.querySelector('[role="progressbar"]')).not.equals(null)
    expect(disabled('Counts in Demo North')).equals(true)
    const save = find('Save')
    expect(save?.getAttribute('aria-busy')).not.equals('true')
    expect(save?.getAttribute('aria-disabled')).equals('true')
    answered!()
    await settle()
    expect(checked('Demo South')).equals(true)
    // The spinner is Reanimated's copy by now, fading where it stood.
    const fading = document.querySelector('[role="progressbar"]')
    expect(fading?.closest('[data-testid="counts-in"]')).not.equals(null)
    await animationsEnd()
    expect(document.querySelector('[role="progressbar"]')).equals(null)
  })

  it('offers only the divisions the caller may move the game to', async () => {
    const f = fixture([hosted])
    await mount(f)
    expect(checked('Demo North')).equals(false)
    expect(checked('Demo South')).equals(false)
    expect(disabled('Counts in Demo North')).equals(true)
    expect(disabled('Counts in Demo South')).equals(false)
    await press('Counts in Demo North')
    expect(f.moves).length(0)
    await press('Counts in Demo South')
    await settle()
    expect(f.moves).deep.equals([['game_demo', south.divisionId]])
  })

  it('keeps the choices read-only after the first pitch, and says why', async () => {
    const f = fixture([answer({ movable: false })])
    await mount(f)
    expect(disabled('Counts in Demo South')).equals(true)
    expect(text()).includes(FIRST_PITCH)
    await press('Counts in Demo South')
    expect(f.moves).length(0)
  })

  it('shows a caller who may not move it where it counts, without a hint', async () => {
    const f = fixture([answer({ canMove: false })])
    await mount(f)
    expect(checked('Demo North')).equals(true)
    expect(disabled('Counts in Demo South')).equals(true)
    expect(disabled('Counts in Demo North')).equals(true)
    expect(text()).not.includes(FIRST_PITCH)
    expect(text()).not.includes(UNSAVED)
    await press('Counts in Demo South')
    expect(f.moves).length(0)
  })

  it('waits for an unsaved change to be saved or undone', async () => {
    const f = fixture()
    await mount(f)
    await fill('Date', '2027-03-05')
    expect(disabled('Counts in Demo South')).equals(true)
    expect(text()).includes(UNSAVED)
    await press('Counts in Demo South')
    expect(f.moves).length(0)
    await fill('Date', '2027-03-02')
    expect(disabled('Counts in Demo South')).equals(false)
    expect(text()).not.includes(UNSAVED)
  })

  it('shows a refused move and keeps the selection', async () => {
    const f = fixture()
    f.client.moveGameDivision = async (gameId, divisionId) => {
      f.moves.push([gameId, divisionId])
      throw new Error(
        'Only an administrator of Demo South may move a game into it'
      )
    }
    await mount(f)
    await press('Counts in Demo South')
    await settle()
    expect(f.moves).length(1)
    // Under the choices, where the move was asked for.
    expect(countsRow()).includes(
      'Only an administrator of Demo South may move a game into it'
    )
    expect(find('Reload game settings')).equals(undefined)
    expect(checked('Demo North')).equals(true)
    expect(disabled('Counts in Demo South')).equals(false)
    expect(f.reads).length(1)
    // The next try shrinks the line away, its words still in it.
    await layOutAll()
    f.client.moveGameDivision = async () => await new Promise(() => undefined)
    await press('Counts in Demo South')
    expect(goingOut('Only an administrator of Demo South')).equals(true)
  })

  it('asks after a saved swap whether the game follows the new home team, and moves it', async () => {
    const f = fixture()
    await mount(f)
    await press('Swap home and away')
    await press('Save')
    expect(text()).includes(PROMPT)
    expect(goingOut('Save'), 'Save fades out under the prompt').equals(true)
    await settle()
    expect(f.swaps).length(1)
    expect(f.reads).length(2)
    expect(text()).includes(PROMPT)
    expect(find('Move to Demo South')).not.equals(undefined)
    // Move is the one filled button: Save is gone while the prompt asks.
    expect(find('Save')).equals(undefined)
    // Counts in waits for the answer, with no hint of unsaved changes.
    expect(disabled('Counts in Demo South')).equals(true)
    expect(countsRow()).not.includes(UNSAVED)
    // So does the rest of the form: only the prompt acts.
    expect(disabled('Swap home and away')).equals(true)
    expect(disabled('Withdraw Demo Hawks')).equals(true)
    expect(
      document
        .querySelector('[data-testid="event-schedule-date"]')
        ?.getAttribute('aria-disabled')
    ).equals('true')
    expect(f.saved).length(0)
    await press('Move to Demo South')
    await settle()
    expect(f.moves).deep.equals([['game_demo', south.divisionId]])
    expect(f.saved).deep.equals([
      {
        id: 'game_demo',
        status: 'accepted',
        gameId: 'game_demo',
        notice: `${SWAPPED}. Counts in Demo South.`
      }
    ])
  })

  it('closes with the swap’s notice on Not now, and moves nothing', async () => {
    const f = fixture()
    await mount(f)
    await press('Swap home and away')
    await press('Save')
    await settle()
    await press('Not now')
    expect(f.moves).length(0)
    expect(f.saved).deep.equals([
      {
        id: 'game_demo',
        status: 'accepted',
        gameId: 'game_demo',
        notice: SWAPPED
      }
    ])
  })

  it('answers the prompt as Not now on Cancel, keeping the swap’s notice', async () => {
    const f = fixture()
    await mount(f)
    await press('Swap home and away')
    await press('Save')
    await settle()
    expect(text()).includes(PROMPT)
    await press('Cancel')
    expect(f.cancels).equals(0)
    expect(f.moves).length(0)
    expect(f.saved).deep.equals([
      {
        id: 'game_demo',
        status: 'accepted',
        gameId: 'game_demo',
        notice: SWAPPED
      }
    ])
  })

  for (const [what, fresh] of [
    ['the fresh read fails', new Error('Demo division read failed')],
    [
      'the new home team plays in the game’s division',
      answer({ divisionId: south.divisionId })
    ],
    ['the caller may not move it', answer({ canMove: false })],
    [
      'the caller may not move it to the new home team’s division',
      hostedNorthOnly
    ],
    ['the game has begun', answer({ movable: false })]
  ] as const)
    it(`closes right after the swap when ${what}`, async () => {
      const f = fixture([answer(), fresh])
      await mount(f)
      await press('Swap home and away')
      await press('Save')
      await settle()
      expect(f.swaps).length(1)
      expect(f.reads).length(2)
      expect(text()).not.includes(PROMPT)
      expect(f.moves).length(0)
      expect(f.saved).deep.equals([
        {
          id: 'game_demo',
          status: 'accepted',
          gameId: 'game_demo',
          notice: SWAPPED
        }
      ])
    })

  for (const [what, loaded] of [
    ['the caller may not move it', answer({ canMove: false })],
    [
      'both teams play in the game’s division',
      answer({
        options: [
          { ...north, teamId: home.id },
          { ...north, teamId: away.id }
        ]
      })
    ],
    ['the game has no division', answer({ divisionId: null, options: [] })]
  ] as const)
    it(`closes after the swap without reading again when ${what}`, async () => {
      const f = fixture([loaded])
      await mount(f)
      await press('Swap home and away')
      await press('Save')
      await settle()
      expect(f.swaps).length(1)
      expect(f.reads).length(1)
      expect(text()).not.includes(PROMPT)
      expect(f.saved).deep.equals([
        {
          id: 'game_demo',
          status: 'accepted',
          gameId: 'game_demo',
          notice: SWAPPED
        }
      ])
    })

  it('keeps Move and Not now after a refused move from the prompt', async () => {
    const f = fixture()
    f.client.moveGameDivision = async (gameId, divisionId) => {
      f.moves.push([gameId, divisionId])
      throw new Error(
        'A game can move to another division only before the first pitch'
      )
    }
    await mount(f)
    await press('Swap home and away')
    await press('Save')
    await settle()
    await press('Move to Demo South')
    await settle()
    expect(f.moves).length(1)
    expect(text()).includes(
      'A game can move to another division only before the first pitch'
    )
    // In the prompt, not under Counts in.
    expect(countsRow()).not.includes('A game can move')
    expect(find('Move to Demo South')).not.equals(undefined)
    expect(find('Not now')).not.equals(undefined)
    expect(f.saved).length(0)
  })

  it('opens the swap prompt without an earlier refusal from Counts in', async () => {
    const f = fixture()
    f.client.moveGameDivision = async (gameId, divisionId) => {
      f.moves.push([gameId, divisionId])
      throw new Error('Demo move refused')
    }
    await mount(f)
    await press('Counts in Demo South')
    await settle()
    expect(countsRow()).includes('Demo move refused')
    await press('Swap home and away')
    await press('Save')
    await settle()
    expect(text()).includes(PROMPT)
    expect(text()).not.includes('Demo move refused')
  })

  it('spins only Move while the prompt’s move is on its way', async () => {
    const f = fixture()
    let answered: (() => void) | undefined
    f.client.moveGameDivision = async (gameId, divisionId) => {
      f.moves.push([gameId, divisionId])
      await new Promise<void>(resolve => {
        answered = resolve
      })
      return answer({ divisionId })
    }
    await mount(f)
    await press('Swap home and away')
    await press('Save')
    await settle()
    await press('Move to Demo South')
    // One spinner, Move's, and no Save beside it.
    expect(document.querySelectorAll('[role="progressbar"]')).length(1)
    expect(find('Save')).equals(undefined)
    expect(disabled('Not now')).equals(true)
    answered!()
    await settle()
    expect(f.saved).length(1)
  })

  it('closes with the swap’s notice on the header’s Back', async () => {
    const f = fixture()
    const back = await mountUnderHeader(f)
    // Before the swap, Back leaves the screen as it always does.
    expect(back()).equals(null)
    await press('Swap home and away')
    await press('Save')
    await settle()
    expect(text()).includes(PROMPT)
    back()!()
    expect(f.cancels).equals(0)
    expect(f.moves).length(0)
    expect(f.saved).deep.equals([
      {
        id: 'game_demo',
        status: 'accepted',
        gameId: 'game_demo',
        notice: SWAPPED
      }
    ])
  })

  it('holds the header’s Back while the prompt’s move is on its way', async () => {
    const f = fixture()
    let answered: (() => void) | undefined
    f.client.moveGameDivision = async (gameId, divisionId) => {
      f.moves.push([gameId, divisionId])
      await new Promise<void>(resolve => {
        answered = resolve
      })
      return answer({ divisionId })
    }
    const back = await mountUnderHeader(f)
    await press('Swap home and away')
    await press('Save')
    await settle()
    await press('Move to Demo South')
    back()!()
    expect(f.saved).length(0)
    answered!()
    await settle()
    expect(f.saved.map(result => result.notice)).deep.equals([
      `${SWAPPED}. Counts in Demo South.`
    ])
  })

  it('reads nothing of divisions when creating a game', async () => {
    const f = fixture()
    await mountElement(
      <GameFormScreen
        client={f.client}
        mode={{ kind: 'create', source: { kind: 'team', id: home.id } }}
        onSaved={result => f.saved.push(result)}
        onCancel={() => {}}
      />
    )
    await settle()
    expect(text()).includes('Create Game')
    expect(f.reads).length(0)
    expect(text()).not.includes('COUNTS IN')
  })
})
