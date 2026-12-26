import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import { TeamStationClient } from '../../common/api'
import type { PlayerNamePrivacy } from '../../common/playerNamePrivacy'
import { asGroupDetail, type GroupDetail } from '../../common/publicGroups'
import {
  find,
  mount,
  press,
  redraw,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { isLeaving, motionSettled } from '../../test/motionTesting'
import { GroupSettingsScreen } from './GroupSettingsScreen'
import { PlayerNamePrivacyRow, privacyRowText } from './PlayerNamePrivacyRow'

const detailOf = (
  fields: Partial<
    Pick<
      GroupDetail,
      | 'playerNamePrivacy'
      | 'playerNamePrivacyFormat'
      | 'playerNamePrivacyInheritedFrom'
      | 'canManage'
    >
  > = {}
): GroupDetail =>
  asGroupDetail({
    group: {
      kind: 'team',
      id: 'canonical',
      name: 'Bluebirds',
      imageUrl: null,
      locality: {
        city: 'Toronto',
        region: 'Ontario',
        country: 'Canada',
        placeId: null,
        timezone: 'America/Toronto'
      },
      startsOn: null,
      endsOn: null
    },
    parents: [],
    children: [],
    competingTeams: [],
    participatingDivisions: [],
    games: [],
    staff: [],
    canManage: true,
    nonMemberView: false,
    canViewPrivate: true,
    ...fields
  })

const division = (
  id: string,
  name: string
): GroupDetail['playerNamePrivacyInheritedFrom'][number] => ({
  kind: 'division',
  id,
  name
})

describe('the Player Name Privacy row', function () {
  afterEach(unmount)

  it('reads Default and the built-in format with nothing above', function () {
    expect(privacyRowText(detailOf())).deep.equals({
      subtitle: 'Default',
      detail: 'First name, last initial'
    })
  })

  it('names where an inherited format came from', function () {
    expect(
      privacyRowText(
        detailOf({
          playerNamePrivacyFormat: 'full',
          playerNamePrivacyInheritedFrom: [
            { kind: 'league', id: 'l', name: 'Lakeshore' }
          ]
        })
      )
    ).deep.equals({
      subtitle: 'Default',
      detail: 'Full name, inherited from Lakeshore'
    })
  })

  it('names both of two tied divisions', function () {
    expect(
      privacyRowText(
        detailOf({
          playerNamePrivacyFormat: 'initials',
          playerNamePrivacyInheritedFrom: [
            division('a', 'Fall'),
            division('b', 'Spring')
          ]
        })
      ).detail
    ).equals('First initial, last initial, inherited from Fall and Spring')
  })

  it('reads a stored value with no second line', function () {
    expect(
      privacyRowText(
        detailOf({
          playerNamePrivacy: 'full',
          playerNamePrivacyFormat: 'full'
        })
      )
    ).deep.equals({ subtitle: 'Full name' })
  })

  const stop = async (index: number): Promise<void> => {
    const row = document.querySelector<HTMLElement>(
      `[data-testid="player-name-privacy-${index}"]`
    )
    await act(async () => {
      row?.click()
      await Promise.resolve()
    })
  }

  const screen = async (
    detail: GroupDetail
  ): Promise<{ calls: Array<PlayerNamePrivacy | null | undefined> }> => {
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    const calls: Array<PlayerNamePrivacy | null | undefined> = []
    client.group = async () => detail
    client.roster = async () => []
    client.gameProposals = async () => []
    client.updateGroup = async (_ref, body) => {
      calls.push(body.playerNamePrivacy)
      return detail.group
    }
    await mount(
      <GroupSettingsScreen
        client={client}
        groupRef={{ kind: 'team', id: 'canonical' }}
      />
    )
    await settle()
    return { calls }
  }

  it('stores the chosen stop on Use', async function () {
    const { calls } = await screen(detailOf())
    expect(text()).include('Player Name Privacy')
    await press('Player Name Privacy, Default, First name, last initial')
    await settle()
    await stop(3)
    await press('Use')
    await settle()
    expect(calls).deep.equals(['initials'])
  })

  it('goes back to Default as null', async function () {
    const { calls } = await screen(
      detailOf({ playerNamePrivacy: 'full', playerNamePrivacyFormat: 'full' })
    )
    await press('Player Name Privacy, Full name')
    await settle()
    await stop(0)
    await press('Use')
    await settle()
    expect(calls).deep.equals([null])
  })

  it('stores nothing on Cancel', async function () {
    const { calls } = await screen(detailOf())
    await press('Player Name Privacy, Default, First name, last initial')
    await settle()
    await press('Cancel')
    await settle()
    expect(calls).deep.equals([])
    expect(text()).not.include('Show players as')
  })

  it('keeps the wheel’s dialog up until it has closed', async function () {
    await screen(detailOf())
    await press('Player Name Privacy, Default, First name, last initial')
    await settle()
    await stop(3)
    expect(
      document
        .querySelector('[aria-label^="Show players as: "]')
        ?.getAttribute('aria-label')
    ).equals('Show players as: First initial, last initial')
    await press('Use')
    expect(document.querySelector('[aria-modal="true"]')).not.equals(null)
    await motionSettled()
    expect(document.querySelector('[aria-modal="true"]')).equals(null)
  })

  it('stays one mounted row, with its chevron, while a save runs and as its words change', async function () {
    const row = (
      detail: GroupDetail,
      disabled: boolean
    ): React.ReactElement => (
      <PlayerNamePrivacyRow
        detail={detail}
        disabled={disabled}
        onChoose={() => undefined}
      />
    )
    await mount(row(detailOf(), false))
    const mounted = find('Player Name Privacy')!
    const views = mounted.querySelectorAll('*').length
    await redraw(row(detailOf(), true))
    expect(find('Player Name Privacy')).equals(mounted)
    expect(mounted.getAttribute('aria-disabled')).equals('true')
    expect(mounted.querySelectorAll('*').length).equals(views)
    await redraw(
      row(
        detailOf({
          playerNamePrivacy: 'full',
          playerNamePrivacyFormat: 'full'
        }),
        false
      )
    )
    await motionSettled()
    expect(find('Player Name Privacy, Full name')).equals(mounted)
    expect(isLeaving(mounted)).equals(false)
  })

  it('is not offered to anybody but an administrator', async function () {
    await screen(detailOf({ canManage: false }))
    expect(text()).not.include('Player Name Privacy')
  })
})
