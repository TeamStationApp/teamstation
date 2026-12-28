import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform, Text } from 'react-native'

import {
  asRosterEntry,
  asSessionUser,
  TeamStationClient
} from '../../common/api'
import { asPublicGroup, type PublicGroup } from '../../common/publicGroups'
import { userIdOfGumbo } from '../../common/userId'
import { crossed } from '../../test/crossFadeDom'
import { propsAbove } from '../../test/fiberProps'
import {
  animationsEnd,
  find,
  layOutAll,
  preferMotion,
  press,
  rowLeaf,
  rowTextColor,
  settle,
  text
} from '../../test/gameFormDom'
import {
  GroupRelationshipRow,
  relationshipDetails
} from '../screens/GroupRelationshipRow'
import { ParticipationList } from '../screens/ParticipationList'
import { ScopedThemeProvider, ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { tsDark } from '../theme/tsDark'
import { ActionList, ActionRow } from './ActionRow'
import { AppHeader } from './AppHeader'
import { Button } from './Button'
import { DangerText } from './DangerText'
import { type AppModalProps, Modal } from './Modal'
import { createModalPresence, ModalPresenceProvider } from './modalPresence'
import { PeopleList, peopleSubtitle, PersonRow } from './PeopleList'
import { Reveal, type RevealProps } from './Reveal'
import { leagueTint, personTint, teamTint } from './teamTile'
import { useConfirmedAction } from './useConfirmedAction'

let root: Root | undefined
async function render(element: React.ReactElement): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
  })
  await settle(0)
}
const group = (kind: 'team' | 'division' | 'league', id = 'one'): PublicGroup =>
  asPublicGroup({
    kind,
    id,
    name: `Demo ${id}`,
    imageUrl: null,
    locality: null
  })
