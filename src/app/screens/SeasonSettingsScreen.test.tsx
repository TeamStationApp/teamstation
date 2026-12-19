import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, Profiler } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import type { DivisionPair } from '../../common/gameRules/pairs'
import { resolveGameRules } from '../../common/gameRules/resolve'
import type { GroupRef } from '../../common/groupCreation'
import { asSeasonDetail, type SeasonDetail } from '../../common/seasons'
import { seasonPeriodLabel } from '../../common/seasonTimeFrames'
import { servedGameRules } from '../../common/servedGameRules'
import { propsOf } from '../../test/fiberProps'
import { preferMotion } from '../../test/gameFormDom'
import { CardDivider } from '../components/Card'
import {
  DateRangeRow,
  type DateRangeRowProps
} from '../components/DateRangeRow'
import { ListCard } from '../components/ListCard'
import { Reveal, type RevealProps } from '../components/Reveal'
import { SceneShownProvider } from '../components/sceneShown'
import { ThemeProvider } from '../theme/ThemeContext'
import { DivisionPairsCard } from './DivisionPairsCard'
import { gameRulesRowLabel } from './gameRulesDraft'
import { SeasonSettingsScreen } from './SeasonSettingsScreen'

let root: Root | undefined
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  document.body.replaceChildren()
})

const settle = async (ms = 20): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}
const text = (): string => document.body.textContent ?? ''
function button(label: string): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
    node => (node.getAttribute('aria-label') ?? node.textContent) === label
  )
}
async function press(label: string): Promise<void> {
  const node = button(label)
  expect(node, label).not.equals(undefined)
  await act(async () => {
    node!.click()
  })
  await settle()
}
async function fill(label: string, value: string): Promise<void> {
  const input = document.querySelector<HTMLInputElement>(
    `input[aria-label="${label}"]`
  )!
  expect(input, label).not.equals(null)
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}

/** What the Game Rules rows opened, with the seed each was given. */
let gameRulesOpened: unknown[] = []
const RESOLVED = servedGameRules(
  resolveGameRules([{ level: 'league', stored: { preset: 'ipride.A' } }])
)

const season = (
  divisions: number,
  canManage = true,
  rules: { pairs?: DivisionPair[] | null; names?: string[] } = {}
): SeasonDetail =>
  asSeasonDetail({
    id: 'szn_spring',
    name: 'Spring 2027',
    startsOn: '2027-03-01',
    endsOn: '2027-05-31',
    timezone: 'UTC',
    leagueId: 'lea_demo',
    divisions: Array.from({ length: divisions }, (unused, i) => ({
      id: `sea_${i}`,
      name: rules.names?.[i] ?? `Division ${i}`,
      logoUrl: null,
      leaguePictureUrl: null,
      teams: 0
    })),
    league: { id: 'lea_demo', name: 'Demo League', logoUrl: null },
    canManage,
    ...(canManage
      ? { gameRules: null, divisionPairs: rules.pairs ?? null }
      : {}),
    resolvedGameRules: RESOLVED
  })

interface Fake {
  client: TeamStationClient
  calls: unknown[][]
  /** How many reads were made. */
  reads: number
  fail: { read: boolean; write: boolean }
  /** What a failed read throws, when not a plain error. */
  readError?: Error
  /** When set, a read answers what it found only once this settles. */
  readHold?: Promise<void>
  /** When set, a write whose fields name one of these waits for it. */
  writeHold?: { field: string; until: Promise<void> }
}
function fake(shown: SeasonDetail): Fake {
  let held = shown
  const f: Fake = {
    client: undefined as unknown as TeamStationClient,
    calls: [],
    reads: 0,
    fail: { read: false, write: false }
  }
  f.client = {
    season: async () => {
      f.reads++
      if (f.fail.read) throw f.readError ?? new Error('No such season')
      const found = held
      await f.readHold
      return found
    },
    updateSeason: async (
      id: string,
      fields: { name?: string; startsOn?: string; endsOn?: string }
    ) => {
      f.calls.push(['update', id, fields])
      if (f.fail.write) throw new Error('That name is taken')
      held = { ...held, ...fields }
      const answer = held
      if (f.writeHold != null && Object.hasOwn(fields, f.writeHold.field))
        await f.writeHold.until
      return answer
    },
    /** Sets what the next read answers, as another writer would. */
    hold: (next: SeasonDetail) => {
      held = next
    },
    deleteSeason: async (id: string) => {
      f.calls.push(['delete', id])
      if (f.fail.write) throw new Error('Move or remove its divisions first')
    }
  } as unknown as TeamStationClient
  return f
}

