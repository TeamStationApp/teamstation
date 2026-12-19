import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import {
  asRosterEntry,
  type RosterEntry,
  type TeamStationClient
} from '../../common/api'
import { BASEBALL_GAME_RULES } from '../../common/gameRules/forGame'
import { PRESETS } from '../../common/gameRules/presets'
import {
  type PersonSettings,
  playerPositionsFor,
  type PlayerSettings
} from '../../common/playerSettings'
import { userIdOfGumbo } from '../../common/userId'
import { ThemeProvider } from '../theme/ThemeContext'
import { changesOf, PlayerSettingsTab } from './PlayerSettingsTab'

/**
 * The form a coach or a guardian edits a player with: on a team, the jersey
 * and positions from the roster; away from one, how they bat and throw from
 * the player. It offers Save only once something differs, sends only what
 * differs, and keeps a refusal on the screen.
 */
let root: Root | undefined

const delay = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

async function render(element: React.ReactElement): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
    await delay(10)
  })
}

function labelled(label: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(`[aria-label="${label}"]`)
  expect(found, label).not.equals(null)
  return found!
}

async function press(label: string): Promise<void> {
  await act(async () => {
    labelled(label).click()
    await delay(10)
  })
}

async function type(label: string, value: string): Promise<void> {
  await act(async () => {
    const input = labelled(label) as HTMLInputElement
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
    await delay(10)
  })
}

const checked = (label: string): boolean =>
  (labelled(label).getAttribute('aria-checked') ??
    labelled(label).getAttribute('aria-selected')) === 'true'
const saveDisabled = (): boolean =>
  labelled('Save').getAttribute('aria-disabled') === 'true'
const text = (): string => document.body.textContent ?? ''

const jordan = asRosterEntry({
  userId: userIdOfGumbo(7),
  gumboId: 7,
  shortName: 'Jordan P',
  jersey: '4',
  positions: ['CF', 'OF'],
  bats: 'right',
  throws: 'right',
  isPlayer: true,
  role: 'member',
  section: 'player',
  staffRoles: [],
  inheritedFrom: null
})

const BASEBALL = playerPositionsFor(BASEBALL_GAME_RULES.rules)

interface Saved {
  teamId: string | null
  userId: string
  settings: PlayerSettings
}

function settingsClient(
  roster: RosterEntry[] | Error,
  saves: Saved[],
  answer?: (settings: PlayerSettings) => RosterEntry | Error
): TeamStationClient {
  return {
    guardians: async () => [],
    teamRules: async () => ({
      presetId: 'baseball',
      rules: BASEBALL_GAME_RULES.rules
    }),
    roster: async () => {
      if (roster instanceof Error) throw roster
      return roster
    },
    player: async () => {
      if (roster instanceof Error) throw roster
      return {
        userId: userIdOfGumbo(7),
        name: 'Jordan P',
        bats: 'right',
        throws: null
      }
    },
    setPlayerBatsThrows: async (userId: string, settings: PersonSettings) => {
      saves.push({ teamId: null, userId, settings })
      const result = answer?.(settings)
      if (result instanceof Error) throw result
      return {
        userId: userIdOfGumbo(7),
        bats: 'right',
        throws: null,
        ...settings
      }
    },
    setPlayerSettings: async (
      teamId: string,
      userId: string,
      settings: PlayerSettings
    ) => {
      saves.push({ teamId, userId, settings })
      const result = answer?.(settings) ?? {
        ...jordan,
        ...settings,
        positions: settings.positions ?? jordan.positions
      }
      if (result instanceof Error) throw result
      return result
    }
  } as unknown as TeamStationClient
}

