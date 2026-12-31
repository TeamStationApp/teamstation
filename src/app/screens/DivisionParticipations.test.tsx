import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import { TeamStationClient } from '../../common/api'
import { asPublicGroup } from '../../common/publicGroups'
import {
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
import { EXIT_MS } from '../components/stateMotion'
import {
  DivisionParticipations,
  participationExplanation
} from './DivisionParticipations'
import { managedParticipationHint } from './participationExplanation'
import { ParticipationList } from './ParticipationList'

const divisions = ['Winter Weekends', 'Spring Playoffs'].map((name, i) =>
  asPublicGroup({
    kind: 'division',
    id: `division-${i}`,
    name,
    imageUrl: null,
    locality: null
  })
)
const NONE: ReadonlySet<string> = new Set()
const SHEET = '[aria-label="Leave division"]'
/** Waits for the sheet to slide away, as it does once answered. */
const sheetLeaves = async (): Promise<void> => {
  await settle(EXIT_MS + 150)
  expect(document.querySelector(SHEET)).equals(null)
}
describe('confirmed division participation departure', () => {
  afterEach(unmount)
  const client = (): TeamStationClient =>
    new TeamStationClient({ baseUrl: '/api/v1' })
  it('hides an empty list and respects a disabled parent form', async () => {
    const api = client()
    await mount(
      <DivisionParticipations
        client={api}
        teamId="canonical"
        teamName="Bluebirds"
        managedIds={NONE}
        divisions={[]}
        onLeft={() => {}}
      />
    )
    expect(text()).not.includes('DIVISION PARTICIPATIONS')
    await unmount()
    await mount(
      <DivisionParticipations
        client={api}
        teamId="canonical"
        teamName="Bluebirds"
        managedIds={NONE}
        divisions={divisions}
        disabled
        onLeft={() => {}}
      />
    )
    expect(
      find('Leave division Winter Weekends')?.getAttribute('aria-disabled')
    ).equals('true')
    await press('Leave division Winter Weekends')
    expect(document.querySelector('[aria-label="Leave division"]')).equals(null)
  })
  it('keeps the explanation outside one card and dismisses without a write', async () => {
    const api = client()
    let writes = 0
    api.endParticipation = async () => {
      writes++
    }
    await mount(
      <DivisionParticipations
        client={api}
        teamId="canonical"
        teamName="Bluebirds"
        managedIds={NONE}
        divisions={divisions}
        onLeft={() => {}}
      />
    )
    const card = document.querySelector(
      '[data-testid="division-participations-card"]'
    )!
    expect(card.textContent)
      .includes('Winter Weekends')
      .and.includes('Spring Playoffs')
    expect(card.textContent).not.includes(participationExplanation)
    expect(text().split(participationExplanation)).length(2)
    await press('Leave division Winter Weekends')
    expect(text()).includes('Leave Winter Weekends?')
    await press('Cancel')
    await sheetLeaves()
    await press('Leave division Spring Playoffs')
    await press('Cancel division departure')
    expect(writes).equals(0)
  })
  it('retries a rejected write and refreshes only the selected division/team once', async () => {
    const api = client()
    let attempts = 0
    let refreshed = 0
    api.endParticipation = async (division, team) => {
      expect([division, team]).deep.equals(['division-1', 'canonical'])
      if (++attempts === 1) throw new Error('Division unavailable')
    }
    await mount(
      <DivisionParticipations
        client={api}
        teamId="canonical"
        teamName="Bluebirds"
        managedIds={NONE}
        divisions={divisions}
        onLeft={() => {
          refreshed++
        }}
      />
    )
    await press('Leave division Spring Playoffs')
    await press('Leave Spring Playoffs')
    expect(text()).includes('Division unavailable')
    expect(refreshed).equals(0)
    await press('Leave Spring Playoffs')
    expect(refreshed).equals(1)
    await sheetLeaves()
  })
  it('guards duplicate taps, busy dismissal and a completion after unmount', async () => {
    const api = client()
    let finish!: () => void
    let writes = 0
    let refreshed = 0
    api.endParticipation = async () => {
      writes++
      await new Promise<void>(resolve => {
        finish = resolve
      })
    }
    await mount(
      <DivisionParticipations
        client={api}
        teamId="canonical"
        teamName="Bluebirds"
        managedIds={NONE}
        divisions={divisions}
        onLeft={() => {
          refreshed++
        }}
      />
    )
    await press('Leave division Winter Weekends')
    await act(async () => {
      const button = find('Leave Winter Weekends')!
      button.click()
      button.click()
    })
    expect(writes).equals(1)
    expect(find('Cancel')?.getAttribute('aria-disabled')).equals('true')
    await press('Cancel division departure')
    expect(document.querySelector('[aria-label="Leave division"]')).not.equals(
      null
    )
    await unmount()
    await act(async () => {
      finish()
    })
    expect(refreshed).equals(0)
  })
  for (const { changes, refreshed } of [
    { changes: 'its list', refreshed: 1 },
    { changes: 'its team', refreshed: 0 }
  ])
    it(`reads the list again ${refreshed === 1 ? '' : 'not at all '}when ${changes} changed while the write was out`, async () => {
      const api = client()
      let finish!: () => void
      api.endParticipation = async () => {
        await new Promise<void>(resolve => {
          finish = resolve
        })
      }
      let reads = 0
      let change: () => void = () => undefined
      function Host(): React.ReactElement {
        const [changed, setChanged] = React.useState(false)
        change = () => {
          setChanged(true)
        }
        return (
          <DivisionParticipations
            client={api}
            teamId={changed && refreshed === 0 ? 'another' : 'canonical'}
            teamName="Bluebirds"
            managedIds={NONE}
            divisions={
              changed && refreshed === 1
                ? divisions.map(one => ({ ...one, name: `${one.name} B` }))
                : divisions
            }
            onLeft={() => {
              reads++
            }}
          />
        )
      }
      await mount(<Host />)
      await press('Leave division Winter Weekends')
      await press('Leave Winter Weekends')
      await act(async () => {
        change()
      })
      await act(async () => {
        finish()
      })
      expect(reads).equals(refreshed)
    })
  it('eases every Leave to faint and back while the page is busy', async () => {
    const api = client()
    const draw = async (disabled: boolean): Promise<void> => {
      await redraw(
        <DivisionParticipations
          client={api}
          teamId="canonical"
          teamName="Bluebirds"
          managedIds={NONE}
          divisions={divisions}
          disabled={disabled}
          onLeft={() => {}}
        />
      )
    }
    const opacities = (): number[] =>
      divisions.map(({ name }) =>
        Number(getComputedStyle(find(`Leave division ${name}`)!).opacity)
      )
    await draw(false)
    expect(opacities()).deep.equals([1, 1])
    await draw(true)
    await settle(50)
    for (const opacity of opacities()) expect(opacity).within(0.51, 0.99)
    await settle(250)
    for (const opacity of opacities()) expect(opacity).closeTo(0.5, 0.001)
    await draw(false)
    await settle(250)
    for (const opacity of opacities()) expect(opacity).closeTo(1, 0.001)
  })
  it('shows a retryable fallback for non-Error rejections', async () => {
    const api = client()
    api.endParticipation = async () => {
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- Exercise the unknown-rejection fallback.
      await Promise.reject({ offline: true })
    }
    await mount(
      <DivisionParticipations
        client={api}
        teamId="canonical"
        teamName="Bluebirds"
        managedIds={NONE}
        divisions={divisions}
        onLeft={() => {}}
      />
    )
    await press('Leave division Winter Weekends')
    await press('Leave Winter Weekends')
    expect(text()).includes('Participation could not end. Retry.')
    await press('Cancel')
  })

  for (const side of ['team', 'division'] as const)
    it(`lets the sheet leave the way it came once the ${side}’s last participation has ended`, async () => {
      const restore = preferMotion(false)
      try {
        const api = client()
        api.endParticipation = async () => {}
        function Host(): React.ReactElement {
          const [groups, setGroups] = React.useState(divisions.slice(0, 1))
          return (
            <ParticipationList
              client={api}
              owner={{ kind: side, id: 'canonical', name: 'Bluebirds' }}
              groups={groups}
              managedIds={NONE}
              // Read again, and answered before the sheet has gone.
              onLeft={() => {
                setGroups([])
              }}
            />
          )
        }
        await mount(<Host />)
        const [ask, confirm] =
          side === 'team'
            ? ['Leave division Winter Weekends', 'Leave Winter Weekends']
            : [
                'End participation for Winter Weekends',
                'Confirm end participation'
              ]
        await press(ask)
        const sheet = find(confirm)!.closest('[aria-modal="true"]')
        await press(confirm)
        // The same sheet is still drawn, on its way out.
        expect(document.contains(sheet)).equals(true)
        await settle(EXIT_MS + 150)
        expect(find(confirm)).equals(undefined)
        expect(text()).equals('')
      } finally {
        restore()
      }
    })

  describe('of a division that manages the team', () => {
    let restore: (() => void) | undefined
    afterEach(() => {
      restore?.()
      restore = undefined
    })
    const draw = (
      api: TeamStationClient,
      shown = divisions,
      managed: ReadonlySet<string> = new Set(['division-0'])
    ): React.ReactElement => (
      <DivisionParticipations
        client={api}
        teamId="canonical"
        teamName="Bluebirds"
        divisions={shown}
        managedIds={managed}
        onLeft={() => {}}
      />
    )
    const row = (name: string): HTMLElement | undefined =>
      find(`Leave division ${name}`)

    it('says that its management ends too, and says nothing of one that manages nothing', async () => {
      await mount(draw(client()))
      expect(text()).includes(managedParticipationHint)
      expect(text()).not.includes(participationExplanation)
      await press('Leave division Winter Weekends')
      expect(document.querySelector(SHEET)?.textContent).includes(
        'Winter Weekends also stops managing Bluebirds, and its administrators lose their access to the team. Scheduled games stay as they are.'
      )
      await press('Cancel')
      await sheetLeaves()
      await press('Leave division Spring Playoffs')
      expect(document.querySelector(SHEET)?.textContent)
        .includes(participationExplanation)
        .and.not.includes('managing')
    })

    it('closes the row that left with its height, and cross-fades the hint', async () => {
      restore = preferMotion(false)
      const api = client()
      await mount(draw(api))
      await layOutAll()
      await redraw(draw(api, divisions.slice(1), NONE))
      // Both are drawn as they give way.
      expect(row('Winter Weekends')).not.equals(undefined)
      expect(text())
        .includes(managedParticipationHint)
        .and.includes(participationExplanation)
      await settle(EXIT_MS + 150)
      expect(row('Winter Weekends')).equals(undefined)
      expect(row('Spring Playoffs')).not.equals(undefined)
      expect(text()).not.includes(managedParticipationHint)
    })

    it('shows a refusal in the sheet, over rows that stay', async () => {
      const api = client()
      api.endParticipation = async () => {
        throw new Error('This change leaves the team with no administrator.')
      }
      await mount(draw(api))
      await press('Leave division Winter Weekends')
      expect(
        document.querySelector('[data-testid="confirmed-action-error"]')
      ).equals(null)
      await press('Leave Winter Weekends')
      expect(
        document.querySelector(
          `${SHEET} [data-testid="confirmed-action-error"]`
        )?.textContent
      ).equals('This change leaves the team with no administrator.')
      expect(row('Winter Weekends')).not.equals(undefined)
    })

    it('closes its section with the last row while the sheet still slides down', async () => {
      restore = preferMotion(false)
      const api = client()
      api.endParticipation = async () => {}
      const section = (): Element | null =>
        document.querySelector('[data-testid="division-participations"]')
      await mount(draw(api, divisions.slice(0, 1)))
      await layOutAll()
      await press('Leave division Winter Weekends')
      await press('Leave Winter Weekends')
      await redraw(draw(api, [], NONE))
      expect(section()?.textContent)
        .includes('DIVISION PARTICIPATIONS')
        .and.includes(managedParticipationHint)
        .and.includes('Winter Weekends')
      expect(document.querySelector(SHEET)).not.equals(null)
      await settle(400)
      expect(section()).equals(null)
      expect(document.querySelector(SHEET)).equals(null)
      // One added is a section again.
      await redraw(draw(api, divisions.slice(1), NONE))
      expect(section()?.textContent).includes('Spring Playoffs')
    })
  })
})
