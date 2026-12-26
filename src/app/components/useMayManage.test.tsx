import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'

import { TeamStationClient } from '../../common/api'
import { find, mount, press, redraw, unmount } from '../../test/gameFormDom'
import { Button } from './Button'
import { HeroControls } from './HeroControls'
import { type ManagedScope, useMayManage } from './useMayManage'

/** A card's controls, their gear as the server's permission says. */
function Card({
  client,
  scopeType = 'team',
  scopeId,
  ask = true
}: {
  client: TeamStationClient
  scopeType?: ManagedScope
  scopeId: string
  ask?: boolean
}): React.ReactElement {
  const shown = useMayManage(client, scopeType, scopeId, ask)
  return <HeroControls kind="Team" gear={{ shown, label: 'Manage' }} />
}

/** Whether a gear is there to be pressed: one sliding away is not. */
function inReach(): boolean {
  const gear = find('Manage')
  return gear != null && gear.closest('[inert], [aria-hidden="true"]') == null
}

describe('scope-bound hero settings permission', () => {
  afterEach(unmount)
  it('hides unknown, denied and stale permissions when changing scopes', async () => {
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    const replies: Array<
      (value: Awaited<ReturnType<TeamStationClient['invites']>>) => void
    > = []
    client.invites = async () =>
      await new Promise(resolve => {
        replies.push(resolve)
      })
    function Harness(): React.ReactElement {
      const [scope, setScope] = useState('first')
      return (
        <>
          <Card client={client} scopeId={scope} />
          <Button
            label="Next scope"
            onPress={() => {
              setScope('second')
            }}
          />
        </>
      )
    }
    await mount(<Harness />)
    expect(inReach()).equals(false)
    await act(async () => {
      replies[0]({ canInvite: true, invites: [] })
    })
    expect(inReach()).equals(true)
    // Out of reach in the render that changes the scope, before any answer.
    act(() => {
      find('Next scope')!.click()
    })
    expect(inReach()).equals(false)
    await press('Next scope')
    expect(inReach()).equals(false)
    expect(replies).length(2)
    await act(async () => {
      replies[1]({ canInvite: false, invites: [] })
    })
    expect(inReach()).equals(false)
  })
  it('does not publish a permission response after unmount and fails closed offline', async () => {
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    let reply!: (
      value: Awaited<ReturnType<TeamStationClient['invites']>>
    ) => void
    client.invites = async () =>
      await new Promise(resolve => {
        reply = resolve
      })
    await mount(<Card client={client} scopeType="league" scopeId="first" />)
    await unmount()
    await act(async () => {
      reply({ canInvite: true, invites: [] })
    })
    client.invites = async () => {
      throw new Error('Offline')
    }
    await mount(<Card client={client} scopeType="division" scopeId="second" />)
    expect(inReach()).equals(false)
  })
  it('asks only while it is to, and again each time it is', async () => {
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    const asked: string[] = []
    client.invites = async (scopeType, scopeId) => {
      asked.push(`${scopeType} ${scopeId}`)
      return { canInvite: true, invites: [] }
    }
    await mount(<Card client={client} scopeId="first" ask={false} />)
    expect(asked).deep.equals([])
    expect(inReach()).equals(false)
    await redraw(<Card client={client} scopeId="first" />)
    expect(asked).deep.equals(['team first'])
    expect(inReach()).equals(true)
    await redraw(<Card client={client} scopeId="first" ask={false} />)
    expect(inReach()).equals(false)
    await redraw(<Card client={client} scopeId="first" />)
    expect(asked).deep.equals(['team first', 'team first'])
    expect(inReach()).equals(true)
  })
})