describe('a player’s settings form', function () {
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
  })

  it('saves an authorized name together with the jersey and retains refused edits', async function () {
    const entry = {
      ...jordan,
      nameDetails: {
        firstName: 'Mookie',
        lastName: 'Betts',
        displayName: 'Mookie Betts'
      }
    }
    const saves: Saved[] = []
    let refuse = true
    const client = settingsClient([entry], saves, settings =>
      refuse
        ? new Error('Cannot save')
        : {
            ...entry,
            jersey: settings.jersey ?? entry.jersey,
            shortName: 'Paul G',
            nameDetails: { ...settings.name!, displayName: 'Paul Goldschmidt' }
          }
    )
    await render(
      <PlayerSettingsTab
        client={client}
        teamId="t1"
        userId={userIdOfGumbo(7)}
      />
    )
    expect((labelled('First name') as HTMLInputElement).value).equals('Mookie')
    expect(labelled('Jersey number')?.getAttribute('inputmode')).equals(
      'numeric'
    )
    await type('First name', ' Mookie ')
    expect(saveDisabled()).equals(true)
    await type('First name', 'Paul')
    await type('Last name', 'Goldschmidt')
    await type('Jersey number', '14')
    await press('Save')
    expect(text()).includes('Cannot save')
    expect((labelled('First name') as HTMLInputElement).value).equals('Paul')
    refuse = false
    await press('Save')
    expect(saves[1].settings).deep.equals({
      name: { firstName: 'Paul', lastName: 'Goldschmidt' },
      jersey: '14'
    })
    expect(saveDisabled()).equals(true)
    expect(text()).includes('Saved.')
  })

  it('preserves complete legacy names when either or both imported parts are absent', async function () {
    for (const parts of [
      { firstName: 'Mookie', lastName: null },
      { firstName: null, lastName: 'Betts' },
      { firstName: null, lastName: null },
      { firstName: 'Mookie', lastName: null, displayName: 'Mookie' }
    ]) {
      await render(
        <PlayerSettingsTab
          client={settingsClient(
            [
              {
                ...jordan,
                nameDetails: { displayName: 'Mookie Betts', ...parts }
              }
            ],
            []
          )}
          teamId="t1"
          userId={userIdOfGumbo(7)}
        />
      )
      expect((labelled('First name') as HTMLInputElement).value).equals(
        'Mookie'
      )
      expect((labelled('Last name') as HTMLInputElement).value).equals(
        'displayName' in parts ? '' : 'Betts'
      )
      expect(saveDisabled()).equals(true)
      await act(async () => {
        root?.unmount()
      })
      root = undefined
    }
  })

  it('keeps a surname-only name in the last-name field when adding its missing first name', async function () {
    const saves: Saved[] = []
    const entry = {
      ...jordan,
      nameDetails: { firstName: null, lastName: 'Betts', displayName: 'Betts' }
    }
    await render(
      <PlayerSettingsTab
        client={settingsClient([entry], saves, settings => ({
          ...entry,
          nameDetails: { ...settings.name!, displayName: 'Mookie Betts' }
        }))}
        teamId="t1"
        userId={userIdOfGumbo(7)}
      />
    )
    expect((labelled('First name') as HTMLInputElement).value).equals('')
    expect((labelled('Last name') as HTMLInputElement).value).equals('Betts')
    expect(saveDisabled()).equals(true)
    await type('First name', 'Mookie')
    await press('Save')
    expect(saves[0].settings).deep.equals({
      name: { firstName: 'Mookie', lastName: 'Betts' }
    })
  })

  it('preserves a compound first name through clearing, reopening and restoring its surname', async function () {
    const saves: Saved[] = []
    let current: RosterEntry = {
      ...jordan,
      nameDetails: {
        firstName: 'Hyun Jin',
        lastName: 'Ryu',
        displayName: 'Hyun Jin Ryu'
      }
    }
    const client = settingsClient([current], saves, settings => {
      current = {
        ...current,
        nameDetails: {
          firstName:
            settings.name!.firstName === '' ? null : settings.name!.firstName,
          lastName:
            settings.name!.lastName === '' ? null : settings.name!.lastName,
          displayName: [settings.name!.firstName, settings.name!.lastName]
            .filter(Boolean)
            .join(' ')
        }
      }
      return current
    })
    client.roster = async () => [current]
    await render(
      <PlayerSettingsTab
        client={client}
        teamId="t1"
        userId={userIdOfGumbo(7)}
      />
    )
    await type('Last name', '')
    await press('Save')
    expect((labelled('First name') as HTMLInputElement).value).equals(
      'Hyun Jin'
    )
    expect((labelled('Last name') as HTMLInputElement).value).equals('')
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    await render(
      <PlayerSettingsTab
        client={client}
        teamId="t1"
        userId={userIdOfGumbo(7)}
      />
    )
    expect((labelled('First name') as HTMLInputElement).value).equals(
      'Hyun Jin'
    )
    await type('Last name', 'Ryu')
    await press('Save')
    expect(saves.map(saved => saved.settings)).deep.equals([
      { name: { firstName: 'Hyun Jin', lastName: '' } },
      { name: { firstName: 'Hyun Jin', lastName: 'Ryu' } }
    ])
  })

  it('loads the player’s values on this team', async function () {
    await render(
      <PlayerSettingsTab
        client={settingsClient([jordan], [])}
        teamId="t1"
        userId={userIdOfGumbo(7)}
      />
    )
    expect((labelled('Jersey number') as HTMLInputElement).value).equals('4')
    expect(checked('Player position CF')).equals(true)
    expect(checked('Player position SS')).equals(false)
    // How they bat and throw shows beside them, saved with the rest.
    expect(checked('Bats Right')).equals(true)
    expect(checked('Throws Right')).equals(true)
    // Two columns: the fields, then the field of positions.
    const form = document.querySelector('[data-testid="Player form"]')!
    expect(form.children).has.length(2)
    expect(
      form.children[0].querySelector('[aria-label="Jersey number"]')
    ).not.equals(null)
    expect(
      form.children[1].querySelector('[data-testid="Position field"]')
    ).not.equals(null)
    // EH is a game's alone.
    expect(document.querySelector('[aria-label="Player position EH"]')).equals(
      null
    )
    expect(saveDisabled()).equals(true)
  })

  it('offers Save only after a change, and sends only what changed', async function () {
    const saves: Saved[] = []
    const saved: unknown[] = []
    await render(
      <PlayerSettingsTab
        client={settingsClient([jordan], saves)}
        teamId="t1"
        userId={userIdOfGumbo(7)}
        onSaved={entry => {
          saved.push(entry)
        }}
      />
    )
    // A change undone is no change.
    await press('Player position SS')
    expect(saveDisabled()).equals(false)
    await press('Player position SS')
    expect(saveDisabled()).equals(true)

    await type('Jersey number', '12')
    await press('Player position SS')
    await press('Player position 2B')
    await press('Player position CF')
    expect(saveDisabled()).equals(false)
    await press('Save')
    expect(saves).deep.equals([
      {
        teamId: 't1',
        userId: userIdOfGumbo(7),
        settings: { jersey: '12', positions: ['2B', 'SS'] }
      }
    ])
    expect(saved).has.length(1)
    expect(text()).includes('Saved.')
    expect(saveDisabled()).equals(true)
    expect(checked('Player position SS')).equals(true)
    expect((labelled('Jersey number') as HTMLInputElement).value).equals('12')

    // The next change clears the note.
    await press('Player position P')
    expect(text()).not.includes('Saved.')
  })

  it('edits how they bat and throw away from a team, and nothing else', async function () {
    const saves: Saved[] = []
    const saved: unknown[] = []
    await render(
      <PlayerSettingsTab
        client={settingsClient([], saves)}
        userId={userIdOfGumbo(7)}
        onSaved={entry => {
          saved.push(entry)
        }}
      />
    )
    expect(document.querySelector('[aria-label="Jersey number"]')).equals(null)
    expect(document.querySelector('[aria-label="Player position CF"]')).equals(
      null
    )
    expect(checked('Bats Right')).equals(true)
    expect(checked('Throws Right')).equals(false)
    expect(saveDisabled()).equals(true)

    await press('Bats Left')
    await press('Throws Left')
    await press('Save')
    expect(saves).deep.equals([
      {
        teamId: null,
        userId: userIdOfGumbo(7),
        settings: { bats: 'left', throws: 'left' }
      }
    ])
    expect(saved).deep.equals([{ bats: 'left', throws: 'left' }])
    expect(text()).includes('Saved.')
    expect(checked('Bats Left')).equals(true)
    expect(saveDisabled()).equals(true)
  })

  it('keeps a refusal away from a team on the form', async function () {
    await render(
      <PlayerSettingsTab
        client={settingsClient([], [], () => new Error(''))}
        userId={userIdOfGumbo(7)}
      />
    )
    await press('Throws Right')
    await press('Save')
    expect(text()).includes('Cannot save these settings')
    expect(checked('Throws Right')).equals(true)
    await act(async () => {
      root?.unmount()
    })
    await render(
      <PlayerSettingsTab
        client={settingsClient(new Error('offline'), [])}
        userId={userIdOfGumbo(7)}
      />
    )
    expect(text()).includes('Cannot load this player')
  })

  it('keeps an error on the form, with what was typed', async function () {
    const saves: Saved[] = []
    await render(
      <PlayerSettingsTab
        client={settingsClient(
          [jordan],
          saves,
          () => new Error('That jersey number is taken on this team')
        )}
        teamId="t1"
        userId={userIdOfGumbo(7)}
      />
    )
    // Too long a jersey never leaves the form.
    await type('Jersey number', '1234')
    expect(text()).includes('A jersey number is at most 3 characters.')
    expect(saveDisabled()).equals(true)
    await type('Jersey number', '12')
    await press('Save')
    expect(text()).includes('That jersey number is taken on this team')
    expect((labelled('Jersey number') as HTMLInputElement).value).equals('12')
    expect(saveDisabled()).equals(false)
  })

  it('saves other changes beside a stored jersey the form would not take', async function () {
    const saves: Saved[] = []
    await render(
      <PlayerSettingsTab
        client={settingsClient([{ ...jordan, jersey: '7A' }], saves)}
        teamId="t1"
        userId={userIdOfGumbo(7)}
      />
    )
    await press('Bats Left')
    expect(saveDisabled()).equals(false)
    await press('Save')
    expect(saves).deep.equals([
      { teamId: 't1', userId: userIdOfGumbo(7), settings: { bats: 'left' } }
    ])
    // Edited, it is held to the rule.
    await type('Jersey number', '7B')
    expect(text()).includes('Use digits for the jersey number.')
    expect(saveDisabled()).equals(true)
  })

  it('changes a throw alone on a team, and sends only throws', async function () {
    const saves: Saved[] = []
    await render(
      <PlayerSettingsTab
        client={settingsClient([jordan], saves)}
        teamId="t1"
        userId={userIdOfGumbo(7)}
      />
    )
    await press('Throws Left')
    await press('Save')
    expect(saves).deep.equals([
      {
        teamId: 't1',
        userId: userIdOfGumbo(7),
        settings: { throws: 'left' }
      }
    ])
  })

  it('says why when there is nothing to edit', async function () {
    await render(
      <PlayerSettingsTab
        client={settingsClient([{ ...jordan, userId: userIdOfGumbo(8) }], [])}
        teamId="t1"
        userId={userIdOfGumbo(7)}
      />
    )
    expect(text()).includes('not on this team')
    await act(async () => {
      root?.unmount()
    })
    await render(
      <PlayerSettingsTab
        client={settingsClient(new Error('offline'), [])}
        teamId="t1"
        userId={userIdOfGumbo(7)}
      />
    )
    expect(text()).includes('Cannot load this player')
  })

  it('treats an emptied jersey as no number, and positions as a set', function () {
    const draft = {
      jersey: ' ',
      positions: ['CF' as const],
      bats: jordan.bats,
      throws: jordan.throws
    }
    expect(changesOf(jordan, draft, BASEBALL)).deep.equals({ jersey: null })
    expect(changesOf({ ...jordan, jersey: null }, draft, BASEBALL)).deep.equals(
      {}
    )
  })

  it('sends back a stored SF or EF the editor does not offer when the positions change', function () {
    const fielder = { ...jordan, positions: ['P', 'SF', 'EF'] }
    const draft = {
      jersey: fielder.jersey ?? '',
      positions: ['C' as const],
      bats: fielder.bats,
      throws: fielder.throws
    }
    expect(changesOf(fielder, draft, BASEBALL)).deep.equals({
      positions: ['C', 'SF', 'EF']
    })
    expect(
      changesOf(fielder, { ...draft, positions: ['P' as const] }, BASEBALL)
    ).deep.equals({})
  })

  it('reads the team’s rules once beside its roster, and on a ten-fielder team keeps a tapped SF marked and sends it', async function () {
    const saves: Saved[] = []
    const asked: string[] = []
    const client = Object.assign(settingsClient([jordan], saves), {
      teamRules: async (teamId: string) => {
        asked.push(teamId)
        return { presetId: 'ipride.C', rules: PRESETS['ipride.C'].rules }
      },
      group: async () => {
        throw new Error('The tab reads no group')
      }
    })
    await render(
      <PlayerSettingsTab
        client={client}
        teamId="t1"
        userId={userIdOfGumbo(7)}
      />
    )
    expect(asked).deep.equals(['t1'])
    expect(checked('Player position SF')).equals(false)
    await press('Player position SF')
    expect(checked('Player position SF')).equals(true)
    await press('Save')
    expect(saves.map(save => save.settings)).deep.equals([
      { positions: ['CF', 'SF'] }
    ])
  })

  it('waits for the team’s rules before drawing the form, so its positions are first drawn as the team fields them', async function () {
    let answer: (rules: unknown) => void = () => undefined
    const client = Object.assign(settingsClient([jordan], []), {
      teamRules: async () =>
        await new Promise(resolve => {
          answer = resolve
        })
    })
    await render(
      <PlayerSettingsTab
        client={client}
        teamId="t1"
        userId={userIdOfGumbo(7)}
      />
    )
    // The roster is read, the rules not yet: no picker of Baseball's nine.
    expect(document.querySelector('[aria-label="Player position CF"]')).equals(
      null
    )
    expect(text()).includes('Loading')
    await act(async () => {
      answer({ presetId: 'ipride.C', rules: PRESETS['ipride.C'].rules })
      await delay(10)
    })
    expect(checked('Player position CF')).equals(true)
    expect(
      document.querySelector('[aria-label="Player position SF"]')
    ).not.equals(null)
  })

  it('offers Baseball’s positions with no team or on a failed read', async function () {
    let asked = 0
    const failing = Object.assign(settingsClient([jordan], []), {
      teamRules: async () => {
        asked++
        throw new Error('offline')
      }
    })
    await render(
      <PlayerSettingsTab
        client={failing}
        teamId="t1"
        userId={userIdOfGumbo(7)}
      />
    )
    expect(asked).equals(1)
    expect(document.querySelector('[aria-label="Player position SF"]')).equals(
      null
    )
    await act(async () => {
      root?.unmount()
    })
    asked = 0
    await render(
      <PlayerSettingsTab client={failing} userId={userIdOfGumbo(7)} />
    )
    expect(asked).equals(0)
  })

  it('shows a stored SF on a Baseball team marked and disabled, and sends it back unchanged', async function () {
    const saves: Saved[] = []
    const fielder = { ...jordan, positions: ['CF', 'SF'] }
    await render(
      <PlayerSettingsTab
        client={settingsClient([fielder], saves)}
        teamId="t1"
        userId={userIdOfGumbo(7)}
      />
    )
    expect(checked('Player position SF')).equals(true)
    expect(labelled('Player position SF').getAttribute('aria-disabled')).equals(
      'true'
    )
    await press('Player position SF')
    expect(checked('Player position SF')).equals(true)
    expect(saveDisabled()).equals(true)
    await press('Player position P')
    await press('Save')
    expect(saves.map(save => save.settings)).deep.equals([
      { positions: ['P', 'CF', 'SF'] }
    ])
    const draft = {
      jersey: fielder.jersey ?? '',
      positions: ['CF' as const],
      bats: fielder.bats,
      throws: fielder.throws
    }
    expect(changesOf(fielder, draft, BASEBALL)).deep.equals({})
  })

  it('sets, steps and clears the birth month, keeping a refusal on the screen', async function () {
    const sent: Array<{ year: number; month: number } | null> = []
    let refuse: Error | undefined
    const client = Object.assign(settingsClient([jordan], []), {
      player: async () => ({
        userId: userIdOfGumbo(7),
        name: 'Jordan P',
        bats: 'right',
        throws: null,
        birthMonth: '2014-03',
        mayClearAge: true
      }),
      setAge: async (
        userId: string,
        birth: { year: number; month: number } | null
      ) => {
        sent.push(birth)
        if (refuse != null) throw refuse
        return {
          userId,
          band: birth == null ? 'unknown' : 'minor',
          isAdult: false,
          birthMonth:
            birth == null
              ? null
              : `${birth.year}-${String(birth.month).padStart(2, '0')}`
        }
      }
    }) as unknown as TeamStationClient
    await render(
      <PlayerSettingsTab
        client={client}
        teamId="t1"
        userId={userIdOfGumbo(7)}
      />
    )
    await act(async () => {
      await delay(10)
    })
    expect(text()).includes('Born March 2014')
    expect(checked('Month March')).equals(true)
    expect(
      labelled('Save birth month').getAttribute('aria-disabled'),
      'nothing changed yet'
    ).equals('true')

    await press('Month May')
    await press('One year later')
    await press('One year later')
    await press('One year earlier')
    expect(labelled('Year 2015').textContent).equals('2015')
    await press('Save birth month')
    expect(sent).deep.equals([{ year: 2015, month: 5 }])
    expect(text()).includes('Birth month saved.')
    expect(text()).includes('Born May 2015')

    refuse = new Error('Only a guardian can change this')
    await press('Month June')
    await press('Save birth month')
    expect(text()).includes('Only a guardian can change this')
    refuse = new Error('')
    await press('Save birth month')
    expect(text()).includes('Cannot save')

    refuse = undefined
    await press('Clear birth month')
    expect(sent.at(-1)).equals(null)
    expect(text()).includes('Birth month cleared.')
    expect(text()).includes('Not set')
  })

  it('lets a site administrator clear an age held only as 18 or older', async function () {
    const sent: unknown[] = []
    const client = Object.assign(settingsClient([jordan], []), {
      player: async () => ({
        userId: userIdOfGumbo(7),
        name: 'Jordan P',
        bats: 'right',
        throws: null,
        birthMonth: null,
        ageBand: 'adult',
        mayClearAge: true
      }),
      setAge: async (userId: string, birth: unknown) => {
        sent.push(birth)
        return { userId, band: 'unknown', isAdult: false, birthMonth: null }
      }
    }) as unknown as TeamStationClient
    await render(
      <PlayerSettingsTab
        client={client}
        teamId="t1"
        userId={userIdOfGumbo(7)}
      />
    )
    await act(async () => {
      await delay(10)
    })
    expect(text()).includes('18 or older')
    expect(
      labelled('Clear birth month').getAttribute('aria-disabled')
    ).not.equals('true')
    await press('Clear birth month')
    expect(sent).deep.equals([null])
    expect(text()).includes('Not set')
    expect(labelled('Clear birth month').getAttribute('aria-disabled')).equals(
      'true'
    )
  })

  it('offers a guardian no clear, which only a site administrator may do', async function () {
    const client = Object.assign(settingsClient([jordan], []), {
      player: async () => ({
        userId: userIdOfGumbo(7),
        name: 'Jordan P',
        bats: 'right',
        throws: null,
        birthMonth: '2014-03',
        ageBand: 'minor',
        mayClearAge: false
      })
    }) as unknown as TeamStationClient
    await render(
      <PlayerSettingsTab
        client={client}
        teamId="t1"
        userId={userIdOfGumbo(7)}
      />
    )
    await act(async () => {
      await delay(10)
    })
    expect(text()).includes('Born March 2014')
    expect(
      document.querySelector('[aria-label="Save birth month"]')
    ).not.equals(null)
    expect(document.querySelector('[aria-label="Clear birth month"]')).equals(
      null
    )
  })

  for (const [band, birthMonth, shown, line] of [
    ['unknown', null, 'Not set', 'They give their age themselves'],
    ['adult', null, '18 or older', 'Only a site administrator can change'],
    [
      'adult',
      '1990-05',
      'Born May 1990',
      'Only a site administrator can change'
    ]
  ] as const) {
    it(`offers a guardian no form for ${band} (${birthMonth ?? 'no month'})`, async function () {
      const client = Object.assign(settingsClient([jordan], []), {
        player: async () => ({
          userId: userIdOfGumbo(7),
          name: 'Jordan P',
          bats: 'right',
          throws: null,
          birthMonth,
          ageBand: band,
          mayClearAge: false
        })
      }) as unknown as TeamStationClient
      await render(
        <PlayerSettingsTab
          client={client}
          teamId="t1"
          userId={userIdOfGumbo(7)}
        />
      )
      await act(async () => {
        await delay(10)
      })
      expect(text()).includes(shown)
      expect(text()).includes(line)
      expect(document.querySelector('[aria-label="Save birth month"]')).equals(
        null
      )
    })
  }

  it('draws no guardians for a player held only by an open add', async function () {
    let asked = 0
    const client = Object.assign(
      settingsClient([{ ...jordan, ownIdentity: true }], []),
      {
        guardians: async () => {
          asked++
          throw new Error('Not found')
        }
      }
    )
    await render(
      <PlayerSettingsTab
        client={client}
        teamId="t1"
        userId={userIdOfGumbo(7)}
      />
    )
    expect(asked).equals(0)
    expect(text()).not.includes('Cannot load the guardians')
    expect(text()).not.includes('Change guardians and family')
  })

  it('lists the player’s guardians and family, and opens the way to change them', async function () {
    const client = Object.assign(settingsClient([jordan], []), {
      guardians: async () => [
        {
          userId: userIdOfGumbo(20),
          name: 'Pat P',
          email: 'pat@example.test',
          kind: 'guardian'
        },
        {
          userId: userIdOfGumbo(21),
          name: 'Sam P',
          email: null,
          kind: 'family'
        }
      ]
    }) as unknown as TeamStationClient
    await render(
      <PlayerSettingsTab
        client={client}
        teamId="t1"
        userId={userIdOfGumbo(7)}
      />
    )
    await act(async () => {
      await delay(10)
    })
    expect(text()).includes('Pat P')
    expect(text()).includes('Guardian · pat@example.test')
    expect(text()).includes('Sam P')
    await press('Change guardians and family')
    expect(text()).includes('Guardians and family of Jordan P')
    await act(async () => {
      document
        .querySelector<HTMLElement>('[role="button"][aria-label="Done"]')!
        .click()
      await delay(10)
    })
    expect(text()).not.includes('Guardians and family of Jordan P')
  })

  it('says when the guardians cannot be loaded, and when there are none', async function () {
    await render(
      <PlayerSettingsTab
        client={Object.assign(settingsClient([jordan], []), {
          guardians: async () => {
            throw new Error('offline')
          }
        })}
        teamId="t1"
        userId={userIdOfGumbo(7)}
      />
    )
    await act(async () => {
      await delay(10)
    })
    expect(text()).includes('Cannot load the guardians.')
    await act(async () => {
      root?.unmount()
    })
    await render(
      <PlayerSettingsTab
        client={settingsClient([jordan], [])}
        teamId="t1"
        userId={userIdOfGumbo(7)}
      />
    )
    await act(async () => {
      await delay(10)
    })
    expect(text()).includes('Nobody is linked yet.')
  })
})