const api = new TeamStationClient({ baseUrl: '/api/v1' })
function rgb(hex: string): string {
  return `rgb(${[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`
}
/** The background of the tile drawing `letters`. */
function tileColour(letters: string): string {
  const leaf = [...document.querySelectorAll<HTMLElement>('*')].find(
    node => node.children.length === 0 && node.textContent === letters
  )
  if (leaf?.parentElement == null) throw new Error(`no tile ${letters}`)
  return getComputedStyle(leaf.parentElement).backgroundColor
}
describe('relationship list presentation and confirmation', () => {
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
  })
  const leaveRow = (
    <GroupRelationshipRow
      group={group('league')}
      label="Leave Demo one"
      onLeave={() => undefined}
    />
  )
  it('keeps a bounded list readable where the card matches the canvas text', async () => {
    await render(
      <ScopedThemeProvider theme={tsDark}>
        <ActionList bounded>{leaveRow}</ActionList>
      </ScopedThemeProvider>
    )
    expect(rowTextColor('Demo one')).equals('rgb(31, 36, 24)')
    // The detail keeps a quieter tone than the title.
    expect(rowTextColor('League')).equals('rgb(87, 93, 84)')
    expect(rowTextColor('Leave')).equals('rgb(186, 26, 26)')
  })
  it('keeps division links, and the detail beside them, on one second line', async () => {
    const name = '2027 Spring Regular Season Majors Division'
    await render(
      <ActionList bounded>
        <GroupRelationshipRow
          group={group('team')}
          detail="Placeholder team"
          links={[
            { id: 'majors', label: name, onPress: () => undefined },
            { id: 'fall', label: 'Demo Fall', onPress: () => undefined }
          ]}
        />
      </ActionList>
    )
    const label = rowLeaf(name)
    // One line each: a long name ends in an ellipsis rather than wrapping.
    expect(getComputedStyle(label).whiteSpace).equals('nowrap')
    expect(getComputedStyle(label).flexShrink).equals('1')
    // The second line is not bold, and matches the detail's size.
    expect(['400', 'normal']).includes(getComputedStyle(label).fontWeight)
    expect(getComputedStyle(label).fontSize).equals(
      getComputedStyle(rowLeaf('Placeholder team')).fontSize
    )
    expect(find(`Open ${name}`)).not.equals(undefined)
    expect(find('Open Demo Fall')).not.equals(undefined)
    // The detail moves onto the links' line, once, so the title stands alone.
    const detail = rowLeaf('Placeholder team')
    expect(detail.parentElement).equals(
      label.closest('[role="button"]')!.parentElement
    )
    expect(
      [...document.querySelectorAll('*')].filter(
        node =>
          node.children.length === 0 && node.textContent === 'Placeholder team'
      )
    ).length(1)
  })
  it('leaves an unbounded list and an ordinary theme alone', async () => {
    await render(
      <ScopedThemeProvider theme={tsDark}>
        <ActionList>{leaveRow}</ActionList>
      </ScopedThemeProvider>
    )
    expect(rowTextColor('Demo one')).equals('rgb(232, 228, 216)')
    await render(
      <ScopedThemeProvider theme={tsBallpark}>
        <ActionList bounded>{leaveRow}</ActionList>
      </ScopedThemeProvider>
    )
    const plain = rowTextColor('Demo one')
    await render(
      <ScopedThemeProvider theme={tsBallpark}>
        <ActionList>{leaveRow}</ActionList>
      </ScopedThemeProvider>
    )
    expect(rowTextColor('Demo one')).equals(plain)
  })
  it('separates navigation and short actions, wraps identities and renders only meaningful detail', async () => {
    const opened: string[] = []
    await render(
      <ActionList>
        <GroupRelationshipRow
          group={{
            ...group('team'),
            name: 'Willow Woods Westward Wanderers',
            imageUrl: '/fixture-logo.png'
          }}
          detail="Placeholder team · Demo City"
          onOpen={() => opened.push('open')}
          onLeave={() => opened.push('leave')}
          label="Leave selected team"
        />
        <GroupRelationshipRow group={group('team', 'two')} />
      </ActionList>
    )
    expect(text()).includes('Placeholder team · Demo City')
    const name = [...document.querySelectorAll('div')].find(
      n =>
        n.textContent === 'Willow Woods Westward Wanderers' &&
        n.children.length === 0
    )!
    expect(getComputedStyle(name).whiteSpace).not.equals('nowrap')
    expect(document.querySelector('[role="button"] [role="button"]')).equals(
      null
    )
    await press('Open Willow Woods Westward Wanderers')
    await press('Leave selected team')
    expect(opened).deep.equals(['open', 'leave'])
    const action = find('Leave selected team')!
    expect(getComputedStyle(action).minWidth).equals('48px')
    expect(getComputedStyle(action).minHeight).equals('48px')
    await render(
      <ActionList bounded testID="bounded">
        <ActionRow
          title="Babe Ruth"
          leading={<Text>BR</Text>}
          detail="operator@example.com"
          end={<DangerText label="Revoke" onPress={() => {}} />}
        />
        <ActionRow title="Ichiro" />
      </ActionList>
    )
    expect(text()).includes('operator@example.com')
    expect(document.querySelector('[data-testid="bounded"]')).not.equals(null)
  })
  it('stands a plain end on the middle of its row, in a holder of its own', async () => {
    const row = async (
      props: Partial<React.ComponentProps<typeof ActionRow>>
    ): Promise<HTMLElement> => {
      await render(<ActionRow title="Babe Ruth" {...props} />)
      return document.querySelector<HTMLElement>(
        '[data-testid="relationship-action-row"]'
      )!
    }
    const leave = <DangerText label="Leave" onPress={() => {}} />
    const plain = await row({ end: leave })
    const holder = find('Leave')!.parentElement!
    expect(holder.parentElement).equals(plain)
    expect(getComputedStyle(plain).alignItems).equals('center')
    expect(getComputedStyle(holder).alignSelf).not.equals('flex-start')
    expect(getComputedStyle(find('Leave')!).alignSelf).equals('flex-start')
    // Nothing at the end leaves no holder, and so no gap.
    for (const end of [undefined, null, false])
      expect((await row({ end })).children).lengthOf(1)
    // An end with a divider has a column that centres it, and one beside
    // words that fade stays at the row's top.
    const divided = await row({ end: leave, separateEndAction: true })
    expect(
      find('Leave')!.parentElement!.querySelector(
        '[data-testid="relationship-action-divider"]'
      )
    ).not.equals(null)
    expect(divided.children).lengthOf(2)
    await row({ end: leave, fades: true })
    expect(getComputedStyle(find('Leave')!.parentElement!).alignSelf).equals(
      'flex-start'
    )
  })
  it('keeps large-text names flexible and cancels without mutation', async () => {
    let writes = 0
    api.endParticipation = async () => {
      writes++
    }
    await render(
      <ScopedThemeProvider theme={{ ...tsBallpark, rem: value => value * 24 }}>
        <ParticipationList
          client={api}
          owner={{ kind: 'division', id: 'division', name: 'Demo Division' }}
          groups={[
            { ...group('team'), name: 'Willow Woods Westward Wanderers' }
          ]}
          onLeft={() => {}}
        />
      </ScopedThemeProvider>
    )
    const name = [...document.querySelectorAll<HTMLElement>('div')].find(
      n =>
        n.children.length === 0 &&
        n.textContent === 'Willow Woods Westward Wanderers'
    )!
    expect(parseFloat(getComputedStyle(name).fontSize)).greaterThan(24)
    // The division's participating teams share one card, as the team's divisions do.
    const card = document.querySelector<HTMLElement>(
      '[data-testid="participating-teams-list"]'
    )!
    const surface = document.createElement('div')
    surface.style.color = tsBallpark.cardBackgroundColor
    expect(getComputedStyle(card).backgroundColor).equals(surface.style.color)
    expect(card.contains(name)).equals(true)
    await press('End participation for Willow Woods Westward Wanderers')
    await press('Cancel')
    expect(find('Confirm end participation')).equals(undefined)
    expect(writes).equals(0)
  })
  it('uses the team id’s tint and facts, without inventing absent details', async () => {
    expect(relationshipDetails(group('team'))).equals(undefined)
    expect(
      relationshipDetails({
        ...group('team'),
        external: true,
        parentNames: ['Demo League'],
        locality: {
          city: 'Demo City',
          region: 'Demo Region',
          country: 'US',
          placeId: null,
          timezone: 'UTC'
        }
      })
    ).equals('Placeholder team · Demo League · Demo City, Demo Region, US')
    await render(
      <GroupRelationshipRow
        group={group('team')}
        onLeave={() => {}}
        label="End Demo one"
        action="End"
      />
    )
    expect(text()).includes('DO')
    expect(tileColour('DO')).equals(rgb(teamTint('one')))
    expect(find('End Demo one')?.textContent).equals('End')
  })
  it('draws a league on its id’s tint, and a division on its league’s tint and picture', async () => {
    await render(
      <ActionList bounded>
        <GroupRelationshipRow group={group('league', 'lea_demo')} />
        <GroupRelationshipRow
          group={{
            ...group('division', 'sea_plain'),
            name: 'Plain Division',
            leagueId: 'lea_demo'
          }}
        />
        <GroupRelationshipRow
          group={{
            ...group('division', 'sea_pictured'),
            leagueId: 'lea_demo',
            leaguePictureUrl: 'https://images.example.test/league.png'
          }}
        />
      </ActionList>
    )
    expect(tileColour('DL')).equals(rgb(leagueTint('lea_demo')))
    // Initials on the league's colour where neither has a picture.
    expect(tileColour('PD')).equals(rgb(leagueTint('lea_demo')))
    // A division without a picture of its own draws its league's.
    expect(document.body.innerHTML).includes('league.png')
    expect(text()).not.includes('DS')
  })
  it('confirms only the selected division-side team, with retry and one success refresh', async () => {
    const calls: unknown[] = []
    let changed = 0
    let fail = true
    api.endParticipation = async (...args) => {
      calls.push(args)
      if (fail) throw new Error('Try this again')
    }
    await render(
      <ParticipationList
        client={api}
        owner={{ kind: 'division', id: 'division', name: 'Demo Division' }}
        groups={[group('team'), group('team', 'two')]}
        onLeft={() => changed++}
      />
    )
    await press('End participation for Demo two')
    expect(text()).includes('End participation for Demo two in Demo Division?')
    expect(calls).length(0)
    await press('Cancel participation end')
    expect(calls).length(0)
    await press('End participation for Demo two')
    await press('Confirm end participation')
    expect(text()).includes('Try this again')
    expect(changed).equals(0)
    fail = false
    await press('Confirm end participation')
    expect(calls).deep.equals([
      ['division', 'two'],
      ['division', 'two']
    ])
    expect(changed).equals(1)
  })
  it('collapses a team that ended out of the card, and the list with the last', async () => {
    const putBack = preferMotion(false)
    try {
      const draw = (groups: PublicGroup[]): React.ReactElement => (
        <ParticipationList
          client={api}
          owner={{ kind: 'division', id: 'division', name: 'Demo Division' }}
          groups={groups}
          onLeft={() => {}}
        />
      )
      const both = [group('team'), group('team', 'two')]
      await render(draw(both))
      await layOutAll()
      const card = document.querySelector<HTMLElement>(
        '[data-testid="participating-teams-list"]'
      )!
      // Two rows and the divider between them, on a card with no padding.
      expect(card.children).lengthOf(3)
      expect(['', '0px']).includes(getComputedStyle(card).padding)
      const list = propsAbove<RevealProps>(card, Reveal).at(-1)!
      expect(list.style).deep.equals({ gap: tsBallpark.rem(0.75) })
      const first = find('End participation for Demo one')!
      const second = find('End participation for Demo two')!
      await render(draw(both.slice(1)))
      expect(first.closest('[inert]')).not.equals(null)
      expect(second.closest('[inert]')).equals(null)
      await settle(500)
      expect(document.contains(first)).equals(false)
      expect(document.contains(second)).equals(true)
      await render(draw([]))
      expect(text().toLowerCase()).includes('participating teams')
      expect(second.closest('[inert]')).not.equals(null)
      await settle(500)
      expect(text()).equals('')
    } finally {
      putBack()
    }
  })
  it('invalidates pending confirmation when an item disappears or permissions change', async () => {
    let writes = 0
    api.endParticipation = async () => {
      writes++
    }
    const draw = (
      disabled: boolean,
      groups = [group('team')]
    ): React.ReactElement => (
      <ParticipationList
        client={api}
        owner={{ kind: 'division', id: 'division', name: 'Demo Division' }}
        groups={groups}
        disabled={disabled}
        onLeft={() => {}}
      />
    )
    await render(draw(false))
    await press('End participation for Demo one')
    await render(draw(true))
    expect(find('Confirm end participation')).equals(undefined)
    await render(draw(false))
    await press('End participation for Demo one')
    await render(draw(false, []))
    expect(find('Confirm end participation')).equals(undefined)
    expect(writes).equals(0)
  })
  it('ignores old writes across a new group or client and permits the new visit', async () => {
    let finish!: () => void
    let refreshed = 0
    api.endParticipation = async () => {
      await new Promise<void>(resolve => {
        finish = resolve
      })
    }
    const draw = (
      client: TeamStationClient,
      id: string
    ): React.ReactElement => (
      <ParticipationList
        client={client}
        owner={{ kind: 'division', id, name: 'Demo Division' }}
        groups={[group('team')]}
        onLeft={() => refreshed++}
      />
    )
    await render(draw(api, 'first'))
    await press('End participation for Demo one')
    await press('Confirm end participation')
    const newer = new TeamStationClient({ baseUrl: '/new' })
    newer.endParticipation = async () => {}
    await render(draw(newer, 'second'))
    await act(async () => {
      finish()
    })
    expect(refreshed).equals(0)
    await press('End participation for Demo one')
    await press('Confirm end participation')
    expect(refreshed).equals(1)
  })
  it('guards duplicate writes, all busy dismissal, and renders unknown failures retryably', async () => {
    let finish!: () => void
    let writes = 0
    let fail = false
    function Fixture(): React.ReactElement {
      const c = useConfirmedAction(api, 'fixture')
      return (
        <>
          <Button
            label="Open"
            onPress={() => {
              c.open({
                title: 'Remove Demo?',
                detail: 'Only this connection changes.',
                label: 'Remove',
                run: async () => {
                  writes++
                  if (fail) {
                    await Promise.reject(new Error('Retry removal'))
                    return
                  }
                  await new Promise<void>(resolve => {
                    finish = resolve
                  })
                }
              })
            }}
          />
          {c.sheet}
        </>
      )
    }
    await render(<Fixture />)
    await press('Open')
    await act(async () => {
      find('Remove')!.click()
      find('Remove')!.click()
    })
    expect(writes).equals(1)
    await press('Cancel')
    await press('Cancel confirmation')
    expect(find('Cancel')?.getAttribute('aria-disabled')).equals('true')
    await act(async () => {
      finish()
    })
    // It goes on a timer, once closed.
    await settle(0)
    expect(find('Remove')).equals(undefined)
    fail = true
    await press('Open')
    await press('Remove')
    expect(text()).includes('Retry removal')
    await press('Cancel')
    expect(find('Remove')).equals(undefined)
  })
})