function screen(
  f: Fake,
  deleted: GroupRef[],
  shown: boolean
): React.ReactElement {
  return (
    <ThemeProvider>
      <SceneShownProvider value={shown}>
        <SeasonSettingsScreen
          client={f.client}
          seasonId="szn_spring"
          onDeleted={league => deleted.push(league)}
          onOpenGameRules={(id, seed) => gameRulesOpened.push([id, seed])}
        />
      </SceneShownProvider>
    </ThemeProvider>
  )
}
async function mount(f: Fake, deleted: GroupRef[] = []): Promise<void> {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(screen(f, deleted, true))
  })
  await settle()
}
/** Covered by another screen, then shown again: it reads again. */
async function showAgain(f: Fake): Promise<void> {
  await act(async () => {
    root!.render(screen(f, [], false))
  })
  await act(async () => {
    root!.render(screen(f, [], true))
  })
  await settle()
}
const nameField = (): HTMLInputElement | null =>
  document.querySelector<HTMLInputElement>('input[aria-label="Season name"]')

describe('Season settings', () => {
  it('saves its name, and its dates from the Time frame row', async () => {
    const f = fake(season(2))
    await mount(f)
    expect(text()).includes('Season Settings')
    const name = document.querySelector<HTMLInputElement>(
      'input[aria-label="Season name"]'
    )!
    expect(name.value).equals('Spring 2027')
    expect(button('Save name')!.getAttribute('aria-disabled')).equals('true')
    f.fail.write = true
    await fill('Season name', 'Spring Ball')
    await press('Save name')
    expect(text()).includes('That name is taken')
    f.fail.write = false
    await press('Save name')
    expect(f.calls.at(-1)).deep.equals([
      'update',
      'szn_spring',
      { name: 'Spring Ball' }
    ])
    expect(text()).includes('Name saved')
    // The dates' row reads them, and its calendar saves a new range.
    await press(`Time frame: ${seasonPeriodLabel('2027-03-01', '2027-05-31')}`)
    await act(async () => {
      document
        .querySelector<HTMLElement>('[role="radio"][aria-label="Fall 2027"]')!
        .click()
    })
    await press('Use this range')
    // The row takes them once it has faded out (Reduce Motion is on here).
    await settle(300)
    expect(f.calls.at(-1)).deep.equals([
      'update',
      'szn_spring',
      { startsOn: '2027-09-01', endsOn: '2027-11-30' }
    ])
    expect(text()).includes('Dates saved')
    expect(
      button(`Time frame: ${seasonPeriodLabel('2027-09-01', '2027-11-30')}`)
    ).not.equals(undefined)
  })

  it('says its note in the Time frame row, and refused dates under it', async () => {
    const f = fake(season(2))
    await mount(f)
    const row = (): DateRangeRowProps =>
      propsOf<DateRangeRowProps>(DateRangeRow)[0]
    expect(row().notes).deep.equals([
      'Its divisions take these dates, unless one overrides them. Editing them does not move scheduled games.'
    ])
    const dividers = propsOf(CardDivider).length
    const choose = async (): Promise<void> => {
      await act(async () => {
        row().onChoose({ startsOn: '2027-09-01', endsOn: '2027-11-30' })
      })
      await settle()
    }
    const alerts = (): Element[] => [
      ...document.querySelectorAll('[role="alert"]')
    ]
    f.fail.write = true
    await choose()
    expect(alerts().map(node => node.textContent)).deep.equals([
      'That name is taken'
    ])
    // After the row, in its place in the card, on its inset.
    expect(
      document
        .querySelector('[aria-label^="Time frame: "]')!
        .compareDocumentPosition(alerts()[0]) & Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    expect(propsOf(CardDivider).length).equals(dividers)
    const inset = getComputedStyle(alerts()[0].parentElement!)
    expect([inset.paddingTop, inset.paddingLeft]).deep.equals(['0px', '16px'])
    // A read clears it, and so does the save that goes through.
    await showAgain(f)
    expect(alerts()).deep.equals([])
    await choose()
    expect(alerts()).length(1)
    f.fail.write = false
    await choose()
    expect(alerts()).deep.equals([])
    await settle(300)
    expect(text()).includes('Dates saved')
  })

  it('with Reduce Motion on, takes new dates while the row is faded out', async () => {
    const putBack = preferMotion(true)
    try {
      const f = fake(season(2))
      await mount(f)
      const row = (): DateRangeRowProps =>
        propsOf<DateRangeRowProps>(DateRangeRow)[0]
      await act(async () => {
        row().onChoose({ startsOn: '2027-09-01', endsOn: '2027-11-30' })
      })
      expect(row().startsOn).equals('2027-03-01')
      expect(text()).not.includes('Dates saved')
      await settle(300)
      expect(row().startsOn).equals('2027-09-01')
      expect(text()).includes('Dates saved')
    } finally {
      putBack()
    }
  })

  it('draws its saved line in a Reveal, which with Reduce Motion moves what is below it once', async () => {
    const putBack = preferMotion(true)
    const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    try {
      const f = fake(season(2))
      await mount(f)
      const line = (): RevealProps =>
        propsOf<RevealProps>(Reveal).find(
          ({ testID }) => testID === 'season-settings-notice'
        )!
      // An `Expanding` eases its height even so, and Delete season's fade to
      // its new place would start over on every frame of that.
      expect(line().shown).equals(false)
      Object.defineProperty(Platform, 'OS', { ...os, value: 'ios' })
      await fill('Season name', 'Spring Ball')
      await press('Save name')
      expect(line().shown).equals(true)
      expect(text()).includes('Name saved')
      // The dates' row is one that moves in the card itself: a phone fades no
      // move of a view that only goes along with its parent.
      const card = propsOf<{ children?: React.ReactNode }>(ListCard)[0]
      const row = React.Children.toArray(card.children).at(-1)
      expect(
        (row as React.ReactElement<{ layout?: unknown }>).props.layout
      ).not.equals(undefined)
    } finally {
      Object.defineProperty(Platform, 'OS', os)
      putBack()
    }
  })

  it('refuses Delete season while it has divisions, and says why', async () => {
    const f = fake(season(1))
    const deleted: GroupRef[] = []
    await mount(f, deleted)
    expect(text()).includes('Move or remove its divisions first')
    const remove = button('Delete season')!
    expect(remove.getAttribute('aria-disabled')).equals('true')
    await press('Delete season')
    expect(f.calls).deep.equals([])
    expect(deleted).deep.equals([])
  })

  it('asks before it deletes an empty season, then returns to its league', async () => {
    const f = fake(season(0))
    const deleted: GroupRef[] = []
    await mount(f, deleted)
    expect(text()).not.includes('Move or remove its divisions first')
    // One tap only asks; Cancel deletes nothing.
    await press('Delete season')
    expect(text()).includes('Delete Spring 2027?')
    expect(text()).includes('the players added to it go with it')
    expect(text()).includes('This cannot be undone.')
    expect(f.calls).deep.equals([])
    await press('Cancel')
    // The sheet slides back down before it goes.
    await settle(500)
    expect(text()).not.includes('Delete Spring 2027?')
    expect(f.calls).deep.equals([])
    // A refusal is said in the confirmation, which stays to try again.
    f.fail.write = true
    await press('Delete season')
    await press('Delete')
    expect(text()).includes('Move or remove its divisions first')
    expect(text()).includes('Delete Spring 2027?')
    expect(deleted).deep.equals([])
    f.fail.write = false
    await press('Delete')
    expect(f.calls).deep.equals([
      ['delete', 'szn_spring'],
      ['delete', 'szn_spring']
    ])
    expect(deleted).deep.equals([{ kind: 'league', id: 'lea_demo' }])
  })

  it('says why it could not load, and retries', async () => {
    const f = fake(season(0))
    f.fail.read = true
    await mount(f)
    expect(text()).includes('No such season')
    f.fail.read = false
    await press('Retry season')
    expect(nameField()?.value).equals('Spring 2027')
  })

  it('keeps a name being typed when it reads again', async () => {
    const f = fake(season(0))
    await mount(f)
    await fill('Season name', 'Spring Ba')
    // The dates' screen, and Back: the read does not put the old name back.
    await showAgain(f)
    expect(nameField()?.value).equals('Spring Ba')
    await press('Save name')
    expect(f.calls).deep.equals([
      ['update', 'szn_spring', { name: 'Spring Ba' }]
    ])
    expect(nameField()?.value).equals('Spring Ba')
    // A name left as it was follows the read: renamed elsewhere.
    await f.client.updateSeason('szn_spring', { name: 'Spring League' })
    await showAgain(f)
    expect(nameField()?.value).equals('Spring League')
  })

  it('offers nothing to change to anyone but the league’s admins', async () => {
    const f = fake(season(0, false))
    await mount(f)
    expect(text()).includes(
      'Only a current administrator can change these settings.'
    )
    expect(nameField()).equals(null)
    for (const gone of ['Save name', 'Delete season'])
      expect(button(gone), gone).equals(undefined)
  })

  it('keeps the form under a failed read again, with its error and Retry', async () => {
    const f = fake(season(0))
    await mount(f)
    await fill('Season name', 'Spring Ba')
    // The read on its return answers 503: the form and the name typed stay.
    f.fail.read = true
    f.readError = new HttpError('unavailable', 'No such season')
    await showAgain(f)
    expect(text()).includes('No such season')
    expect(nameField()?.value).equals('Spring Ba')
    expect(button('Delete season')).not.equals(undefined)
    f.fail.read = false
    await press('Retry season')
    expect(nameField()?.value).equals('Spring Ba')
    expect(text()).not.includes('No such season')
    expect(button('Retry season')).equals(undefined)
  })

  // Deleted elsewhere (404), or no longer an admin (403).
  for (const code of ['notFound', 'forbidden'] as const)
    it(`shows a failed read again in the form’s place: ${code}`, async () => {
      const f = fake(season(0))
      await mount(f)
      expect(button('Delete season')).not.equals(undefined)
      // The read on its return is refused.
      f.fail.read = true
      f.readError = new HttpError(code, 'No such season')
      await showAgain(f)
      expect(text()).includes('No such season')
      // The form fades out under it, and is then gone.
      await settle(500)
      expect(nameField()).equals(null)
      expect(button('Delete season')).equals(undefined)
      expect(button('Retry season')).not.equals(undefined)
      f.fail.read = false
      await press('Retry season')
      expect(nameField()?.value).equals('Spring 2027')
      // The line above the form closes as the form fades in.
      await settle(500)
      expect(text()).not.includes('No such season')
    })
})

describe('Season settings’ rules', () => {
  afterEach(() => {
    gameRulesOpened = []
  })
  const BC = { names: ['B', 'C'] }
  const pairCard = (): HTMLElement =>
    document.querySelector<HTMLElement>('[data-testid="division-pairs"]')!
  const named = (label: string): HTMLElement | undefined =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '[role="button"], [role="switch"], [role="radio"]'
      )
    ].find(node => {
      const name = node.getAttribute('aria-label') ?? node.textContent ?? ''
      return name === label || name.startsWith(`${label}, `)
    })
  async function tap(label: string): Promise<void> {
    const node = named(label)
    expect(node, label).not.equals(undefined)
    await act(async () => {
      node!.click()
    })
    await settle()
  }
  const value = (label: string): string =>
    document.querySelector(`[aria-label^="${label}: "]`)?.textContent ?? ''
  /** Whether the switch row `label` names is on. */
  const checked = (label: string): boolean =>
    named(label)?.getAttribute('aria-checked') === 'true'
  /** The chosen home-run limit of `pair`'s radio rows, named with the pair. */
  const homeRuns = (pair: string): string | null | undefined =>
    document
      .querySelector(
        `[role="radiogroup"][aria-label="Home run limit (${pair})"] [aria-checked="true"]`
      )
      ?.getAttribute('aria-label')

  it('opens the season’s Game Rules from its Rules section, after the dates hint', async () => {
    const f = fake(season(2))
    await mount(f)
    const shown = text()
    expect(shown.indexOf('Its divisions take these dates')).lessThan(
      shown.indexOf('RULES')
    )
    expect(named('Game Rules')?.getAttribute('aria-label')).equals(
      'Game Rules, iPride · Division A — from League'
    )
    await tap('Game Rules')
    expect(gameRulesOpened).deep.equals([
      [
        'szn_spring',
        { gameRules: null, resolvedGameRules: RESOLVED, canManage: true }
      ]
    ])
  })

  it('gives anyone else the read-only row and no pair editor', async () => {
    const f = fake(season(2, false))
    await mount(f)
    expect(text().indexOf('Game Rules')).lessThan(
      text().indexOf('Only a current administrator')
    )
    expect(pairCard()).equals(null)
    await tap('Game Rules')
    expect(gameRulesOpened).has.length(1)
  })

  it('lists each pair of divisions, and a hint for one division', async () => {
    const f = fake(season(3))
    await mount(f)
    for (const pair of [
      'DIVISION 0 VS DIVISION 1',
      'DIVISION 0 VS DIVISION 2',
      'DIVISION 1 VS DIVISION 2'
    ])
      expect(text()).includes(pair)
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
    await mount(fake(season(1)))
    expect(text()).includes(
      'Add a second division to set rules for games between divisions.'
    )
  })

  it('saves a pair’s rules from the answer, and says so', async () => {
    const f = fake(season(2, true, BC))
    await mount(f)
    expect(text()).includes('B VS C')
    const save = (): HTMLElement | undefined =>
      named('Save games between divisions')
    expect(save()!.getAttribute('aria-disabled')).equals('true')
    await tap('Lower division’s (B vs C)')
    for (let i = 0; i < 4; i++)
      await tap('Increase Run limit per half-inning (B vs C)')
    expect(value('Run limit per half-inning (B vs C)')).equals('5 runs')
    await tap('Exhibition (B vs C)')
    const reads = f.calls.length
    await tap('Save games between divisions')
    expect(f.calls.slice(reads)).deep.equals([
      [
        'update',
        'szn_spring',
        {
          divisionPairs: [
            {
              a: 'sea_0',
              b: 'sea_1',
              homeRuns: 'lower',
              runLimit: { runs: 5 },
              exhibition: true
            }
          ]
        }
      ]
    ])
    expect(text()).includes('Games between divisions saved')
    // Back to the defaults stores none.
    await tap('Each team its own (B vs C)')
    for (let i = 0; i < 4; i++)
      await tap('Decrease Run limit per half-inning (B vs C)')
    await tap('Exhibition (B vs C)')
    // The saved line collapses out with its words.
    await settle(500)
    expect(text()).not.includes('Games between divisions saved')
    await tap('Save games between divisions')
    expect(f.calls.at(-1)).deep.equals([
      'update',
      'szn_spring',
      { divisionPairs: null }
    ])
  })

  it('shows a refused pair save inside the card, above its Save, and keeps the draft', async () => {
    const f = fake(season(2, true, BC))
    await mount(f)
    await tap('Exhibition (B vs C)')
    f.fail.write = true
    await tap('Save games between divisions')
    const alert = pairCard().querySelector('[role="alert"]')
    expect(alert?.textContent).equals('That name is taken')
    expect(
      alert!.compareDocumentPosition(named('Save games between divisions')!) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    expect(checked('Exhibition (B vs C)')).equals(true)
  })

  it('loads a stored pair in either order, and an odd run limit among its steps', async () => {
    const f = fake(
      season(2, true, {
        ...BC,
        pairs: [
          {
            a: 'sea_1',
            b: 'sea_0',
            homeRuns: 'higher',
            runLimit: { runs: 2 },
            exhibition: true
          }
        ]
      })
    )
    await mount(f)
    expect(homeRuns('B vs C')).equals('Higher division’s (B vs C)')
    expect(value('Run limit per half-inning (B vs C)')).equals('2 runs')
    expect(checked('Exhibition (B vs C)')).equals(true)
    await tap('Decrease Run limit per half-inning (B vs C)')
    expect(value('Run limit per half-inning (B vs C)')).equals('At game start')
    await tap('Increase Run limit per half-inning (B vs C)')
    expect(value('Run limit per half-inning (B vs C)')).equals('3 runs')
  })

  it('keeps a pair being edited across Save name and a new read', async () => {
    const f = fake(season(3, true, { names: ['A', 'B', 'C'] }))
    await mount(f)
    await tap('Exhibition (A vs B)')
    await fill('Season name', 'Spring Ball')
    await press('Save name')
    expect(checked('Exhibition (A vs B)')).equals(true)
    expect(
      named('Save games between divisions')!.getAttribute('aria-disabled')
    ).not.equals('true')
    // Another writer stored A vs C: the read brings it, and keeps the edit.
    ;(f.client as unknown as { hold: (s: SeasonDetail) => void }).hold(
      season(3, true, {
        names: ['A', 'B', 'C'],
        pairs: [
          {
            a: 'sea_0',
            b: 'sea_2',
            homeRuns: 'home',
            runLimit: 'off',
            exhibition: false
          }
        ]
      })
    )
    await showAgain(f)
    expect(homeRuns('A vs C')).equals('Home team’s (A vs C)')
    expect(checked('Exhibition (A vs B)')).equals(true)
  })

  /** A promise and what settles it. */
  function gate(): { until: Promise<void>; open: () => void } {
    let open: () => void = () => undefined
    const until = new Promise<void>(resolve => {
      open = resolve
    })
    return { until, open }
  }
  const exhibition = (): boolean => checked('Exhibition (B vs C)')
  const saveDisabled = (): boolean =>
    named('Save games between divisions')!.getAttribute('aria-disabled') ===
    'true'

  it('keeps saved pairs when a read begun before the save lands after it', async () => {
    const f = fake(season(2, true, BC))
    await mount(f)
    const read = gate()
    f.readHold = read.until
    await showAgain(f)
    f.readHold = undefined
    await tap('Exhibition (B vs C)')
    await tap('Save games between divisions')
    expect(text()).includes('Games between divisions saved')
    read.open()
    await settle()
    expect(exhibition()).equals(true)
    expect(saveDisabled()).equals(true)
  })

  it('keeps saved pairs when a name saved before them answers after them', async () => {
    const f = fake(season(2, true, BC))
    await mount(f)
    const name = gate()
    f.writeHold = { field: 'name', until: name.until }
    await fill('Season name', 'Spring Ball')
    await press('Save name')
    await tap('Exhibition (B vs C)')
    await tap('Save games between divisions')
    name.open()
    await settle()
    expect(text()).includes('Name saved')
    expect(nameField()!.value).equals('Spring Ball')
    expect(exhibition()).equals(true)
    expect(saveDisabled()).equals(true)
  })

  it('keeps a pair edited while the pairs save', async () => {
    const f = fake(season(3, true, { names: ['A', 'B', 'C'] }))
    await mount(f)
    const pairs = gate()
    f.writeHold = { field: 'divisionPairs', until: pairs.until }
    await tap('Exhibition (A vs B)')
    await tap('Save games between divisions')
    await tap('Exhibition (A vs C)')
    pairs.open()
    await settle()
    expect(checked('Exhibition (A vs B)')).equals(true)
    expect(checked('Exhibition (A vs C)')).equals(true)
    expect(
      named('Save games between divisions')!.getAttribute('aria-disabled')
    ).not.equals('true')
  })

  it('keeps a pair set back during its save as an edit over what was sent', async () => {
    const f = fake(season(3, true, { names: ['A', 'B', 'C'] }))
    await mount(f)
    const pairs = gate()
    f.writeHold = { field: 'divisionPairs', until: pairs.until }
    await tap('Exhibition (A vs B)')
    await tap('Save games between divisions')
    // Set back to the stored value while the save sends Exhibition on.
    await tap('Exhibition (A vs B)')
    pairs.open()
    await settle()
    expect(checked('Exhibition (A vs B)')).equals(false)
    expect(
      named('Save games between divisions')!.getAttribute('aria-disabled')
    ).not.equals('true')
  })

  it('keeps a pair set to what a refused save sent as an edit', async () => {
    const f = fake(season(3, true, { names: ['A', 'B', 'C'] }))
    await mount(f)
    const pairs = gate()
    const client = f.client as unknown as {
      updateSeason: (id: string, fields: object) => Promise<SeasonDetail>
    }
    client.updateSeason = async () => {
      await pairs.until
      throw new Error('That name is taken')
    }
    await tap('Exhibition (A vs B)')
    await tap('Save games between divisions')
    // Off, then on again: what the save sent, so no edit while it runs.
    await tap('Exhibition (A vs B)')
    await tap('Exhibition (A vs B)')
    pairs.open()
    await settle()
    expect(checked('Exhibition (A vs B)')).equals(true)
    expect(
      named('Save games between divisions')!.getAttribute('aria-disabled')
    ).not.equals('true')
  })

  it('shows what a save sent for a pair set back and on again while it runs', async () => {
    const f = fake(season(2, true, BC))
    await mount(f)
    const pairs = gate()
    f.writeHold = { field: 'divisionPairs', until: pairs.until }
    await tap('Exhibition (B vs C)')
    await tap('Save games between divisions')
    await tap('Exhibition (B vs C)')
    expect(exhibition()).equals(false)
    // On again: what the save sent, shown while it runs, not what is stored.
    await tap('Exhibition (B vs C)')
    expect(exhibition()).equals(true)
    pairs.open()
    await settle()
    expect(exhibition()).equals(true)
    expect(saveDisabled()).equals(true)
  })

  it('lets a pair set back during a refused save follow the next read, with Save off', async () => {
    const f = fake(season(2, true, BC))
    await mount(f)
    const pairs = gate()
    const client = f.client as unknown as {
      updateSeason: (id: string, fields: object) => Promise<SeasonDetail>
      hold: (s: SeasonDetail) => void
    }
    client.updateSeason = async () => {
      await pairs.until
      throw new Error('No signal')
    }
    await tap('Exhibition (B vs C)')
    await tap('Save games between divisions')
    // Set back to what is stored while the save runs; the save is refused.
    await tap('Exhibition (B vs C)')
    pairs.open()
    await settle()
    expect(exhibition()).equals(false)
    expect(saveDisabled()).equals(true)
    // Another writer makes B vs C an exhibition: the read brings it.
    client.hold(
      season(2, true, {
        ...BC,
        pairs: [
          {
            a: 'sea_0',
            b: 'sea_1',
            homeRuns: 'own',
            runLimit: 'off',
            exhibition: true
          }
        ]
      })
    )
    await showAgain(f)
    expect(exhibition()).equals(true)
    expect(saveDisabled()).equals(true)
  })

  it('lets a pair edited back to what is stored follow the next read, with Save off', async () => {
    const f = fake(season(2, true, BC))
    await mount(f)
    await tap('Exhibition (B vs C)')
    await tap('Exhibition (B vs C)')
    expect(saveDisabled()).equals(true)
    // Another writer makes B vs C an exhibition: the read brings it.
    ;(f.client as unknown as { hold: (s: SeasonDetail) => void }).hold(
      season(2, true, {
        ...BC,
        pairs: [
          {
            a: 'sea_0',
            b: 'sea_1',
            homeRuns: 'own',
            runLimit: 'off',
            exhibition: true
          }
        ]
      })
    )
    await showAgain(f)
    expect(exhibition()).equals(true)
    expect(saveDisabled()).equals(true)
  })

  it('keeps unsaved pair edits across a failed read again and its Retry', async () => {
    const f = fake(season(3, true, { names: ['A', 'B', 'C'] }))
    await mount(f)
    await tap('Exhibition (A vs B)')
    await tap('Exhibition (A vs C)')
    await tap('Exhibition (B vs C)')
    // Back from Game Rules: the read on return answers 503.
    f.fail.read = true
    await showAgain(f)
    expect(text()).includes('No such season')
    f.fail.read = false
    await press('Retry season')
    for (const pair of ['A vs B', 'A vs C', 'B vs C'])
      expect(checked(`Exhibition (${pair})`), pair).equals(true)
    expect(
      named('Save games between divisions')!.getAttribute('aria-disabled')
    ).not.equals('true')
  })

  it('reads from the server once this phone stored a Game Rules write, and offline hands no seed from its copy', async () => {
    const f = fake(season(2))
    const copy = await f.client.season('szn_spring')
    let offline = false
    const asked: unknown[] = []
    f.client.season = async (id, options) => {
      asked.push(options)
      if (offline && options?.fromServer === true) throw new Error('No signal')
      return copy
    }
    await mount(f)
    expect(asked).deep.equals([undefined])
    // A pair saved on this phone, then the signal drops: the copy predates it.
    await tap('Exhibition (Division 0 vs Division 1)')
    await tap('Save games between divisions')
    offline = true
    await showAgain(f)
    expect(asked.at(-1)).deep.equals({ fromServer: true })
    expect(text()).includes('No signal')
    expect(checked('Exhibition (Division 0 vs Division 1)')).equals(true)
    await tap('Game Rules')
    expect(gameRulesOpened.at(-1)).deep.equals(['szn_spring', undefined])
  })

  it('opens Game Rules from the read under way while it reads again', async () => {
    const f = fake(season(2))
    await mount(f)
    const read = gate()
    f.readHold = read.until
    await showAgain(f)
    await tap('Game Rules')
    expect(gameRulesOpened).has.length(1)
    const [id, seed] = gameRulesOpened[0] as [string, unknown]
    expect(id).equals('szn_spring')
    expect(seed).instanceOf(Promise)
    read.open()
    expect(await seed).deep.equals({
      gameRules: null,
      resolvedGameRules: RESOLVED,
      canManage: true
    })
    await settle()
    await tap('Game Rules')
    expect(gameRulesOpened.at(-1)).deep.equals([
      'szn_spring',
      { gameRules: null, resolvedGameRules: RESOLVED, canManage: true }
    ])
  })

  it('reads again when a pair or name save drops a read under way, so its rules, dates and Game Rules follow', async () => {
    const newer = servedGameRules(
      resolveGameRules([
        { level: 'league', stored: { preset: 'ipride.A' } },
        { level: 'season', stored: { preset: 'usaSoftball.slowpitch.mens.AA' } }
      ])
    )
    const before = gameRulesRowLabel(RESOLVED, 'season')
    const after = gameRulesRowLabel(newer, 'season')
    expect(after).not.equals(before)
    for (const save of ['pairs', 'name'] as const) {
      gameRulesOpened = []
      const f = fake(season(2, true, BC))
      await mount(f)
      expect(text()).includes(before)
      // Game Rules saved elsewhere, and the dates moved: the read on show
      // brings both, and is still under way when the save answers.
      ;(f.client as unknown as { hold: (s: SeasonDetail) => void }).hold({
        ...season(2, true, BC),
        startsOn: '2027-04-01',
        gameRules: { preset: 'usaSoftball.slowpitch.mens.AA' },
        resolvedGameRules: newer
      })
      const read = gate()
      f.readHold = read.until
      await showAgain(f)
      f.readHold = undefined
      if (save === 'pairs') {
        await tap('Exhibition (B vs C)')
        await tap('Save games between divisions')
        expect(text(), save).includes('Games between divisions saved')
      } else {
        await fill('Season name', 'Spring Ball')
        await press('Save name')
        expect(text(), save).includes('Name saved')
      }
      await settle()
      expect(text(), save).includes(after)
      expect(text(), save).includes(
        seasonPeriodLabel('2027-04-01', '2027-05-31')
      )
      // The dropped read lands late and brings nothing back.
      read.open()
      await settle()
      expect(text(), save).includes(after)
      if (save === 'pairs') expect(exhibition()).equals(true)
      else expect(nameField()!.value).equals('Spring Ball')
      // Nothing is left reading: Game Rules opens from what the screen holds.
      await tap('Game Rules')
      expect(gameRulesOpened.at(-1), save).deep.equals([
        'szn_spring',
        {
          gameRules: { preset: 'usaSoftball.slowpitch.mens.AA' },
          resolvedGameRules: newer,
          canManage: true
        }
      ])
      await act(async () => root?.unmount())
      root = undefined
      document.body.replaceChildren()
    }
  })

  it('starts no read for a save that answers once the screen has gone', async () => {
    const f = fake(season(2))
    await mount(f)
    // A read under way (shown again), and a name save held past the screen.
    const read = gate()
    f.readHold = read.until
    await showAgain(f)
    const write = gate()
    f.writeHold = { field: 'name', until: write.until }
    await fill('Season name', 'Spring Ball')
    await press('Save name')
    const reads = f.reads
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
    write.open()
    read.open()
    await settle()
    expect(f.calls.at(-1)).deep.equals([
      'update',
      'szn_spring',
      { name: 'Spring Ball' }
    ])
    expect(f.reads).equals(reads)
  })

  it('at 20 divisions sends only the edited pair, and a name keystroke re-renders no pair', async () => {
    const twenty = season(20)
    const f = fake(twenty)
    await mount(f)
    await tap('Exhibition (Division 3 vs Division 7)')
    await tap('Save games between divisions')
    expect(f.calls.at(-1)).deep.equals([
      'update',
      'szn_spring',
      {
        divisionPairs: [
          {
            a: 'sea_3',
            b: 'sea_7',
            homeRuns: 'own',
            runLimit: 'off',
            exhibition: true
          }
        ]
      }
    ])
    // The card alone, re-rendered by its parent with the same props.
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
    const commits: string[] = []
    const onSaved = (): void => undefined
    // Each render of the card reads how many divisions it has.
    let renders = 0
    const divisions = new Proxy(twenty.divisions, {
      get: (target, key, receiver) => {
        if (key === 'length') renders++
        return Reflect.get(target, key, receiver) as unknown
      }
    })
    function Parent({ typed }: { typed: string }): React.ReactElement {
      return (
        <ThemeProvider>
          <span>{typed}</span>
          <Profiler id="pairs" onRender={(id, phase) => commits.push(phase)}>
            <DivisionPairsCard
              client={f.client}
              seasonId="szn_spring"
              divisions={divisions}
              divisionPairs={twenty.divisionPairs}
              onSaved={onSaved}
            />
          </Profiler>
        </ThemeProvider>
      )
    }
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(<Parent typed="S" />)
    })
    await settle()
    const settled = renders
    expect(settled).greaterThan(0)
    expect(commits[0]).equals('mount')
    await act(async () => {
      root!.render(<Parent typed="Sp" />)
    })
    await settle()
    expect(renders).equals(settled)
  })
})
