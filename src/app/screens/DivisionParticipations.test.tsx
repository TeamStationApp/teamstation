import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import { TeamStationClient } from '../../common/api'
import { asPublicGroup } from '../../common/publicGroups'
import { propsAbove } from '../../test/fiberProps'
import {
  animationsEnd,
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
import { type AppModalProps, Modal } from '../components/Modal'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { Reveal, type RevealProps } from '../components/Reveal'
import {
  DivisionParticipations,
  participationExplanation
} from './DivisionParticipations'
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
    expect(document.querySelector('[aria-label="Leave division"]')).equals(null)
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
    expect(document.querySelector('[aria-label="Leave division"]')).equals(null)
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
      const api = client()
      api.endParticipation = async () => {}
      function Host(): React.ReactElement {
        const [groups, setGroups] = React.useState(divisions.slice(0, 1))
        const props = {
          client: api,
          // Read again, and answered before the sheet has gone.
          onLeft: () => {
            setGroups([])
          }
        }
        return side === 'team' ? (
          <DivisionParticipations
            {...props}
            teamId="canonical"
            divisions={groups}
          />
        ) : (
          <ParticipationList
            {...props}
            owner={{ kind: 'division', id: 'canonical', name: 'Demo Division' }}
            groups={groups}
          />
        )
      }
      await mount(
        <ModalPresenceProvider presence={createModalPresence(60000)}>
          <Host />
        </ModalPresenceProvider>
      )
      const [ask, confirm, list] =
        side === 'team'
          ? [
              'Leave division Winter Weekends',
              'Leave Winter Weekends',
              'division-participations'
            ]
          : [
              'End participation for Winter Weekends',
              'Confirm end participation',
              'participating-teams-list'
            ]
      const drawn = (): Element | null =>
        document.querySelector(`[data-testid="${list}"]`)
      await press(ask)
      const button = find(confirm)!
      expect(drawn()).not.equals(null)
      await press(confirm)
      // The list has gone, or is on its way out with nothing in it to press;
      // the same sheet is still drawn, on its way out too.
      const leaving = drawn()
      if (leaving != null)
        expect(propsAbove<RevealProps>(leaving, Reveal).at(-1)?.shown).equals(
          false
        )
      expect(find(confirm)).not.equals(undefined)
      expect(document.contains(button.closest('[aria-modal="true"]'))).equals(
        true
      )
      expect(
        propsAbove<AppModalProps>(find(confirm)!, Modal)[0].visible
      ).equals(false)
      await animationsEnd()
      expect(find(confirm)).equals(undefined)
      expect(drawn()).equals(null)
      expect(text()).equals('')
    })

  it('collapses the division left, with nothing in it to press, then the section with the last', async () => {
    const putBack = preferMotion(false)
    try {
      const api = client()
      api.endParticipation = async () => {}
      let left = divisions
      let read: () => void = () => undefined
      function Host(): React.ReactElement {
        const [groups, setGroups] = React.useState(divisions)
        read = () => {
          setGroups(left)
        }
        return (
          <DivisionParticipations
            client={api}
            teamId="canonical"
            divisions={groups}
            gap={20}
            onLeft={read}
          />
        )
      }
      await mount(<Host />)
      await layOutAll()
      const [winter, spring] = divisions.map(({ name }) =>
        find(`Leave division ${name}`)!
      )
      const around = (node: Element): RevealProps[] =>
        propsAbove<RevealProps>(node, Reveal)
      expect(around(winter).map(({ shown }) => shown)).deep.equals([
        true,
        true,
        true
      ])
      expect(around(winter).at(-1)?.gapBefore).equals(20)

      left = divisions.slice(1)
      await act(async () => {
        read()
      })
      expect(document.contains(winter)).equals(true)
      expect(winter.closest('[inert]')).not.equals(null)
      expect(around(winter)[0].shown).equals(false)
      expect(spring.closest('[inert]')).equals(null)
      expect(around(spring)[0].shown).equals(true)
      // The row that stays can be pressed throughout.
      await press('Leave division Spring Playoffs')
      expect(text()).includes('Leave Spring Playoffs?')
      await press('Cancel')
      await settle(500)
      expect(document.contains(winter)).equals(false)
      expect(document.contains(spring)).equals(true)

      left = []
      await act(async () => {
        read()
      })
      const section = document.querySelector(
        '[data-testid="division-participations"]'
      )!
      expect(section.closest('[inert]')).not.equals(null)
      // Header, hint and card go as one, drawn as they last were.
      expect(section.textContent)
        .includes(participationExplanation)
        .and.includes('Spring Playoffs')
      expect(around(section)[0].shown).equals(false)
      await settle(500)
      expect(document.contains(section)).equals(false)
    } finally {
      putBack()
    }
  })
})
