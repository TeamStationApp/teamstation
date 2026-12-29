import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import {
  asRosterEntry,
  type Guardian,
  type RosterEntry,
  type TeamStationClient
} from '../../common/api'
import {
  forbidden,
  type HttpError,
  rateLimited,
  unavailable
} from '../../common/errors'
import type {
  PersonSettings,
  PlayerSettings
} from '../../common/playerSettings'
import { userIdOfGumbo } from '../../common/userId'
import { layOutAll, preferMotion } from '../../test/gameFormDom'
import { endModalAnimations } from '../../test/heldSheets'
import { takeTime } from '../../test/realTimings'
import { endFades, growing, leaving, pageSays } from '../../test/revealTesting'
import { steadily } from '../../test/steadyClock'
import {
  type ManualClock,
  manualClock,
  type MotionStage,
  motionStage,
  settle
} from '../../test/tessTestKit'
import { Modal } from '../components/Modal'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { NO_PLAYERS_MADE, type PlayersMade } from '../sync/cacheStore'
import { CachingClient } from '../sync/cachingClient'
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

async function render(element: React.ReactElement): Promise<HTMLElement> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <ModalPresenceProvider presence={createModalPresence(1000)}>
        <ThemeProvider>{element}</ThemeProvider>
      </ModalPresenceProvider>
    )
    await delay(10)
  })
  return host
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

  it('saves nothing once the sheet it is in is leaving', async function () {
    const saves: Saved[] = []
    let ages = 0
    const client = Object.assign(settingsClient([jordan], saves), {
      player: async () => ({
        userId: userIdOfGumbo(7),
        name: 'Jordan P',
        bats: 'right',
        throws: null,
        birthMonth: '2014-03',
        mayClearAge: true
      }),
      setAge: async () => {
        ages++
        throw new Error('never asked')
      }
    }) as unknown as TeamStationClient
    let close: () => void = () => undefined
    function Page(): React.ReactElement {
      const [shown, setShown] = React.useState(true)
      close = () => {
        setShown(false)
      }
      return (
        <Modal visible={shown} animationType="slide">
          <PlayerSettingsTab
            client={client}
            teamId="t1"
            userId={userIdOfGumbo(7)}
          />
        </Modal>
      )
    }
    await render(<Page />)
    await act(async () => {
      await delay(10)
    })
    await type('Jersey number', '12')
    await press('Month May')
    await act(async () => {
      close()
    })
    expect(saveDisabled()).equals(false)
    await press('Save')
    await press('Save birth month')
    await press('Clear birth month')
    expect(saves).deep.equals([])
    expect(ages).equals(0)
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
    expect(changesOf(jordan, draft)).deep.equals({ jersey: null })
    expect(changesOf({ ...jordan, jersey: null }, draft)).deep.equals({})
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
    // Held, it fades out as it came.
    expect(text()).includes('Guardians and family of Jordan P')
    await act(async () => {
      endModalAnimations()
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

  it(
    'eases from the loading line to the form, its messages and its sections',
    steadily(async () => {
      const restore = preferMotion(false)
      const atOnce = takeTime()
      try {
        const settle = async (ms: number): Promise<void> => {
          await act(async () => {
            await delay(ms)
          })
        }
        let answer: (roster: RosterEntry[]) => void = () => undefined
        const client = Object.assign(settingsClient([jordan], []), {
          roster: async () =>
            await new Promise<RosterEntry[]>(resolve => {
              answer = resolve
            }),
          player: async () => ({
            userId: userIdOfGumbo(7),
            name: 'Jordan P',
            bats: 'right',
            throws: null,
            birthMonth: null,
            ageBand: 'minor'
          })
        }) as unknown as TeamStationClient
        const view = (
          <PlayerSettingsTab
            client={client}
            teamId="t1"
            userId={userIdOfGumbo(7)}
          />
        )
        await render(view)
        await act(async () => root?.unmount())
        await render(view)
        /** What eases around the words: its height, and whether it goes. */
        const around = (words: string): HTMLElement | undefined => {
          let node = [...document.querySelectorAll<HTMLElement>('*')].find(
            one => one.children.length === 0 && one.textContent === words
          )
          while (node?.style.opacity === '')
            node = node.parentElement ?? undefined
          return node
        }
        expect(text()).includes('Loading')
        expect(document.querySelector('[aria-label="Save"]')).equals(null)
        await layOutAll(80)
        await act(async () => {
          answer([jordan])
          await delay(0)
        })
        expect(labelled('Save')).not.equals(null)
        await layOutAll(80)
        await settle(60)
        // What eases around the form.
        let form: HTMLElement | null = labelled('Jersey number')
        while (form?.style.height === '') form = form.parentElement
        expect(Number(form!.style.opacity)).greaterThan(0)
        expect(parseFloat(form!.style.height)).greaterThan(0).and.lessThan(80)
        await settle(300)
        expect(form!.style.height).equals('auto')
        expect(text().toLowerCase()).includes('birth month')

        await type('Jersey number', 'x')
        const wrong = document.querySelector('[aria-label="Save"]')!
        expect(wrong.getAttribute('aria-disabled')).equals('true')
        await type('Jersey number', '9')
        await layOutAll(40)
        await settle(300)
        await press('Save')
        expect(text()).includes('Saved.')
        await layOutAll(40)
        await settle(300)
        await type('Jersey number', '10')
        expect(text(), 'drawn as it goes').includes('Saved.')
        await settle(300)
        expect(around('Saved.')).equals(undefined)
      } finally {
        await act(async () => root?.unmount())
        atOnce()
        restore()
      }
    })
  )
})

/**
 * How the form's read fails, recovers and moves: a busy server is asked again
 * by itself, what cannot load says so and offers Try again, and every card and
 * line comes and goes with frames, but for what is private, which goes at once.
 */
describe('a player’s guardians, in Player Settings and in the sheet over it', function () {
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()
  })

  const CANNOT = 'Cannot load the guardians.'
  const SCREENS = ['Player Settings', 'the sheet'] as const
  const LATE = ['answers', 'fails'] as const
  const relative = (gumboId: number, name: string): Guardian => ({
    userId: userIdOfGumbo(gumboId),
    name,
    email: null,
    kind: 'guardian'
  })
  const gale = relative(11, 'Gale G')
  const team = [relative(20, 'Blair B'), relative(21, 'Blake C')]

  /**
   * Both screens open, `slow`'s first read still out: for a player who
   * landed, its first since then. The server does each change as it is sent.
   */
  async function bothOpen(
    slow: (typeof SCREENS)[number] | undefined,
    justLanded: boolean
  ): Promise<{
    /** Who is listed in each, and whether each says it cannot load. */
    shows: () => Array<{ names: string[]; cannot: boolean }>
    late: (how: (typeof LATE)[number]) => Promise<void>
    add: (name: string) => Promise<void>
    remove: (name: string) => Promise<void>
    reopen: () => Promise<void>
    /**
     * Holds the next Add, or where the server is `late` to do it, that too:
     * call the result to let it come.
     */
    holdAdd: (late?: boolean) => () => Promise<void>
    /** Holds the next Remove, the same way. */
    holdRemove: () => () => Promise<void>
    /** Holds every read from now on, the same way. */
    holdReread: () => () => Promise<void>
    failReads: () => void
  }> {
    const playerId = userIdOfGumbo(justLanded ? 5001 : 7)
    const entry = { userId: null, serverId: null, cardId: playerId }
    let made: PlayersMade = justLanded
      ? new Map([[5001, entry]])
      : NO_PLAYERS_MADE
    const listeners = new Set<() => void>()
    let list = [gale]
    let reads = 0
    let failing = false
    let finish: (how: (typeof LATE)[number]) => void = () => undefined
    let held: Promise<void> | undefined
    let serverLate = false
    let removal: Promise<void> | undefined
    let reread: Promise<void> | undefined
    const phone = new CachingClient({
      baseUrl: 'http://x/api/v1',
      openCache: async () => {
        throw new Error('no file')
      }
    })
    const client = Object.assign(phone, settingsClient([], []), {
      playersMade: () => made,
      subscribeOutbox: (listener: () => void) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
      roster: async () => [
        { ...jordan, userId: playerId },
        ...team.map(({ userId, name }) => ({
          ...jordan,
          userId,
          gumboId: undefined,
          shortName: name,
          isPlayer: false
        }))
      ],
      guardians: async () => {
        if (made.get(5001)?.userId === null || failing)
          throw unavailable('Not now')
        const now = list
        await reread
        if (++reads !== (slow == null ? 0 : SCREENS.indexOf(slow) + 1))
          return now
        return await new Promise<Guardian[]>((resolve, reject) => {
          finish = how => {
            if (how === 'answers') resolve(now)
            else reject(unavailable('Too slow'))
          }
        })
      },
      addGuardian: async (
        _teamId: string,
        _playerId: string,
        who: { userId: string }
      ) => {
        const wait = held
        held = undefined
        if (serverLate) {
          serverLate = false
          await wait
        }
        list = [...list, team.find(one => one.userId === who.userId)!]
        const answer = { guardians: list }
        await wait
        return answer
      },
      removeGuardian: async (_teamId: string, _id: string, userId: string) => {
        const wait = removal
        removal = undefined
        await wait
        list = list.filter(one => one.userId !== userId)
      }
    }) as unknown as TeamStationClient
    const pass = async (): Promise<void> => {
      await act(async () => {
        await delay(400)
      })
    }
    const hold = (): [Promise<void>, () => Promise<void>] => {
      let release: () => void = () => undefined
      const wait = new Promise<void>(resolve => {
        release = resolve
      })
      return [
        wait,
        async () => {
          await act(async () => {
            release()
          })
          await pass()
        }
      ]
    }
    const host = await render(
      <PlayerSettingsTab client={client} teamId="t1" userId={playerId} />
    )
    await press('Change guardians and family')
    if (justLanded) {
      made = new Map([
        [5001, { ...entry, serverId: 7, userId: userIdOfGumbo(7) }]
      ])
      await act(async () => {
        for (const listener of [...listeners]) listener()
      })
    }
    await pass()
    expect(reads, 'each has asked').equals(2)
    const everybody = [gale, ...team].map(({ name }) => name)
    return {
      shows: () => {
        const sheet = [...document.body.children].filter(one => one !== host)
        const words = sheet.map(one => one.textContent).join(' ')
        const tab = host.textContent ?? ''
        return [
          {
            names: everybody.filter(name => tab.includes(name)),
            cannot: tab.includes(CANNOT)
          },
          {
            names: everybody.filter(
              name =>
                document.querySelector(`[aria-label="Remove ${name}"]`) != null
            ),
            cannot: words.includes(CANNOT)
          }
        ]
      },
      late: async how => {
        await act(async () => {
          finish(how)
        })
        await pass()
      },
      add: async name => {
        await type('E-mail address or name', name)
        await press(`Add ${name}`)
        await pass()
      },
      remove: async name => {
        await press(`Remove ${name}`)
        await pass()
      },
      reopen: async () => {
        await press('Done')
        await act(async () => {
          endModalAnimations()
        })
        expect(
          document.querySelector('[aria-label="Done"]'),
          'the sheet has gone'
        ).equals(null)
        await press('Change guardians and family')
        await pass()
      },
      holdAdd: (late = false) => {
        serverLate = late
        const [wait, release] = hold()
        held = wait
        return release
      },
      holdRemove: () => {
        const [wait, release] = hold()
        removal = wait
        return release
      },
      holdReread: () => {
        const [wait, release] = hold()
        reread = wait
        return async () => {
          reread = undefined
          await release()
        }
      },
      failReads: () => {
        failing = true
      }
    }
  }
  const both = (
    ...names: string[]
  ): Array<{ names: string[]; cannot: boolean }> => [
    { names, cannot: false },
    { names, cannot: false }
  ]

  for (const screen of SCREENS)
    for (const justLanded of [false, true])
      for (const how of LATE) {
        const whose = `the first read of ${screen} ${how} late, of ${
          justLanded ? 'a player who just landed' : 'any player'
        }`
        it(
          `keeps the list after an Add when ${whose}`,
          steadily(async () => {
            const page = await bothOpen(screen, justLanded)
            await page.add('Blake C')
            expect(page.shows()).deep.equals(both('Gale G', 'Blake C'))
            await page.late(how)
            expect(page.shows()).deep.equals(both('Gale G', 'Blake C'))
          })
        )

        it(
          `keeps the list after a Remove when ${whose}`,
          steadily(async () => {
            const page = await bothOpen(screen, justLanded)
            await page.add('Blake C')
            await page.remove('Gale G')
            expect(page.shows()).deep.equals(both('Blake C'))
            await page.late(how)
            expect(page.shows()).deep.equals(both('Blake C'))
          })
        )

        it(
          `shows, with no change made, that ${whose}`,
          steadily(async () => {
            const page = await bothOpen(screen, justLanded)
            await page.late(how)
            const shown = both('Gale G')
            if (how === 'fails')
              shown[SCREENS.indexOf(screen)] = { names: [], cannot: true }
            expect(page.shows()).deep.equals(shown)
          })
        )
      }

  it(
    'keeps the newer list when two changes are answered in the other order, the sheet opened again between them',
    steadily(async () => {
      const page = await bothOpen(undefined, false)
      const release = page.holdAdd()
      await page.add('Blair B')
      await page.reopen()
      await page.add('Blake C')
      const all = both('Gale G', 'Blair B', 'Blake C')
      expect(page.shows()).deep.equals(all)
      // Nor does a read after them put it right.
      page.failReads()
      await release()
      expect(page.shows()).deep.equals(all)
    })
  )

  it(
    'shows everybody when the server does two changes in the other order',
    steadily(async () => {
      const page = await bothOpen(undefined, false)
      const release = page.holdAdd(true)
      await page.add('Blair B')
      await page.reopen()
      await page.add('Blake C')
      expect(page.shows()).deep.equals(both('Gale G', 'Blake C'))
      await release()
      expect(page.shows()).deep.equals(both('Gale G', 'Blair B', 'Blake C'))
    })
  )

  for (const how of LATE)
    it(
      `never lists somebody removed when the first read of Player Settings ${how} before the others are read again`,
      steadily(async () => {
        const page = await bothOpen('Player Settings', false)
        const release = page.holdReread()
        await page.remove('Gale G')
        await page.late(how)
        expect(page.shows()[0]).deep.equals({ names: [], cannot: false })
        await release()
        expect(page.shows()).deep.equals(both())
      })
    )

  it(
    'never lists somebody removed when an Add sent before answers before the others are read again',
    steadily(async () => {
      const page = await bothOpen('Player Settings', false)
      const answerAdd = page.holdAdd()
      await page.add('Blair B')
      await page.reopen()
      const release = page.holdReread()
      await page.remove('Gale G')
      await answerAdd()
      expect(page.shows()[0]).deep.equals({ names: [], cannot: false })
      await release()
      expect(page.shows()).deep.equals(both('Blair B'))
    })
  )

  it(
    'keeps somebody linked while a Remove was out when the others cannot be read again',
    steadily(async () => {
      const page = await bothOpen(undefined, false)
      const answerAdd = page.holdAdd(true)
      await page.add('Blair B')
      await page.reopen()
      const release = page.holdRemove()
      await page.remove('Gale G')
      await answerAdd()
      page.failReads()
      await release()
      expect(page.shows()).deep.equals(both('Blair B'))
    })
  )

  it(
    'shows a change in the sheet opened again before it was answered',
    steadily(async () => {
      const page = await bothOpen(undefined, false)
      const release = page.holdAdd()
      await page.add('Blair B')
      page.failReads()
      await page.reopen()
      expect(page.shows()[1]).deep.equals({ names: [], cannot: true })
      await release()
      expect(page.shows()).deep.equals(both('Gale G', 'Blair B'))
    })
  )

  it(
    'takes somebody removed off both when the others cannot be read again',
    steadily(async () => {
      const page = await bothOpen(undefined, false)
      await page.add('Blake C')
      page.failReads()
      await page.remove('Gale G')
      expect(page.shows()).deep.equals(both('Blake C'))
    })
  )
})

