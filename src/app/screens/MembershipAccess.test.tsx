import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { TeamStationClient } from '../../common/api'
import { asGroupDetail } from '../../common/publicGroups'
import {
  find,
  layOutAll,
  mount,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import {
  NO_SECURE_SOURCE_MESSAGE,
  refusingSource,
  uuidAfter,
  withSecureSource
} from '../../test/secureSource'
import {
  ContentEase,
  ContentShow,
  ContentShrank
} from '../components/contentEase'
import { lstrings } from '../locales/strings'
import { ThemeProvider } from '../theme/ThemeContext'
import { MembershipAccess } from './MembershipAccess'
import { VideoMembershipSheet } from './VideoMembershipSheet'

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
    await withSecureSource(refusingSource, async () => {
      await press('Send request')
    })
    expect(text()).includes(NO_SECURE_SOURCE_MESSAGE)
    expect(requests).length(0)
    await press('Send request')
    expect(text()).includes('Please retry')
    await press('Send request')
    expect(requests).length(2)
    expect(requests[1]).deep.equals(requests[0])
    expect(requests[0]).includes({ kind: 'membership', teamId: 'hawks' })
    expect((requests[0] as { idempotencyKey: string }).idempotencyKey).match(
      uuidAfter('membership-')
    )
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
    await settle()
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
    await settle()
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

describe('the membership wall’s motion', function () {
  let root: Root | undefined
  let restore: () => void = () => undefined

  async function draw(element: React.ReactElement): Promise<void> {
    if (root == null) {
      const host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
    }
    await act(async () => {
      root!.render(<ThemeProvider>{element}</ThemeProvider>)
    })
  }

  beforeEach(() => {
    restore = preferMotion(false)
  })
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()
    restore()
  })

  /** The view whose height eases about `node` (`Reveal`). */
  function roomOf(node: HTMLElement): HTMLElement {
    let at: HTMLElement | null = node.parentElement
    while (at?.style.height === '') at = at.parentElement
    return at!
  }
  const alerts = (): HTMLElement[] => [
    ...document.querySelectorAll<HTMLElement>('[role="alert"]')
  ]
  const requests = (): TeamStationClient => {
    const api = client()
    api.inviteRelationship = async () => ({
      id: 'request-demo',
      status: 'pending'
    })
    return api
  }

  for (const [where, resource] of [
    ['on the Recap', 'recap'],
    ['on the team page’s Stats tab', 'stats']
  ] as const)
    it(`${where}, opens its choices, fades its mark, and closes both and the button once sent`, async () => {
      await draw(
        <MembershipAccess
          client={requests()}
          signedIn
          teams={teams}
          resource={resource}
          onSignIn={() => undefined}
        />
      )
      await layOutAll()
      await settle(300)
      await press('Request membership')
      const choice = find('Demo Hawks')!
      expect(roomOf(choice).style.height).equals('0px')
      await layOutAll()
      await settle(80)
      const midway = parseFloat(roomOf(choice).style.height)
      expect(midway).greaterThan(0).and.lessThan(40)
      await settle(300)
      expect(roomOf(choice).style.height).equals('auto')

      // The ring's dot: drawn while chosen, and as it comes and goes.
      const dot = (): HTMLElement | null =>
        choice.lastElementChild!.querySelector<HTMLElement>(':scope > *')
      expect(dot()).equals(null)
      await press('Demo Hawks')
      await settle(60)
      expect(Number(getComputedStyle(dot()!).opacity))
        .greaterThan(0)
        .and.lessThan(1)
      await settle(250)
      expect(Number(getComputedStyle(dot()!).opacity)).equals(1)
      expect(choice.getAttribute('aria-checked')).equals('true')

      await press('Send request')
      // The words change in place: the old ones over the new, unread.
      expect(
        alerts().map(node => [
          node.textContent,
          node.closest('[aria-hidden="true"]') != null
        ])
      ).deep.equals([
        ['Membership request sent', false],
        [
          resource === 'recap'
            ? lstrings.recap_members_only
            : lstrings.box_score_members_only,
          true
        ]
      ])
      expect(find('Demo Hawks')!.closest('[aria-hidden="true"]')).not.equals(
        null
      )
      await settle(500)
      expect(alerts()).length(1)
      expect(find('Demo Hawks')).equals(undefined)
      expect(document.querySelector('[role="button"]')).equals(null)
      expect(text()).includes(
        resource === 'recap'
          ? lstrings.recap_members_after_request
          : 'Individual player stats become available after approval.'
      )
    })

  it('with Reduce Motion on, stands as tall as it was while what went fades out', async () => {
    restore()
    restore = preferMotion(true)
    await draw(
      <MembershipAccess
        client={requests()}
        signedIn
        teams={teams}
        resource="recap"
        onSignIn={() => undefined}
      />
    )
    await press('Request membership')
    await press('Demo Hawks')
    await settle(300)
    const wall = document.querySelector<HTMLElement>(
      '[data-testid="statsMembershipAccess"]'
    )!
    expect(wall.style.minHeight).equals('')
    await layOutAll(312)
    // Each look of the wall: what it says, how strongly it is drawn, and how
    // many of its words are on their way out.
    const seen: Array<{ sent: boolean; opacity: number; leaving: number }> = []
    const look = (): void => {
      seen.push({
        sent: text().includes('Membership request sent'),
        opacity: Number(wall.style.opacity === '' ? 1 : wall.style.opacity),
        leaving: alerts().filter(
          node => node.closest('[aria-hidden="true"]') != null
        ).length
      })
    }
    const watch = new window.MutationObserver(look)
    watch.observe(wall, {
      attributes: true,
      childList: true,
      subtree: true,
      characterData: true
    })
    await press('Send request')
    // Pressed again as it goes, it sends nothing more.
    expect(find('Send request')!.getAttribute('aria-disabled')).equals('true')
    await settle(160)
    expect(text()).includes('Membership request sent')
    expect(wall.style.minHeight).equals('312px')
    await settle(400)
    watch.disconnect()
    // The old words fade out with the wall, and the new ones come with it.
    const change = seen.findIndex(({ sent }) => sent)
    expect(seen.slice(0, change).some(({ opacity }) => opacity < 1)).equals(
      true
    )
    expect(seen[change].opacity).lessThan(0.05)
    expect(seen.slice(change).every(({ sent }) => sent)).equals(true)
    expect(seen.every(({ leaving }) => leaving === 0)).equals(true)
    expect(seen.at(-1)!.opacity).equals(1)
    expect(wall.style.minHeight).equals('')
  })

  for (const reduced of [false, true])
    it(`${reduced ? 'with Reduce Motion on, ' : ''}has the page show the sent message once, and gives it the room a held height leaves`, async () => {
      restore()
      restore = preferMotion(reduced)
      const shown: Array<[string | undefined, boolean, boolean]> = []
      const eased: number[] = []
      const shrank: Array<[number, string]> = []
      const held = (): string =>
        document.querySelector<HTMLElement>(
          '[data-testid="statsMembershipAccess"]'
        )!.style.minHeight
      await draw(
        <ContentEase.Provider
          value={change => {
            eased.push(change)
            return undefined
          }}
        >
          <ContentShow.Provider
            value={(view, animated) => {
              shown.push([
                (view as unknown as HTMLElement).dataset.testid,
                animated,
                (view as unknown as HTMLElement).style.opacity === '0'
              ])
            }}
          >
            <ContentShrank.Provider
              value={by => {
                shrank.push([by, held()])
              }}
            >
              <MembershipAccess
                client={requests()}
                signedIn
                teams={teams}
                resource="recap"
                onSignIn={() => undefined}
              />
            </ContentShrank.Provider>
          </ContentShow.Provider>
        </ContentEase.Provider>
      )
      await settle(0)
      await press('Request membership')
      await press('Demo Hawks')
      await settle(300)
      await layOutAll(312)
      eased.length = 0
      shrank.length = 0
      expect(shown).deep.equals([])
      const wall = document.querySelector<HTMLElement>(
        '[data-testid="statsMembershipAccess"]'
      )!
      await press('Send request')
      // With Reduce Motion, not before the wall has faded out where it is.
      expect(shown).length(reduced ? 0 : 1)
      await settle(60)
      if (reduced) {
        expect(shown).length(0)
        expect(Number(wall.style.opacity)).greaterThan(0).and.lessThan(1)
      }
      await settle(160)
      await settle(500)
      expect(shown).deep.equals([['statsMembershipAccess', !reduced, reduced]])
      expect(Number(wall.style.opacity === '' ? 1 : wall.style.opacity)).equals(
        1
      )
      // As it starts to ease, or as it lets its height go.
      expect(eased).deep.equals([-312])
      // Once it no longer stands as tall.
      expect(shrank).deep.equals(reduced ? [[312, '']] : [])
    })

  it('eases an error in where its hint was, and cross-fades the two', async () => {
    await draw(
      <MembershipAccess
        client={requests()}
        signedIn
        teams={teams}
        resource="recap"
        onSignIn={() => undefined}
      />
    )
    await press('Request membership')
    await layOutAll()
    await settle(300)
    await press('Send request')
    const error = [...document.querySelectorAll<HTMLElement>('[dir="auto"]')]
      .filter(node => node.children.length === 0)
      .find(node => node.textContent === 'Choose the team you want to join.')!
    expect(text()).includes('Choose a team. Its administrators')
    await settle(60)
    let faded = 1
    for (
      let at: HTMLElement | null = error;
      at != null;
      at = at.parentElement
    ) {
      const { opacity } = getComputedStyle(at)
      if (opacity !== '') faded *= Number(opacity)
    }
    expect(faded).greaterThan(0).and.lessThan(1)
    await settle(300)
    expect(text()).not.includes('Choose a team. Its administrators')
    // Choosing one answers it, before anything is sent.
    await press('Demo Hawks')
    await settle(300)
    expect(text()).includes('Choose a team. Its administrators')
    expect(text()).not.includes('Choose the team you want to join.')
  })

  it('in its sheet, stays drawn as last seen while it slides away, and starts afresh when opened again', async () => {
    const api = requests()
    const sheet = (
      opening: number,
      visible: boolean,
      resource: 'videos' | 'replay'
    ): React.ReactElement => (
      <VideoMembershipSheet
        key={opening}
        visible={visible}
        client={api}
        signedIn
        teams={teams}
        resource={resource}
        onSignIn={() => undefined}
        onClose={() => undefined}
      />
    )
    await draw(sheet(1, true, 'replay'))
    await settle(400)
    await press('Request membership')
    await layOutAll()
    await settle(300)
    expect(find('Demo Owls')).not.equals(undefined)
    await press('Demo Owls')
    await press('Send request')
    await settle(500)
    expect(find('Demo Owls')).equals(undefined)
    expect(find('Done')).not.equals(undefined)
    await draw(sheet(1, false, 'replay'))
    expect(text()).includes(lstrings.game_replay_members_after_request)
    await settle(400)
    expect(text()).not.includes('Membership request sent')
    await draw(sheet(2, true, 'videos'))
    await settle(400)
    expect(text()).includes(lstrings.game_videos_members_only)
    expect(find('Request membership')).not.equals(undefined)
  })
})
