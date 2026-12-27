import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { GroupRef } from '../../common/groupCreation'
import { copyOf } from '../../test/fadingCopy'
import { mount, preferMotion, settle, unmount } from '../../test/gameFormDom'
import { layOutInside } from '../../test/miniLayout'
import { FollowButton, useFollowing } from './FollowButton'

const team: GroupRef = { kind: 'team', id: 'tem_hawks' }

/** A server that answers each change only when told to. */
function server(followed: boolean): {
  client: TeamStationClient
  asked: string[]
  answer: (ok?: boolean) => Promise<void>
} {
  const asked: string[] = []
  let settleOne: { ok: () => void; fail: (error: Error) => void } | undefined
  const change = (name: string) => async () => {
    asked.push(name)
    await new Promise<void>((resolve, reject) => {
      settleOne = { ok: resolve, fail: reject }
    })
  }
  return {
    client: {
      follows: async () => (followed ? [team] : []),
      follow: change('follow'),
      unfollow: change('unfollow')
    } as unknown as TeamStationClient,
    asked,
    async answer(ok = true) {
      await act(async () => {
        if (ok) settleOne!.ok()
        else settleOne!.fail(new Error('offline'))
      })
    }
  }
}

function Card({ client }: { client: TeamStationClient }): React.ReactElement {
  const follow = useFollowing(client, team, 'Demo Hawks', true)
  return (
    <View testID="card">
      <FollowButton follow={follow} />
    </View>
  )
}

/** The pills drawn, each read out as its label. */
const pills = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('[role="button"]')
]
const inReach = (): HTMLElement[] =>
  pills().filter(pill => pill.closest('[aria-hidden="true"]') == null)
/** The one pill in reach. */
function pill(): HTMLElement {
  expect(inReach()).length(1)
  return inReach()[0]
}
const press = async (): Promise<void> => {
  await act(async () => {
    pill().click()
  })
}

describe('FollowButton', function () {
  let restoreMotion: () => void
  let laid: ReturnType<typeof layOutInside>
  beforeEach(() => {
    restoreMotion = preferMotion(false)
    laid = layOutInside(
      () => document.querySelector('[data-testid="card"]'),
      node => (node.textContent === 'Following' ? 90 : 70)
    )
  })
  afterEach(async () => {
    laid.restore()
    await unmount()
    restoreMotion()
  })

  for (const { followed, from, to, asks } of [
    { followed: false, from: 'Follow', to: 'Following', asks: 'follow' },
    { followed: true, from: 'Following', to: 'Follow', asks: 'unfollow' }
  ])
    it(`cross-fades ${from}, the waiting pill and ${to}, one of them in reach throughout`, async function () {
      const { client, asked, answer } = server(followed)
      await mount(<Card client={client} />)
      await laid.tell()
      const first = pill()
      expect(first.textContent).equals(from)
      await press()
      const waiting = pill()
      expect(waiting).not.equals(first)
      expect(copyOf(first).leaving).equals(true)
      expect(copyOf(first).view.style.bottom).equals('')
      expect(copyOf(waiting).opacity).lessThan(1)
      // As wide as the one pressed, which has no label to be wide by.
      expect(waiting.textContent).equals('')
      expect(getComputedStyle(waiting).width).equals(followed ? '90px' : '70px')
      await press()
      expect(asked).deep.equals([asks])
      await answer()
      const last = pill()
      expect(last.textContent).equals(to)
      expect(copyOf(waiting).leaving).equals(true)
      expect(copyOf(last).opacity).lessThan(1)
      await settle()
      expect(pills()).deep.equals([last])
      expect(copyOf(last).opacity).equals(1)
    })

  it('brings the pill back when the request fails, to press again', async function () {
    const { client, asked, answer } = server(false)
    await mount(<Card client={client} />)
    await press()
    await answer(false)
    expect(pill().textContent).equals('Follow')
    await settle()
    await press()
    expect(asked).deep.equals(['follow', 'follow'])
    await answer()
    expect(pill().textContent).equals('Following')
  })

  it('hands the keyboard’s focus to the pill that takes its place', async function () {
    const { client, answer } = server(false)
    await mount(<Card client={client} />)
    pill().focus()
    expect(document.activeElement).equals(pill())
    await press()
    // The pill that waits is disabled, and no browser focuses that: the box
    // around it has the focus meanwhile, for the next Tab to go on from here.
    const held = document.activeElement as HTMLElement
    expect(held.contains(pill())).equals(true)
    expect(held.getAttribute('tabindex')).equals('-1')
    expect(held.closest('[role="button"], [inert]')).equals(null)
    await answer()
    expect(document.activeElement).equals(pill())
    expect(pill().textContent).equals('Following')
  })

  it('gives the focus back to the pill when the request fails', async function () {
    const { client, answer } = server(true)
    await mount(<Card client={client} />)
    pill().focus()
    await press()
    await answer(false)
    expect(document.activeElement).equals(pill())
    expect(pill().textContent).equals('Following')
  })

  it('leaves the focus alone where the pill did not have it', async function () {
    const { client, answer } = server(false)
    await mount(<Card client={client} />)
    await press()
    await answer()
    expect(document.activeElement).equals(document.body)
  })
})
