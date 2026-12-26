import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { TeamStationClient } from '../../common/api'
import { asGroupDetail } from '../../common/publicGroups'
import {
  find,
  mount,
  press as pressNow,
  text,
  unmount
} from '../../test/gameFormDom'
import { motionSettled } from '../../test/motionTesting'
import { lstrings } from '../locales/strings'
import { MembershipAccess } from './MembershipAccess'

const teams = [
  { id: 'owls', name: 'Demo Owls' },
  { id: 'hawks', name: 'Demo Hawks' }
]
function client(external = false): TeamStationClient {
  const api = new TeamStationClient({ baseUrl: '/api/v1' })
  api.group = async ref =>
    asGroupDetail({
      group: {
        ...teams.find(team => team.id === ref.id),
        kind: 'team',
        external,
        imageUrl: null,
        locality: null
      },
      parents: [],
      children: [],
      participatingDivisions: [],
      competingTeams: [],
      games: [],
      staff: [],
      nonMemberView: true,
      canManage: false
    })
  return api
}

/** Presses, and lets what it changed finish fading. */
async function press(label: string): Promise<void> {
  await pressNow(label)
  await motionSettled()
}

describe('membership access requests', () => {
  afterEach(unmount)

  it('requires a team choice, retries the same request, and closes the successful video warning', async () => {
    const api = client()
    const requests: unknown[] = []
    api.inviteRelationship = async request => {
      requests.push(request)
      if (requests.length === 1) throw new Error('Please retry')
      return { id: 'request-demo', status: 'pending' }
    }
    let closed = 0
    await mount(
      <MembershipAccess
        client={api}
        signedIn
        teams={teams}
        resource="videos"
        presentation="sheet"
        onSignIn={() => undefined}
        onClose={() => {
          closed++
        }}
      />
    )
    await press('Request membership')
    await press('Send request')
    expect(text()).includes('Choose the team you want to join.')
    expect(requests).length(0)
    await press('Demo Hawks')
    await press('Send request')
    expect(text()).includes('Please retry')
    await press('Send request')
    expect(requests).length(2)
    expect(requests[1]).deep.equals(requests[0])
    expect(requests[0]).includes({ kind: 'membership', teamId: 'hawks' })
    expect(text()).includes('Membership request sent')
    expect(text()).includes('Videos become available after approval.')
    await press('Done')
    expect(closed).equals(1)
  })

  it('selects the only available team and replaces the inline stats action with confirmation', async () => {
    const api = client()
    let selected: unknown
    api.inviteRelationship = async request => {
      selected = request
      return { id: 'request-demo', status: 'pending' }
    }
    await mount(
      <MembershipAccess
        client={api}
        signedIn
        teams={teams.slice(0, 1)}
        onSignIn={() => undefined}
      />
    )
    expect(text()).includes('this team to see individual player stats')
    await press('Request membership')
    await press('Send request')
    expect(selected).includes({ teamId: 'owls' })
    expect(text()).includes(
      'Individual player stats become available after approval.'
    )
    expect(find('Send request')).equals(undefined)
  })

  it('keeps failed group lookups retryable and refuses teams that cannot accept requests', async () => {
    const api = client(true)
    const group = api.group.bind(api)
    let attempts = 0
    api.group = async ref => {
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- Exercise an untyped transport rejection.
      if (++attempts === 1) throw 'offline'
      return await group(ref)
    }
    await mount(
      <MembershipAccess
        client={api}
        signedIn
        teams={teams.slice(0, 1)}
        onSignIn={() => undefined}
      />
    )
    await press('Request membership')
    expect(text()).includes('The request could not be sent. Please try again.')
    await press('Request membership')
    expect(text()).includes(
      'These teams do not accept membership requests yet.'
    )
    expect(find('Send request')).equals(undefined)
  })

  it('closes the warning before taking a guest to sign in', async () => {
    const actions: string[] = []
    await mount(
      <MembershipAccess
        client={client()}
        signedIn={false}
        teams={teams}
        presentation="sheet"
        onClose={() => {
          actions.push('close')
        }}
        onSignIn={() => {
          actions.push('signIn')
        }}
      />
    )
    expect(text()).includes(
      'Log in or create an account first to request membership.'
    )
    await press('Log in / Sign up')
    expect(actions).deep.equals(['close', 'signIn'])
  })

  it('names the live game and its replay to a guest, and takes them to sign in', async () => {
    const actions: string[] = []
    await mount(
      <MembershipAccess
        client={client()}
        signedIn={false}
        teams={teams}
        resource="replay"
        presentation="sheet"
        onClose={() => {
          actions.push('close')
        }}
        onSignIn={() => {
          actions.push('signIn')
        }}
      />
    )
    expect(text()).includes(lstrings.game_replay_members_only)
    expect(text()).includes(
      'Log in or create an account first to request membership.'
    )
    await press('Log in / Sign up')
    expect(actions).deep.equals(['close', 'signIn'])
  })

  it('requests membership for the replay and names it once the request is sent', async () => {
    const api = client()
    const requests: unknown[] = []
    api.inviteRelationship = async request => {
      requests.push(request)
      return { id: 'request-demo', status: 'pending' }
    }
    let closed = 0
    await mount(
      <MembershipAccess
        client={api}
        signedIn
        teams={teams}
        resource="replay"
        presentation="sheet"
        onSignIn={() => undefined}
        onClose={() => {
          closed++
        }}
      />
    )
    expect(text()).includes(lstrings.game_replay_members_only)
    await press('Request membership')
    await press('Demo Owls')
    await press('Send request')
    expect(requests).length(1)
    expect(requests[0]).includes({ kind: 'membership', teamId: 'owls' })
    expect(text()).includes('Membership request sent')
    expect(text()).includes(lstrings.game_replay_members_after_request)
    await press('Done')
    expect(closed).equals(1)
  })

  it('keeps the videos and stats wording for their own sheets', async () => {
    await mount(
      <MembershipAccess
        client={client()}
        signedIn
        teams={teams}
        resource="videos"
        onSignIn={() => undefined}
      />
    )
    expect(text()).includes(lstrings.game_videos_members_only)
    expect(text()).not.includes(lstrings.game_replay_members_only)
    await unmount()
    await mount(
      <MembershipAccess
        client={client()}
        signedIn
        teams={teams}
        onSignIn={() => undefined}
      />
    )
    expect(text()).includes(lstrings.box_score_members_only)
    expect(text()).not.includes(lstrings.game_replay_members_only)
  })

  it("names the game's Plays inline, its sent detail, and a guest's sign-in first", async () => {
    const api = client()
    api.inviteRelationship = async () => ({
      id: 'request-demo',
      status: 'pending'
    })
    await mount(
      <MembershipAccess
        client={api}
        signedIn
        teams={teams.slice(0, 1)}
        resource="plays"
        onSignIn={() => undefined}
      />
    )
    expect(text()).includes(
      "You need to be a member of one of these teams to see this game's Plays."
    )
    await press('Request membership')
    await press('Send request')
    expect(text()).includes('Membership request sent')
    expect(text()).includes('Plays become available after approval.')
    await unmount()
    let signIns = 0
    await mount(
      <MembershipAccess
        client={api}
        signedIn={false}
        teams={teams}
        resource="plays"
        onSignIn={() => {
          signIns++
        }}
      />
    )
    expect(text()).includes(
      "You need to be a member of one of these teams to see this game's Plays."
    )
    expect(text()).includes(
      'Log in or create an account first to request membership.'
    )
    await press('Log in / Sign up')
    expect(signIns).equals(1)
  })
})