describe('a player’s settings form, when its read fails', function () {
  const CANNOT_LOAD = 'Cannot load this player’s settings.'
  const LOADING = 'Loading…'
  /** Runs the page's frames only as a test asks (`play`). */
  let stage: MotionStage | undefined
  /** Holds the waits between tries until a test passes them. */
  let clock: ManualClock | undefined
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    stage?.restore()
    stage = undefined
    clock?.restore()
    clock = undefined
    document.body.replaceChildren()
  })

  const busy = (): HttpError => unavailable('The server is busy; try again')
  const outOfTries = (): HttpError => rateLimited('Too many requests', 60)
  const wait = async (ms: number): Promise<void> => {
    await act(async () => {
      await delay(ms)
    })
  }
  /** Runs the frames of the next `ms`, and lets what they led to finish. */
  const play = async (ms: number): Promise<void> => {
    await stage!.advance(ms)
    await settle()
  }
  const retry = (): HTMLElement | null =>
    document.querySelector('[role="button"][aria-label="Try again"]')
  /** The view that says it is loading. */
  const loadingLine = (): HTMLElement | undefined =>
    [...document.querySelectorAll<HTMLElement>('div')].find(
      node => node.childElementCount === 0 && node.textContent === LOADING
    )
  const formShown = (): boolean =>
    document.querySelector('[aria-label="Jersey number"]') != null

  type Read = 'roster' | 'player' | 'guardians' | 'save' | 'age'
  /** A client whose every request waits for the test to answer it. */
  function waitingClient(): {
    client: TeamStationClient
    asked: (read: Read) => number
    answer: (read: Read, value: unknown) => Promise<void>
  } {
    const counts: Partial<Record<Read, number>> = {}
    const held: Array<{ read: Read; settle: (value: unknown) => void }> = []
    const ask = (read: Read) => async () => {
      counts[read] = (counts[read] ?? 0) + 1
      return await new Promise((resolve, reject) => {
        held.push({
          read,
          settle: value => {
            if (value instanceof Error) reject(value)
            else resolve(value)
          }
        })
      })
    }
    return {
      client: {
        roster: ask('roster'),
        player: ask('player'),
        guardians: ask('guardians'),
        setPlayerSettings: ask('save'),
        setAge: ask('age')
      } as unknown as TeamStationClient,
      asked: read => counts[read] ?? 0,
      // Every one of that kind still waiting gets the same answer.
      answer: async (read, value) => {
        await act(async () => {
          for (const one of held.filter(one => one.read === read)) {
            held.splice(held.indexOf(one), 1)
            one.settle(value)
          }
          await delay(0)
        })
      }
    }
  }
  const person = (birthMonth: string): object => ({
    userId: userIdOfGumbo(7),
    name: 'Jordan P',
    bats: 'right',
    throws: null,
    birthMonth,
    mayClearAge: true
  })
  const pat = {
    userId: userIdOfGumbo(20),
    name: 'Pat P',
    email: 'pat@example.test',
    kind: 'guardian'
  }
  const tab = (client: TeamStationClient, id = 7): React.ReactElement => (
    <PlayerSettingsTab client={client} teamId="t1" userId={userIdOfGumbo(id)} />
  )
  it('S1 asks a busy server again, and draws the form with nothing pressed', async function () {
    clock = manualClock()
    let asked = 0
    const client = settingsClient([jordan], [])
    client.roster = async () => {
      asked++
      if (asked === 1) throw busy()
      return [jordan]
    }
    await render(tab(client))
    expect(asked).equals(1)
    expect(text()).equals(LOADING)
    await clock.advance(1400)
    await settle()
    expect(asked).equals(2)
    expect(formShown()).equals(true)
    expect(text()).not.includes(CANNOT_LOAD)
  })

  it('S2 asks for the player again the same way, away from a team', async function () {
    clock = manualClock()
    let asked = 0
    const client = settingsClient([jordan], [])
    const read = client.player.bind(client)
    client.player = async (...args) => {
      asked++
      if (asked === 1) throw busy()
      return await read(...args)
    }
    await render(
      <PlayerSettingsTab client={client} userId={userIdOfGumbo(7)} />
    )
    expect(asked).equals(1)
    expect(text()).equals(LOADING)
    await clock.advance(1400)
    await settle()
    // The form's two, then the birth month's own.
    expect(asked).equals(3)
    expect(checked('Bats Right')).equals(true)
  })

  it('S3 says the settings cannot load once it is out of tries, and Try again draws them; S4 or says so again', async function () {
    const { client, asked, answer } = waitingClient()
    await render(tab(client))
    await answer('roster', outOfTries())
    await wait(300)
    expect(text()).equals(`${CANNOT_LOAD}Try again`)
    expect(document.querySelector('[role="alert"]')?.textContent).equals(
      CANNOT_LOAD
    )

    await press('Try again')
    expect(asked('roster')).equals(2)
    await wait(300)
    expect(text()).equals(LOADING)
    await answer('roster', outOfTries())
    await wait(300)
    expect(text()).equals(`${CANNOT_LOAD}Try again`)

    await press('Try again')
    await wait(300)
    expect(text()).equals(LOADING)
    await answer('roster', [jordan])
    await wait(300)
    expect(formShown()).equals(true)
    expect(asked('roster')).equals(3)
  })

  it('S5 takes a refusal and a player not on the team as the answer, and offers Try again for one of the wrong shape', async function () {
    clock = manualClock()
    for (const [given, said, again] of [
      [forbidden(), CANNOT_LOAD, false],
      [[], 'This player is not on this team’s roster.', false],
      [new TypeError('Expected a string'), CANNOT_LOAD, true]
    ] as const) {
      const { client, asked, answer } = waitingClient()
      await render(tab(client))
      await answer('roster', given)
      await clock.advance(1400)
      await settle()
      expect(text()).equals(again ? `${said}Try again` : said)
      expect(retry() != null).equals(again)
      expect(asked('roster')).equals(1)
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      document.body.replaceChildren()
    }
  })

  it('S6 asks no more for a player it no longer shows, or once it is gone', async function () {
    clock = manualClock()
    const { client, asked, answer } = waitingClient()
    const users: unknown[] = []
    const roster = client.roster.bind(client)
    let userId = 7
    client.roster = async (...args) => {
      users.push(userId)
      return await roster(...args)
    }
    await render(tab(client))
    await answer('roster', busy())
    userId = 8
    await act(async () => {
      root!.render(<ThemeProvider>{tab(client, 8)}</ThemeProvider>)
    })
    expect(users).deep.equals([7, 8])
    await clock.advance(1400)
    await settle()
    // The first player's wait ended with them.
    expect(users).deep.equals([7, 8])
    await answer('roster', busy())
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    await clock.advance(1400)
    await settle()
    expect(asked('roster')).equals(2)
  })

  describe('of a player this phone made, opened by the id it gave him (U7)', function () {
    const TEMP = userIdOfGumbo(5001)
    const landed: PlayersMade = new Map([
      [5001, { serverId: 7, userId: userIdOfGumbo(7), cardId: TEMP }]
    ])
    const waiting: PlayersMade = new Map([
      [5001, { serverId: null, userId: null, cardId: TEMP }]
    ])
    /** The phone's client, whose roster and saves the test answers. */
    const phoneWith = (now: {
      made: PlayersMade
      roster: RosterEntry[]
    }): TeamStationClient => {
      const phone = new CachingClient({
        baseUrl: 'http://x/api/v1',
        openCache: async () => {
          throw new Error('no file')
        }
      })
      return Object.assign(phone, settingsClient([], []), {
        playersMade: () => now.made,
        roster: async () => now.roster
      })
    }
    const settings = (client: TeamStationClient): React.ReactElement => (
      <PlayerSettingsTab client={client} teamId="t1" userId={TEMP} />
    )
    const jersey = (): string =>
      (labelled('Jersey number') as HTMLInputElement).value
    const close = async (): Promise<void> => {
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      document.body.replaceChildren()
    }

    it(
      'draws his form from the phone’s own roster while he waits, and by the server’s id once he has landed',
      steadily(async () => {
        const held = { ...jordan, userId: TEMP, gumboId: 5001 }
        for (const now of [
          { made: waiting, roster: [held] },
          { made: landed, roster: [jordan] }
        ]) {
          await render(settings(phoneWith(now)))
          expect(jersey()).equals('4')
          await close()
        }
      })
    )

    it('never says he is not on the roster while he waits: it asks again, draws him when he lands meanwhile, and keeps what is typed after', async function () {
      clock = manualClock()
      const now = { made: waiting, roster: [] as RosterEntry[] }
      await render(settings(phoneWith(now)))
      expect(text()).equals(LOADING)
      now.made = landed
      now.roster = [jordan]
      await clock.advance(1400)
      await settle()
      expect(jersey()).equals('4')
      await act(async () => {
        const input = labelled('Jersey number') as HTMLInputElement
        Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          'value'
        )!.set!.call(input, '42')
        input.dispatchEvent(new window.Event('input', { bubbles: true }))
      })
      await clock.advance(5000)
      await settle()
      expect(jersey()).equals('42')
    })

    it('asks again for a roster sent before he landed and answered without him after, and never says he is not on it', async function () {
      clock = manualClock()
      const now = { made: waiting, roster: [] as RosterEntry[] }
      const client = phoneWith(now)
      let answer: (rows: RosterEntry[]) => void = () => undefined
      let reads = 0
      client.roster = async () => {
        if (++reads > 1) return [jordan]
        return await new Promise<RosterEntry[]>(resolve => {
          answer = resolve
        })
      }
      await render(settings(client))
      now.made = landed
      await act(async () => {
        answer([])
      })
      await settle()
      expect(text()).equals(LOADING)
      await clock.advance(1400)
      await settle()
      expect(jersey()).equals('4')
    })

    it(
      'reads the birth month and the guardians it could not, once he has landed, and keeps what is typed above them',
      steadily(async () => {
        const now = { made: waiting, roster: [{ ...jordan, userId: TEMP }] }
        const listeners = new Set<() => void>()
        const asked: string[] = []
        const theirs = async <T,>(id: string, answer: T): Promise<T> => {
          asked.push(id)
          if (id === TEMP) throw unavailable('Cannot load this player.')
          return answer
        }
        const client = Object.assign(phoneWith(now), {
          subscribeOutbox: (listener: () => void) => {
            listeners.add(listener)
            return () => {
              listeners.delete(listener)
            }
          },
          guardians: async (_teamId: string, id: string) =>
            await theirs(id, [
              {
                userId: userIdOfGumbo(11),
                name: 'Pat Guardian',
                email: null,
                kind: 'guardian'
              }
            ]),
          player: async (id: string) =>
            await theirs(id, {
              userId: id,
              name: 'Jordan P',
              birthMonth: '2014-03',
              ageBand: 'under13',
              mayClearAge: false
            })
        }) as unknown as TeamStationClient
        const tell = async (): Promise<void> => {
          await act(async () => {
            for (const listener of [...listeners]) listener()
            await delay(20)
          })
          await wait(400)
        }
        await render(settings(client))
        await wait(400)
        expect(text()).includes('Cannot load the guardians.')
        const may = (): Element | null =>
          document.querySelector('[aria-label="Month May"]')
        expect(may()).equals(null)
        await type('Jersey number', '42')
        now.made = landed
        now.roster = [jordan]
        asked.length = 0
        await tell()
        expect(asked).deep.equals([userIdOfGumbo(7), userIdOfGumbo(7)])
        expect(text()).not.includes('Cannot load the guardians.')
        expect(text()).includes('Pat Guardian')
        expect(may()).not.equals(null)
        expect(jersey()).equals('42')
        expect(saveDisabled()).equals(false)
        await press('Month May')
        await tell()
        expect(checked('Month May'), 'as chosen').equals(true)
        expect(asked, 'asked again for nothing').has.length(2)
      })
    )

    it('says his settings cannot load, with Try again, when he has not landed within its tries', async function () {
      clock = manualClock()
      await render(settings(phoneWith({ made: waiting, roster: [] })))
      for (const ms of [1400, 2600, 5000]) {
        await clock.advance(ms)
        await settle()
      }
      expect(text()).equals(`${CANNOT_LOAD}Try again`)
    })

    it(
      'still says somebody is not on the roster once he has landed and left it, or was never made here',
      steadily(async () => {
        for (const made of [landed, NO_PLAYERS_MADE]) {
          await render(settings(phoneWith({ made, roster: [] })))
          await wait(300)
          expect(text()).equals('This player is not on this team’s roster.')
          await close()
        }
      })
    )
  })

  describe('on a clock of the test’s own', function () {
    beforeEach(function () {
      mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
    })
    afterEach(function () {
      mock.timers.reset()
    })
    /** Runs the clock a second at a time, each answer landing in its own. */
    const tick = async (seconds: number): Promise<void> => {
      for (let second = 0; second < seconds; second++)
        await act(async () => {
          mock.timers.tick(1000)
          await new Promise(resolve => setImmediate(resolve))
        })
    }

    it('S7 asks a server that stays busy four times, then not again until Try again, which asks four more', async function () {
      let asked = 0
      const client = settingsClient([jordan], [])
      client.roster = async () => {
        asked++
        throw busy()
      }
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(<ThemeProvider>{tab(client)}</ThemeProvider>)
      })
      expect(asked).equals(1)
      for (const round of [1, 2]) {
        for (let second = 0; second < 30 && retry() == null; second++)
          await tick(1)
        expect(asked, `round ${round}`).equals(4 * round)
        await tick(60)
        expect(asked, `a minute after round ${round}`).equals(4 * round)
        expect(text()).includes(CANNOT_LOAD)
        await act(async () => {
          if (round === 1) retry()!.click()
        })
        if (round === 1) await tick(1)
      }
    })
  })

  it('S8 draws the card that leaves and the one that comes together, then only the one that came', async function () {
    stage = await motionStage()
    const { client, answer } = waitingClient()
    await render(tab(client))
    expect(leaving(LOADING)).deep.equals([false])

    await answer('roster', outOfTries())
    expect(leaving(LOADING)).deep.equals([true])
    expect(leaving(CANNOT_LOAD)).deep.equals([false])
    await play(400)
    expect(text()).equals(`${CANNOT_LOAD}Try again`)

    await press('Try again')
    expect(leaving(CANNOT_LOAD)).deep.equals([true])
    expect(leaving(LOADING)).deep.equals([false])
    await play(400)
    expect(text()).equals(LOADING)

    await answer('roster', [{ ...jordan, ownIdentity: true }])
    expect(leaving(LOADING)).deep.equals([true])
    expect(formShown()).equals(true)
    await play(400)
    expect(leaving(LOADING)).deep.equals([])
    expect(formShown()).equals(true)
  })

  it('S9 brings in the birth month and the guardians’ answers, and each form’s lines, as others leave', async function () {
    stage = await motionStage()
    for (const [given, said] of [
      [[pat], 'Pat P'],
      [[], 'Nobody is linked yet.'],
      [new Error('offline'), 'Cannot load the guardians.']
    ] as const) {
      const { client, answer } = waitingClient()
      await render(tab(client))
      await answer('roster', [jordan])
      await play(400)
      expect(leaving(LOADING)).deep.equals([false])
      await answer('guardians', given)
      expect(leaving(LOADING), said).deep.equals([true])
      expect(leaving(said), said).deep.equals([false])
      await play(400)
      expect(leaving(LOADING), said).deep.equals([])
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      document.body.replaceChildren()
    }

    const { client, answer } = waitingClient()
    await render(tab(client))
    await answer('roster', [jordan])
    await answer('guardians', [])
    await play(400)
    expect(text()).not.includes('Birth month')
    await answer('player', person('2014-03'))
    const born = document.querySelector<HTMLElement>(
      '[aria-label="Save birth month"]'
    )!
    // Just come, it is still growing.
    expect(growing(born)).equals(true)
    await play(400)
    expect(growing(born)).equals(false)

    // The player form's error, then its problem line, then Saved.
    await type('Jersey number', '14')
    await press('Save')
    await answer('save', new Error('Cannot save now'))
    expect(leaving('Cannot save now')).deep.equals([false])
    await play(400)
    await press('Save')
    expect(leaving('Cannot save now')).deep.equals([true])
    await answer('save', { ...jordan, jersey: '14' })
    expect(leaving('Saved.')).deep.equals([false])
    await play(400)
    expect(leaving('Cannot save now')).deep.equals([])
    await type('Jersey number', '1a')
    expect(leaving('Saved.')).deep.equals([true])
    expect(leaving('Use digits for the jersey number.')).deep.equals([false])
    await play(400)
    await type('Jersey number', '14')
    expect(leaving('Use digits for the jersey number.')).deep.equals([true])
    await play(400)

    // The birth month's own two lines.
    await press('Month May')
    await press('Save birth month')
    await answer('age', new Error('Not this one'))
    expect(leaving('Not this one')).deep.equals([false])
    await play(400)
    await press('Save birth month')
    expect(leaving('Not this one')).deep.equals([true])
    await answer('age', { band: 'minor', birthMonth: '2014-05' })
    expect(leaving('Birth month saved.')).deep.equals([false])
    await play(400)
    await press('Month June')
    expect(leaving('Birth month saved.')).deep.equals([true])
    await play(400)
    expect(text()).not.includes('Birth month saved.')
  })

  it('S11 draws nothing of the first player from the commit that asks for another', async function () {
    stage = await motionStage()
    const { client, answer } = waitingClient()
    const drawn: string[] = []
    function EachCommit({ id }: { id: number }): React.ReactElement {
      useLayoutEffect(() => {
        drawn.push(pageSays())
      })
      return tab(client, id)
    }
    await render(<EachCommit id={7} />)
    await answer('roster', [
      {
        ...jordan,
        nameDetails: {
          firstName: 'Mookie',
          lastName: 'Betts',
          displayName: 'Mookie Betts'
        }
      }
    ])
    await answer('player', person('2014-03'))
    await answer('guardians', [pat])
    await type('Jersey number', '14')
    await press('Save')
    await play(400)
    const SECRETS = ['Mookie', 'Betts', '2014', 'Pat P', 'pat@example.test']
    for (const secret of SECRETS) expect(pageSays()).includes(secret)

    drawn.length = 0
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <EachCommit id={8} />
        </ThemeProvider>
      )
    })
    drawn.push(pageSays())
    await play(16)
    drawn.push(pageSays())
    // The first player's save, answered now, reaches nothing on the page.
    await answer('save', {
      ...jordan,
      nameDetails: {
        firstName: 'Mookie',
        lastName: 'Betts',
        displayName: 'Mookie Betts'
      }
    })
    await play(400)
    drawn.push(pageSays())
    for (const [index, page] of drawn.entries())
      for (const secret of SECRETS)
        expect(page, `commit ${index}`).not.includes(secret)
    endFades()
    expect(text()).equals(LOADING)
  })

  it('S13 follows each change made in the guardians’ sheet', async function () {
    stage = await motionStage()
    const sam = {
      userId: userIdOfGumbo(21),
      name: 'Sam P',
      email: null,
      kind: 'family'
    }
    let list = [pat, sam] as Array<typeof pat | typeof sam>
    let joins: typeof pat | typeof sam = pat
    const client = Object.assign(settingsClient([jordan], []), {
      guardians: async () => list,
      removeGuardian: async (
        _teamId: string,
        _playerId: string,
        userId: string
      ) => {
        list = list.filter(one => one.userId !== userId)
      },
      addGuardian: async () => {
        list = [...list, joins]
        return { guardians: list }
      }
    }) as unknown as TeamStationClient
    let arranged = 0
    const host = await render(
      <PlayerSettingsTab
        client={client}
        teamId="t1"
        userId={userIdOfGumbo(7)}
        onArranged={() => {
          arranged++
        }}
      />
    )
    await play(400)
    /** The tab alone: the sheet is drawn outside it, with its own rows. */
    const tabSays = (): string => host.textContent ?? ''
    const NOBODY = 'Nobody is linked yet.'
    expect(tabSays()).includes('Pat PGuardian · pat@example.testSam PFamily')
    await press('Change guardians and family')

    // One of two: with motion on their row fades as it shrinks.
    const before = arranged
    await press('Remove Pat P')
    expect(arranged).equals(before + 1)
    expect(leaving('Pat P', host)).deep.equals([true])
    expect(tabSays()).includes('Sam PFamily')
    await play(400)
    endFades()
    expect(tabSays()).not.includes('Pat P')
    expect(tabSays()).includes('Sam PFamily')

    // The last: the list goes as the empty line comes.
    await press('Remove Sam P')
    expect(arranged).equals(before + 2)
    expect(leaving('Sam P', host)).deep.equals([true])
    expect(tabSays()).includes(NOBODY)
    await play(400)
    endFades()
    expect(tabSays()).not.includes('Sam P')
    expect(tabSays()).includes(NOBODY)

    // Somebody taken off before is listed again, alone.
    await type('E-mail address or name', 'pat@example.test')
    await press('Add by e-mail')
    expect(arranged).equals(before + 3)
    await play(400)
    endFades()
    expect(tabSays()).includes('Pat PGuardian · pat@example.test')
    expect(tabSays()).not.includes('Sam P')
    expect(tabSays()).not.includes(NOBODY)

    // And one who joins a list on show.
    joins = sam
    await type('E-mail address or name', 'sam@example.test')
    await press('Add by e-mail')
    const joined = [...host.querySelectorAll<HTMLElement>('div')].find(
      node => node.textContent === 'Sam P'
    )
    expect(growing(joined)).equals(true)
    await play(400)
    endFades()
    expect(tabSays()).includes('Pat PGuardian · pat@example.testSam PFamily')
    expect(growing(joined)).equals(false)
  })

  it('S15 tells its page of Try again on the form’s own error too, as it reads the roster again', async function () {
    const { client, asked, answer } = waitingClient()
    let retried = 0
    await render(
      <PlayerSettingsTab
        client={client}
        teamId="t1"
        userId={userIdOfGumbo(7)}
        onRetry={() => {
          retried++
        }}
      />
    )
    await answer('roster', outOfTries())
    expect(retried).equals(0)
    await press('Try again')
    expect(retried).equals(1)
    expect(asked('roster')).equals(2)
  })

  it('S16 tells its page while its error with Try again is on show, and once it is not', async function () {
    const { client, answer } = waitingClient()
    const told: boolean[] = []
    const failing = (): boolean | undefined => told.at(-1)
    await render(
      <PlayerSettingsTab
        client={client}
        teamId="t1"
        userId={userIdOfGumbo(7)}
        onFailing={now => {
          told.push(now)
        }}
      />
    )
    expect(failing()).equals(false)
    await answer('roster', outOfTries())
    expect(failing()).equals(true)
    await press('Try again')
    expect(failing()).equals(false)
    // A refusal has no Try again.
    await answer('roster', forbidden())
    expect(text()).includes(CANNOT_LOAD)
    expect(failing()).equals(false)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <PlayerSettingsTab
            client={client}
            teamId="t1"
            userId={userIdOfGumbo(7)}
            access="failed"
            onFailing={now => {
              told.push(now)
            }}
          />
        </ThemeProvider>
      )
    })
    expect(failing()).equals(true)
    await act(async () => {
      root!.render(<></>)
    })
    expect(failing()).equals(false)
  })

  it('S12 reads nothing while it is asked whether the viewer may, says so when that fails, and keeps its card once they may', async function () {
    const { client, asked, answer } = waitingClient()
    let retried = 0
    const show = async (access?: 'asking' | 'failed'): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <PlayerSettingsTab
              client={client}
              teamId="t1"
              userId={userIdOfGumbo(7)}
              access={access}
              onRetry={() => {
                retried++
              }}
            />
          </ThemeProvider>
        )
      })
      await wait(300)
    }
    await render(<></>)
    await show('asking')
    expect(text()).equals(LOADING)
    await show('failed')
    expect(text()).equals(`${CANNOT_LOAD}Try again`)
    await press('Try again')
    expect(retried).equals(1)
    expect(asked('roster')).equals(0)
    await show('asking')
    expect(text()).equals(LOADING)
    const card = loadingLine()
    await show()
    expect(text()).equals(LOADING)
    expect(loadingLine()).equals(card)
    expect(asked('roster')).equals(1)
    await answer('roster', [jordan])
    await wait(300)
    expect(formShown()).equals(true)

    // Asked again over the form: it goes, and what was typed goes with it.
    await type('Jersey number', '14')
    await show('asking')
    expect(text()).equals(LOADING)
    expect(asked('roster')).equals(1)
    await show()
    expect(asked('roster')).equals(2)
    await answer('roster', [jordan])
    await wait(300)
    expect(
      document.querySelector<HTMLInputElement>('[aria-label="Jersey number"]')
        ?.value
    ).equals('4')
  })
})
