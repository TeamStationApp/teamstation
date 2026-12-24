import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { TeamStationClient } from '../../common/api'
import type { GroupRef } from '../../common/groupCreation'
import { asGroupDetail, type GroupDetail } from '../../common/publicGroups'
import { copyOf } from '../../test/fadingCopy'
import { ThemeProvider } from '../theme/ThemeContext'
import { GroupScreen } from './GroupScreen'

let root: Root | undefined
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  document.body.replaceChildren()
})
const settle = async (ms = 20): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}
const leaf = (words: string): Element | undefined =>
  [...document.querySelectorAll('*')].find(
    node => node.children.length === 0 && node.textContent === words
  )
const named = (ref: GroupRef): GroupDetail =>
  asGroupDetail({
    nonMemberView: false,
    group: { ...ref, name: 'Demo Group', locality: null, imageUrl: null },
    parents: [],
    children: [],
    competingTeams: [],
    participatingDivisions: [],
    staff: [],
    games: [],
    canManage: false
  })

describe('a group’s page', () => {
  for (const kind of ['league', 'division'] as const)
    it(`gives a ${kind}’s loading words, a failure and its page one place`, async () => {
      const ref: GroupRef = { kind, id: `${kind}_demo` }
      let answer: (found: GroupDetail | Error) => void = () => undefined
      const client = new TeamStationClient({ baseUrl: '/api/v1' })
      client.group = async () =>
        await new Promise<GroupDetail>((resolve, reject) => {
          answer = found => {
            found instanceof Error ? reject(found) : resolve(found)
          }
        })
      client.seasons = async () => ({ seasons: [], more: false })
      const host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <GroupScreen
              client={client}
              groupRef={ref}
              onOpen={() => {}}
              onCreate={() => {}}
              onSettings={() => {}}
              onLink={() => {}}
              onPrivate={() => {}}
            />
          </ThemeProvider>
        )
      })
      const loading = leaf('Loading…')!
      expect(copyOf(loading).leaving).equals(false)
      await act(async () => {
        answer(new Error('No signal'))
      })
      expect(copyOf(loading).leaving).equals(true)
      const failure = leaf('No signal')!
      expect(copyOf(failure).leaving).equals(false)
      await settle(300)
      const retry = [
        ...document.querySelectorAll<HTMLElement>('[role="button"]')
      ].find(
        node =>
          (node.getAttribute('aria-label') ?? node.textContent) ===
          'Retry group'
      )!
      await act(async () => {
        retry.click()
      })
      await act(async () => {
        answer(named(ref))
      })
      expect(copyOf(failure).leaving).equals(true)
      const title = leaf('Demo Group')!
      expect(copyOf(title).leaving).equals(false)
      await settle(300)
      expect(leaf('No signal')).equals(undefined)
      expect(copyOf(title).opacity).equals(1)
    })
})