describe('a confirmation’s way out', () => {
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
  })

  /** The last render's sheet: null while there is none. */
  let sheet: React.ReactNode
  /** Every confirmed write, answered or refused when the test says. */
  let writes: Array<{
    name: string
    answer: (failure?: Error) => Promise<void>
  }>
  function Asking({ owner }: { owner: string }): React.ReactElement {
    const confirm = useConfirmedAction(owner, 'fixture')
    sheet = confirm.sheet
    return (
      <>
        {['Hawks', 'Owls'].map(name => (
          <Button
            key={name}
            label={`Ask ${name}`}
            onPress={() => {
              confirm.open({
                title: `Remove ${name}?`,
                detail: `${name} can come back.`,
                label: 'Remove',
                accessibilityLabel: 'Confirm removal',
                run: async () => {
                  await new Promise<void>((resolve, reject) => {
                    writes.push({
                      name,
                      answer: async failure => {
                        await act(async () => {
                          if (failure == null) resolve()
                          else reject(failure)
                        })
                      }
                    })
                  })
                }
              })
            }}
          />
        ))}
        {confirm.sheet}
      </>
    )
  }
  /** Draws it where a modal's way out is given `dismissMs` to be reported. */
  const ask = async (owner = 'first', dismissMs = 60000): Promise<void> => {
    writes = []
    presence = createModalPresence(dismissMs)
    await draw(owner)
  }
  let presence = createModalPresence()
  const draw = async (owner: string): Promise<void> => {
    await render(
      <ModalPresenceProvider presence={presence}>
        <Asking owner={owner} />
      </ModalPresenceProvider>
    )
  }
  const modal = (): AppModalProps =>
    propsAbove<AppModalProps>(find('Confirm removal')!, Modal)[0]
  /** Drawn still, on its way out, with these words. */
  const leavesWith = (words: string): void => {
    expect(sheet).not.equals(null)
    expect(find('Confirm removal')).not.equals(undefined)
    expect(modal().visible).equals(false)
    expect(text()).includes(words)
  }

  it('leaves with its last words, by Cancel, by the backdrop, by success and by a new owner', async () => {
    const ways: Record<string, () => Promise<void>> = {
      Cancel: async () => {
        await press('Cancel')
      },
      backdrop: async () => {
        await press('Cancel confirmation')
      },
      success: async () => {
        await press('Confirm removal')
        await writes[0].answer()
      },
      owner: async () => {
        await draw('second')
      }
    }
    for (const [way, leave] of Object.entries(ways)) {
      await ask()
      expect(sheet, way).equals(null)
      await press('Ask Hawks')
      expect(modal().visible, way).equals(true)
      await leave()
      leavesWith('Remove Hawks?Hawks can come back.')
      // Pressed as it leaves, it asks nothing.
      const asked = writes.length
      await press('Confirm removal')
      await press('Cancel')
      expect(writes.length, way).equals(asked)
      leavesWith('Remove Hawks?')
      await animationsEnd()
      expect(sheet, way).equals(null)
      expect(find('Confirm removal'), way).equals(undefined)
      await act(async () => root?.unmount())
      root = undefined
      document.body.replaceChildren()
    }
  })

  it('sends one write for a press and one more of the button’s old copy, while the write is out or just answered, and again after a refusal', async () => {
    await ask()
    await press('Ask Hawks')
    const pressOld = async (old: HTMLElement): Promise<void> => {
      expect(old.isConnected).equals(true)
      expect(old.closest('[aria-hidden="true"]')).not.equals(null)
      await act(async () => {
        old.click()
      })
    }
    const refused = find('Confirm removal')!
    await press('Confirm removal')
    await pressOld(refused)
    expect(writes).length(1)
    await writes[0].answer(new Error('Not now'))
    await settle()
    const old = find('Confirm removal')!
    await press('Confirm removal')
    expect(writes).length(2)
    // Answered before the old copy has gone.
    await writes[1].answer()
    await pressOld(old)
    expect(writes).length(2)
    leavesWith('Remove Hawks?')
  })

  it('crosses its button to the busy one', async () => {
    await ask()
    await press('Ask Hawks')
    const button =
      (busy: boolean) =>
      (node: Element): boolean =>
        node.getAttribute('aria-label') === 'Confirm removal' &&
        (node.getAttribute('aria-busy') === 'true') === busy
    expect(
      await crossed(
        async () => {
          await press('Confirm removal')
        },
        button(false),
        button(true)
      )
    ).equals(true)
  })

  it('eases Cancel to faint and back while its write is out', async () => {
    await ask()
    await press('Ask Hawks')
    const cancel = (): HTMLElement => find('Cancel')!
    const opacity = (): number => Number(getComputedStyle(cancel()).opacity)
    await press('Confirm removal')
    expect(cancel().getAttribute('aria-disabled')).equals('true')
    await settle(50)
    expect(opacity()).within(0.51, 0.99)
    await settle(250)
    expect(opacity()).closeTo(0.5, 0.001)
    await writes[0].answer(new Error('Not now'))
    expect(cancel().getAttribute('aria-disabled')).not.equals('true')
    expect(opacity()).lessThan(0.6)
    await settle(250)
    expect(opacity()).closeTo(1, 0.001)
  })

  it('with Reduce Motion, fades in what its panel grows by for an error, and out again', async () => {
    const restore = preferMotion(true)
    try {
      await ask()
      await press('Ask Hawks')
      const panel = (name = ''): HTMLElement =>
        document.querySelector<HTMLElement>(
          `[data-testid="confirm-panel${name}"]`
        )!
      const height = (node: HTMLElement): string =>
        getComputedStyle(node).height
      const raised = (): number =>
        Number(getComputedStyle(panel('-raised')).opacity)
      await layOutAll(250)
      expect(raised()).equals(0)
      await press('Confirm removal')
      await writes[0].answer(new Error('Not now'))
      // As tall as it was, under one as tall as it is.
      expect(height(panel())).equals('250px')
      expect(getComputedStyle(panel('-raised')).top).equals('0px')
      expect(raised()).lessThan(0.1)
      await settle(50)
      expect(raised()).within(0.01, 0.99)
      await settle(250)
      expect(raised()).closeTo(1, 0.001)
      await layOutAll(278)
      await press('Confirm removal')
      expect(getComputedStyle(panel()).top).equals('0px')
      expect(height(panel('-raised'))).equals('278px')
      expect(raised()).greaterThan(0.9)
      await settle(250)
      expect(raised()).closeTo(0, 0.001)
    } finally {
      restore()
    }
  })

  it('leaves with the error it showed, and opens again with none', async () => {
    await ask()
    await press('Ask Hawks')
    await press('Confirm removal')
    await writes[0].answer(new Error('Not now'))
    const alert = (): string | undefined =>
      document.querySelector('[role="alert"]')?.textContent ?? undefined
    expect(alert()).equals('Not now')
    await press('Cancel')
    leavesWith('Not now')
    // Asked again before it had gone: the new words, and nothing old.
    await press('Ask Owls')
    expect(modal().visible).equals(true)
    expect(text()).includes('Remove Owls?').and.not.includes('Remove Hawks?')
    expect(alert()).equals(undefined)
    await animationsEnd()
    expect(find('Confirm removal')).not.equals(undefined)
  })

  it('has gone in time where nothing reports it, unless another was asked since', async () => {
    await ask('first', 20)
    await press('Ask Hawks')
    await press('Cancel')
    leavesWith('Remove Hawks?')
    await settle(150)
    expect(sheet).equals(null)
    await press('Ask Hawks')
    await press('Cancel')
    await press('Ask Owls')
    await settle(150)
    expect(sheet).not.equals(null)
    expect(modal().visible).equals(true)
    expect(text()).includes('Remove Owls?')
  })

  it('keeps an action asked before the last one’s dismissal ended', async () => {
    await ask()
    await press('Ask Hawks')
    const late = modal().onDismiss
    await press('Cancel')
    await press('Ask Owls')
    await act(async () => {
      late?.()
    })
    expect(modal().visible).equals(true)
    expect(text()).includes('Remove Owls?')
  })

  it('is gone at once on Android, which takes a hidden modal away', async () => {
    const os = Platform.OS
    await ask()
    await press('Ask Hawks')
    Platform.OS = 'android'
    try {
      await press('Cancel')
      expect(sheet).equals(null)
    } finally {
      Platform.OS = os
    }
  })

  it('slides, its error growing in, and fades with Reduce Motion', async () => {
    for (const reduced of [false, true]) {
      const restore = preferMotion(reduced)
      try {
        await ask()
        await press('Ask Hawks')
        await settle(0)
        expect(modal().animationType).equals(reduced ? 'fade' : 'slide')
        await press('Confirm removal')
        await writes[0].answer(new Error('Not now'))
        const line = document.querySelector('[role="alert"]')!
        const box = line.parentElement!.parentElement!
        if (!reduced) {
          expect(getComputedStyle(box).height).equals('0px')
          await layOutAll()
          await settle(400)
          expect(getComputedStyle(box).opacity).equals('1')
        }
        expect(line.textContent).equals('Not now')
      } finally {
        restore()
      }
      await act(async () => root?.unmount())
      root = undefined
      document.body.replaceChildren()
    }
  })
})

