import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import { TeamStationClient } from '../../common/api'
import { asPublicGroup, type PublicGroup } from '../../common/publicGroups'
import { find, mount, press, unmount } from '../../test/gameFormDom'
import { motionSettled } from '../../test/motionTesting'
import { FollowButton } from './FollowButton'

const hawks = asPublicGroup({
  id: 'tem_hawks',
  kind: 'team',
  name: 'Demo Hawks',
  imageUrl: null,
  locality: null
})

/** A client whose follows answer when the test says. */
function held(): {
  client: TeamStationClient
  answer: (follows: PublicGroup[]) => Promise<void>
  calls: string[]
} {
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  const calls: string[] = []
  let reply!: (follows: PublicGroup[]) => void
  client.follows = async () =>
    await new Promise(resolve => {
      reply = resolve
    })
  client.follow = async ref => {
    calls.push(`follow ${ref.id}`)
    return hawks
  }
  client.unfollow = async ref => {
    calls.push(`unfollow ${ref.id}`)
  }
  return {
    client,
    calls,
    answer: async follows => {
      await act(async () => {
        reply(follows)
      })
      await motionSettled()
    }
  }
}

describe('Follow', () => {
  afterEach(unmount)

  for (const room of [false, true])
    it(`${room ? 'keeps its room' : 'draws nothing'} until the read answers, and follows and stops`, async () => {
      const { client, answer, calls } = held()
      await mount(
        <FollowButton
          client={client}
          group={{ kind: 'team', id: hawks.id }}
          name="Demo Hawks"
          room={room}
        />
      )
      expect(find('Follow Demo Hawks')).equals(undefined)
      const kept = [...document.querySelectorAll<HTMLElement>('div')].some(
        node => getComputedStyle(node).minHeight === '36px'
      )
      expect(kept).equals(room)
      await answer([])
      const button = find('Follow Demo Hawks')
      expect(button).not.equals(undefined)
      await press('Follow Demo Hawks')
      await motionSettled()
      expect(find('Unfollow Demo Hawks')).equals(button)
      await press('Unfollow Demo Hawks')
      await motionSettled()
      expect(find('Follow Demo Hawks')).equals(button)
      expect(calls).deep.equals(['follow tem_hawks', 'unfollow tem_hawks'])
    })

  it('says Following to somebody who already does', async () => {
    const { client, answer } = held()
    await mount(
      <FollowButton
        client={client}
        group={{ kind: 'team', id: hawks.id }}
        name="Demo Hawks"
        room
      />
    )
    await answer([hawks])
    expect(find('Unfollow Demo Hawks')?.textContent).equals('Following')
  })
})
