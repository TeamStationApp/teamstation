import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Modal as NativeModal } from 'react-native'

import { TeamStationClient } from '../../common/api'
import type { PlayerNamePrivacy } from '../../common/playerNamePrivacy'
import { asGroupDetail, type GroupDetail } from '../../common/publicGroups'
import { propsOf } from '../../test/fiberProps'
import {
  animationsEnd,
  mount,
  press,
  redraw,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { Expanding } from '../components/Expanding'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { Wheel } from '../components/Wheel'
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

  it('eases its second line out and in, so the page below moves with it', async function () {
    const row = (
      fields?: Parameters<typeof detailOf>[0]
    ): React.ReactElement => (
      <PlayerNamePrivacyRow detail={detailOf(fields)} onChoose={() => {}} />
    )
    const inherited = 'First name, last initial'
    const line = (): { open: boolean; gap?: number; appear?: boolean } =>
      propsOf<{ open: boolean; gap?: number; appear?: boolean }>(Expanding)[0]
    await mount(row())
    // Drawn with the screen, it does not grow in; the gap above it, the row's
    // own between its lines, comes and goes with it.
    expect(line()).include({ open: true, gap: 2 })
    expect(line().appear).not.equals(true)
    expect(text()).include(inherited)

    await redraw(row({ playerNamePrivacy: 'full' }))
    expect(text()).include('Full name')
    expect(line().open).equals(false)
    // Still drawn, with its own words, on its way out.
    expect(text()).include(inherited)
    await settle(600)
    expect(text()).not.include(inherited)

    await redraw(row())
    expect(line().open).equals(true)
    expect(text()).include(inherited)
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

  it('fades its dialog out before it goes', async function () {
    await mount(
      <ModalPresenceProvider presence={createModalPresence(20)}>
        <PlayerNamePrivacyRow detail={detailOf()} onChoose={() => {}} />
      </ModalPresenceProvider>
    )
    const shown = (): unknown[] =>
      propsOf<{ visible?: boolean }>(NativeModal).map(({ visible }) => visible)
    await press('Player Name Privacy, Default, First name, last initial')
    expect(shown()).deep.equals([true])
    await press('Cancel')
    // Still drawn, on its way out.
    expect(shown()).deep.equals([false])
    expect(text()).include('Show players as')
    await settle(200)
    expect(shown()).deep.equals([])
    expect(text()).not.include('Show players as')
  })

  for (const button of ['Cancel', 'Use'])
    it(`stays closed when its wheel settles after ${button}`, async function () {
      await mount(
        <ModalPresenceProvider presence={createModalPresence(20)}>
          <PlayerNamePrivacyRow detail={detailOf()} onChoose={() => {}} />
        </ModalPresenceProvider>
      )
      await press('Player Name Privacy, Default, First name, last initial')
      await press(button)
      const [wheel] = propsOf<{ onChange: (value: number) => void }>(Wheel)
      await act(async () => {
        wheel.onChange(3)
      })
      const shown = (): unknown[] =>
        propsOf<{ visible?: boolean }>(NativeModal).map(
          ({ visible }) => visible
        )
      expect(shown()).deep.equals([false])
      await settle(200)
      expect(shown()).deep.equals([])
    })

  /** The row under a shell whose modals go once they are told they have. */
  const leavesSlowly = async (): Promise<Array<PlayerNamePrivacy | null>> => {
    const chosen: Array<PlayerNamePrivacy | null> = []
    await mount(
      <ModalPresenceProvider presence={createModalPresence(60_000)}>
        <PlayerNamePrivacyRow
          detail={detailOf()}
          onChoose={value => {
            chosen.push(value)
          }}
        />
      </ModalPresenceProvider>
    )
    return chosen
  }
  const ROW = 'Player Name Privacy, Default, First name, last initial'

  it('opens again on the stored value, though the last wheel settles after that', async function () {
    const chosen = await leavesSlowly()
    await press(ROW)
    const wheel = (): { value: number; onChange: (value: number) => void } =>
      propsOf<{ value: number; onChange: (value: number) => void }>(Wheel)[0]
    const last = wheel()
    await press('Cancel')
    await press(ROW)
    await act(async () => {
      last.onChange(3)
    })
    // A late Cancel of the last dialog does not close the one asked for.
    await press('Cancel')
    await animationsEnd()
    expect(wheel().value).equals(0)
    await press('Use')
    expect(chosen).deep.equals([null])
  })

  it('saves once, though Use is pressed again as the dialog fades out', async function () {
    const chosen = await leavesSlowly()
    await press(ROW)
    await stop(2)
    await press('Use')
    await stop(3)
    await press('Use')
    expect(chosen).deep.equals(['initialLast'])
  })

  it('closes on Back or Escape and saves nothing', async function () {
    const chosen: unknown[] = []
    await mount(
      <ModalPresenceProvider presence={createModalPresence(20)}>
        <PlayerNamePrivacyRow
          detail={detailOf()}
          onChoose={value => {
            chosen.push(value)
          }}
        />
      </ModalPresenceProvider>
    )
    await press('Player Name Privacy, Default, First name, last initial')
    // Moved off the stored value: what it is on must not be saved.
    await stop(2)
    const modals = (): Array<{
      visible: boolean
      onRequestClose: () => void
    }> => propsOf(NativeModal)
    expect(modals().map(({ visible }) => visible)).deep.equals([true])
    await act(async () => {
      modals()[0].onRequestClose()
    })
    expect(modals().map(({ visible }) => visible)).deep.equals([false])
    await settle(200)
    expect(modals()).deep.equals([])
    expect(chosen).deep.equals([])
  })

  it('is not offered to anybody but an administrator', async function () {
    await screen(detailOf({ canManage: false }))
    expect(text()).not.include('Player Name Privacy')
  })
})