describe('people list rows and their affiliation lines', () => {
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
  })
  const person = (
    gumbo: number,
    shortName: string,
    over: Record<string, unknown>
  ): ReturnType<typeof asRosterEntry> =>
    asRosterEntry({
      userId: userIdOfGumbo(gumbo),
      gumboId: gumbo,
      shortName,
      // The label the server sends beside every name, which the tile hashes.
      jersey: null,
      positions: [],
      isPlayer: false,
      role: 'member',
      section: 'spectator',
      staffRoles: [],
      inheritedFrom: null,
      ...over
    })
  const people = [
    person(1, 'Cal Ripken', {
      section: 'admin',
      staffRoles: ['coach', 'scorekeeper'],
      affiliations: 'Demo Hawks'
    }),
    person(2, 'Josh S', {
      section: 'player',
      isPlayer: true,
      positions: ['SS', '2B'],
      teamNames: ['Demo Hawks'],
      affiliations: 'Guardians: Ken G · Demo Hawks'
    }),
    person(3, 'Josh S', {
      section: 'player',
      isPlayer: true,
      teamNames: ['Demo Owls'],
      affiliations: 'Guardians: Tony G · Demo Owls'
    }),
    person(4, 'Ken G', {
      section: 'family',
      guardianOf: ['Josh S'],
      affiliations: 'Guardian of Josh S · Demo Hawks'
    }),
    person(5, 'Barry L', { section: 'spectator' })
  ]
  const rowOf = (gumbo: number): HTMLElement => {
    const { shortName, affiliations } = people.find(p => p.gumboId === gumbo)!
    const row = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].find(node => {
      const label = node.getAttribute('aria-label') ?? ''
      return label.startsWith(shortName) && label.includes(affiliations)
    })
    expect(row, String(gumbo)).not.equals(undefined)
    return row!
  }

  it('draws the line under the name, after role words and positions, and tells twins apart by it', async () => {
    await render(<PeopleList people={people} onOpen={() => () => {}} />)
    // The admin's roles stay on their own line, before the affiliation line.
    expect(rowOf(1).textContent).equals(
      'CRCal RipkenCoach · ScorekeeperDemo Hawkschevron_right'
    )
    // A player's positions stay before the line; the line holds the teams,
    // which no longer come from `teamNames`.
    expect(rowOf(2).textContent).equals(
      'JSJosh SSS · 2BGuardians: Ken G · Demo Hawkschevron_right'
    )
    // Twins read the same name and are told apart by their lines.
    expect(rowOf(3).textContent).equals(
      'JSJosh SGuardians: Tony G · Demo Owlschevron_right'
    )
    // A family member has only the line, not `Parent/guardian of …`.
    expect(rowOf(4).textContent).equals(
      'KGKen GGuardian of Josh S · Demo Hawkschevron_right'
    )
    expect(text()).not.contains('Parent/guardian')
    // The accessible label reads the name, the roles and the line.
    expect(rowOf(1).getAttribute('aria-label')).equals(
      'Cal Ripken, Coach · Scorekeeper, Demo Hawks'
    )
    expect(rowOf(2).getAttribute('aria-label')).equals(
      'Josh S, SS · 2B, Guardians: Ken G · Demo Hawks'
    )
  })

  it('draws each person on the colour of their account id, twins apart', async () => {
    const full = person(6, 'Cal Ripken', {
      section: 'staff',
      staffRoles: ['coach'],
      compactName: 'Cal R'
    })
    await render(
      <PeopleList
        people={[people[1], people[2], full]}
        onOpen={() => () => {}}
      />
    )
    const tiles = [...document.querySelectorAll<HTMLElement>('*')]
      .filter(node => node.children.length === 0 && node.textContent === 'JS')
      .map(leaf => getComputedStyle(leaf.parentElement!).backgroundColor)
    expect(tiles).deep.equals(
      [2, 3].map(gumbo => rgb(personTint(userIdOfGumbo(gumbo))!))
    )
    // Read in full, the tile is still the account's colour.
    expect(tileColour('CR')).equals(rgb(personTint(userIdOfGumbo(6))!))
  })

  it('draws the header’s own tile on the colour of the account’s roster row', async () => {
    // The session answer, as the server sends it to Cal, who reads himself in
    // full on the roster beside the public label every other reader gets.
    const user = asSessionUser({
      id: userIdOfGumbo(6),
      displayName: 'Cal Ripken',
      isAdmin: false
    })
    const row = person(6, 'Cal Ripken', {
      section: 'staff',
      staffRoles: ['coach'],
      compactName: 'Cal R'
    })
    await render(
      <>
        <AppHeader
          title="Your Home"
          account={{
            userId: user.id,
            name: user.displayName,
            onPress: () => undefined
          }}
        />
        <PeopleList people={[row]} onOpen={() => () => {}} />
      </>
    )
    const tiles = [...document.querySelectorAll<HTMLElement>('*')]
      .filter(node => node.children.length === 0 && node.textContent === 'CR')
      .map(leaf => getComputedStyle(leaf.parentElement!).backgroundColor)
    const colour = rgb(personTint(user.id)!)
    expect(tiles).deep.equals([colour, colour])
  })

  it('draws no line for an empty one, nor for a public row that has none', async () => {
    await render(
      <>
        <PeopleList people={[people[4]]} onOpen={() => () => {}} />
        <PersonRow
          person={{
            userId: 'usr_gwynn',
            shortName: 'Tony G',
            section: 'staff',
            staffRoles: ['coach'],
            avatarUrl: null,
            inheritedFrom: null,
            jersey: null,
            positions: []
          }}
        />
      </>
    )
    expect(text()).contains('BLBarry L').and.contains('TGTony GCoach')
    expect(
      document.querySelector('[role="button"]')!.getAttribute('aria-label')
    ).equals('Barry L')
    expect(document.querySelectorAll('[data-testid$="-viewport"]')).length(0)
  })

  it('keeps role words and positions in the subtitle, and nothing for family', () => {
    expect(peopleSubtitle(people[0])).equals('Coach · Scorekeeper')
    expect(peopleSubtitle(people[1])).equals('SS · 2B')
    expect(peopleSubtitle(people[2])).equals(undefined)
    expect(peopleSubtitle({ ...people[3], positions: ['C'] })).equals(undefined)
    expect(peopleSubtitle(people[4])).equals(undefined)
  })
})
