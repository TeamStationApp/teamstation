import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, Profiler } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { TeamStationClient } from '../../common/api'
import type { DivisionPair } from '../../common/gameRules/pairs'
import { resolveGameRules } from '../../common/gameRules/resolve'
import type { GroupRef } from '../../common/groupCreation'
import { asSeasonDetail, type SeasonDetail } from '../../common/seasons'
import { seasonPeriodLabel } from '../../common/seasonTimeFrames'
import { servedGameRules } from '../../common/servedGameRules'
import { SceneShownProvider } from '../components/sceneShown'
import { ThemeProvider } from '../theme/ThemeContext'
import { DivisionPairsCard } from './DivisionPairsCard'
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
  fail: { read: boolean; write: boolean }
}
function fake(shown: SeasonDetail): Fake {
  let held = shown
  const f: Fake = {
    client: undefined as unknown as TeamStationClient,
    calls: [],
    fail: { read: false, write: false }
  }
  f.client = {
    season: async () => {
      if (f.fail.read) throw new Error('No such season')
      return held
    },
    updateSeason: async (id: string, fields: { name?: string }) => {
      f.calls.push(['update', id, fields])
      if (f.fail.write) throw new Error('That name is taken')
      held = { ...held, ...fields }
      return held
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
  opened: string[],
  deleted: GroupRef[],
  shown: boolean
): React.ReactElement {
  return (
    <ThemeProvider>
      <SceneShownProvider value={shown}>
        <SeasonSettingsScreen
          client={f.client}
          seasonId="szn_spring"
          onOpenTimeFrame={id => opened.push(id)}
          onDeleted={league => deleted.push(league)}
          onOpenGameRules={(id, seed) => gameRulesOpened.push([id, seed])}
        />
      </SceneShownProvider>
    </ThemeProvider>
  )
}
async function mount(
  f: Fake,
  opened: string[] = [],
  deleted: GroupRef[] = []
): Promise<void> {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(screen(f, opened, deleted, true))
  })
  await settle()
}
/** Covered by another screen, then shown again: it reads again. */
async function showAgain(f: Fake): Promise<void> {
  await act(async () => {
    root!.render(screen(f, [], [], false))
  })
  await act(async () => {
    root!.render(screen(f, [], [], true))
  })
  await settle()
}
const nameField = (): HTMLInputElement | null =>
  document.querySelector<HTMLInputElement>('input[aria-label="Season name"]')

describe('Season settings', () => {
  it('saves its name, and opens its dates', async () => {
    const f = fake(season(2))
    const opened: string[] = []
    await mount(f, opened)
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
    // The dates' row, by what they are and where they lead.
    const dates = `${seasonPeriodLabel('2027-03-01', '2027-05-31')}, Time frame`
    await press(dates)
    expect(opened).deep.equals(['szn_spring'])
  })

  it('refuses Delete season while it has divisions, and says why', async () => {
    const f = fake(season(1))
    const deleted: GroupRef[] = []
    await mount(f, [], deleted)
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
    await mount(f, [], deleted)
    expect(text()).not.includes('Move or remove its divisions first')
    // One tap only asks; Cancel deletes nothing.
    await press('Delete season')
    expect(text()).includes('Delete Spring 2027?')
    expect(text()).includes('This cannot be undone.')
    expect(f.calls).deep.equals([])
    await press('Cancel')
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

  it('shows a failed read again in the form’s place', async () => {
    const f = fake(season(0))
    await mount(f)
    expect(button('Delete season')).not.equals(undefined)
    // Deleted elsewhere: the read on its return answers 404.
    f.fail.read = true
    await showAgain(f)
    expect(text()).includes('No such season')
    expect(nameField()).equals(null)
    expect(button('Delete season')).equals(undefined)
    f.fail.read = false
    await press('Retry season')
    expect(nameField()?.value).equals('Spring 2027')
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
        '[role="button"], [role="switch"]'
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
    await tap('Home run limit (B vs C)')
    await tap('Lower division’s')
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
    await tap('Home run limit (B vs C)')
    await tap('Each team its own')
    for (let i = 0; i < 4; i++)
      await tap('Decrease Run limit per half-inning (B vs C)')
    await tap('Exhibition (B vs C)')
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
    expect((named('Exhibition (B vs C)') as HTMLInputElement).checked).equals(
      true
    )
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
    expect(named('Home run limit (B vs C)')?.getAttribute('aria-label')).equals(
      'Home run limit (B vs C), Higher division’s'
    )
    expect(value('Run limit per half-inning (B vs C)')).equals('2 runs')
    expect((named('Exhibition (B vs C)') as HTMLInputElement).checked).equals(
      true
    )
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
    expect((named('Exhibition (A vs B)') as HTMLInputElement).checked).equals(
      true
    )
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
    expect(named('Home run limit (A vs C)')?.getAttribute('aria-label')).equals(
      'Home run limit (A vs C), Home team’s'
    )
    expect((named('Exhibition (A vs B)') as HTMLInputElement).checked).equals(
      true
    )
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
