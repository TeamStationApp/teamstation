import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'

import type { TeamStationClient } from '../../common/api'
import type { NodeAccount } from '../../common/nodeAdministration'
import { userIdOfGumbo } from '../../common/userId'
import {
  animationsEnd,
  fill,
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
  NodeAdministrationScreen,
  nodeAdministrationTiming
} from './NodeAdministrationScreen'

const admin: NodeAccount = {
  userId: userIdOfGumbo(101),
  displayName: 'Babe Ruth',
  email: 'babe@example.com',
  isNodeAdmin: true,
  suspended: false,
  loginEnabled: true,
  canRemoveNodeRole: false
}
const account: NodeAccount = {
  ...admin,
  userId: userIdOfGumbo(106),
  displayName: 'Hank Aaron',
  email: 'hank@example.com',
  isNodeAdmin: false,
  canRemoveNodeRole: true
}
function fixture(): {
  client: TeamStationClient
  users: NodeAccount[]
  writes: unknown[]
  changed: string[]
} {
  const users = [{ ...admin }, { ...account }]
  const writes: unknown[] = []
  const changed: string[] = []
  const client = {
    nodeAccounts: async (query = '', only = false) =>
      users
        .filter(
          user =>
            (!only || user.isNodeAdmin) &&
            `${user.displayName} ${user.email}`
              .toLowerCase()
              .includes(query.toLowerCase())
        )
        .map(user => ({ ...user })),
    accountMail: async () => ({ accountMessages: false }),
    setAccountMail: async () => {},
    changeNodeAccount: async (id: string, change: { isNodeAdmin: boolean }) => {
      writes.push({ id, ...change })
      users.find(user => user.userId === id)!.isNodeAdmin = change.isNodeAdmin
    }
  } as unknown as TeamStationClient
  return { client, users, writes, changed }
}
async function open(f: ReturnType<typeof fixture>): Promise<void> {
  await mount(
    <NodeAdministrationScreen
      client={f.client}
      onChanged={id => {
        f.changed.push(id)
      }}
    />
  )
}
const PAUSE_MS = 10
/** Types a search and waits for its answer. */
async function search(query: string): Promise<void> {
  await fill('Find an account', query)
  await settle(PAUSE_MS * 2)
}
/** The opacities of what is drawn around some words and still easing. */
function easing(words: string): string[] {
  const leaf = [...document.querySelectorAll<HTMLElement>('div')]
    .filter(node => node.textContent === words)
    .at(-1)
  if (leaf == null) throw new Error(`nothing says ${words}`)
  const found: string[] = []
  for (let at = leaf.parentElement; at != null; at = at.parentElement)
    if (at.style.opacity !== '' && at.style.opacity !== '1')
      found.push(at.style.opacity)
  return found
}
/** The colour of the words a button shows. */
const labelColor = (label: string): string =>
  getComputedStyle(
    [...find(label)!.querySelectorAll('div')]
      .filter(
        node =>
          node.childElementCount === 0 &&
          node.textContent !== '' &&
          node.closest('[aria-hidden="true"]') == null
      )
      .at(-1)!
  ).color
describe('compact node access', () => {
  const { searchPauseMs } = nodeAdministrationTiming
  beforeEach(() => {
    nodeAdministrationTiming.searchPauseMs = PAUSE_MS
  })
  afterEach(async () => {
    nodeAdministrationTiming.searchPauseMs = searchPauseMs
    await unmount()
  })

  it('with Reduce Motion on, stays as long as where it rests needs, until it is scrolled up', async () => {
    const restore = preferMotion(true)
    try {
      await open(fixture())
      await settle(0)
      const column = (): HTMLElement =>
        document.querySelector<HTMLElement>('[data-breakpoint]')!
      const scroller = column().parentElement!.parentElement!
      const scroll = async (y: number): Promise<void> => {
        for (const [key, value] of [
          ['scrollTop', y],
          ['scrollHeight', 1500],
          ['offsetHeight', 600]
        ] as const)
          Object.defineProperty(scroller, key, { configurable: true, value })
        await act(async () => {
          scroller.dispatchEvent(new window.Event('scroll'))
        })
        await settle(300)
      }
      expect(column().style.minHeight).equals('')
      await scroll(900)
      const held = parseFloat(column().style.minHeight)
      expect(held).greaterThan(0).and.at.most(1500)
      await scroll(700)
      expect(parseFloat(column().style.minHeight)).equals(held - 200)
      await scroll(0)
      expect(column().style.minHeight).equals('')
    } finally {
      restore()
    }
  })

  it('lists only current admins until searching, with protected Revoke and a mail toggle above them', async () => {
    const f = fixture()
    await open(f)
    expect(text())
      .includes('Babe Ruth')
      .and.not.includes('Hank Aaron')
      .and.not.includes('Suspend')
      .and.not.includes('Refresh accounts')
    expect(find('Revoke Babe Ruth')?.getAttribute('aria-disabled')).equals(
      'true'
    )
    expect(text()).includes('final active node administrator')
    expect(
      document.querySelector<HTMLInputElement>('input[type="checkbox"]')
        ?.checked
    ).equals(false)
    expect(document.body.textContent!.indexOf('Account emails')).lessThan(
      document.body.textContent!.indexOf('NODE ACCESS')
    )
    await search('hank@')
    expect(text())
      .includes('Hank Aaron')
      .and.includes('hank@example.com')
      .and.includes('HA')
    expect(find('Add Hank Aaron')?.textContent).equals('Add')
    expect(labelColor('Add Hank Aaron')).equals('rgb(56, 94, 38)')
    await press('Add Hank Aaron')
    expect(f.writes).deep.equals([
      { id: userIdOfGumbo(106), isNodeAdmin: true }
    ])
    expect(f.changed).deep.equals([userIdOfGumbo(106)])
    // The old word fades out as the new one fades in.
    await settle()
    expect(find('Revoke Hank Aaron')?.textContent).equals('Revoke')
    expect(labelColor('Revoke Hank Aaron')).equals('rgb(186, 26, 26)')
    expect(text().split('Hank Aaron').length - 1).equals(1)
    await press('Revoke Hank Aaron')
    expect(text()).includes('Revoke node access for Hank Aaron?')
    await press('Cancel')
    await animationsEnd()
    expect(text()).not.includes('Revoke node access')
    expect(f.writes).length(1)
    await press('Revoke Hank Aaron')
    await press('Confirm revoke')
    expect(f.writes).deep.equals([
      { id: userIdOfGumbo(106), isNodeAdmin: true },
      { id: userIdOfGumbo(106), isNodeAdmin: false }
    ])
    await animationsEnd()
    expect(find('Add Hank Aaron')).not.equals(undefined)
    await search('')
    expect(text()).not.includes('Hank Aaron')
  })
  it('shows no matches, blocks suspended additions and recovers lookup failures', async () => {
    const f = fixture()
    f.users[1].suspended = true
    await open(f)
    await search('Hank')
    expect(find('Add Hank Aaron')?.getAttribute('aria-disabled')).equals('true')
    expect(text()).includes('This account is suspended')
    await search('Nobody')
    expect(text()).includes('No accounts match')
    const load = f.client.nodeAccounts.bind(f.client)
    f.client.nodeAccounts = async () => {
      throw new Error('Lookup offline')
    }
    await search('hank')
    expect(text()).includes('Lookup offline')
    f.client.nodeAccounts = load
    await press('Retry accounts')
    await settle()
    expect(text()).includes('Hank Aaron').and.not.includes('Lookup offline')
  })
  it('uses the account picture in the same leading person tile', async () => {
    const f = fixture()
    f.users[0].avatarUrl = 'https://images.example.test/avatar.png'
    await open(f)
    expect(document.querySelector('img')?.getAttribute('src')).equals(
      f.users[0].avatarUrl
    )
  })
  it('keeps confirmation through write errors and permits one write at a time', async () => {
    const f = fixture()
    f.users[1].isNodeAdmin = true
    await open(f)
    await press('Revoke Hank Aaron')
    f.client.changeNodeAccount = async () => {
      throw new Error('Access changed')
    }
    await press('Confirm revoke')
    expect(text())
      .includes('Access changed')
      .and.includes('Revoke node access for Hank Aaron?')
    let release!: () => void
    let writes = 0
    f.client.changeNodeAccount = async () => {
      writes++
      await new Promise<void>(resolve => {
        release = resolve
      })
      f.users[1].isNodeAdmin = false
    }
    await press('Confirm revoke')
    await press('Confirm revoke')
    await press('Cancel')
    expect(writes).equals(1)
    expect(text()).includes('Revoke node access for Hank Aaron?')
    await act(async () => {
      release()
    })
    await animationsEnd()
    await settle()
    expect(text())
      .not.includes('Revoke node access for Hank Aaron?')
      .and.not.includes('Hank Aaron')
  })
  it('keeps the sheet whole on its way out, and takes no press then', async () => {
    const f = fixture()
    f.users[1].isNodeAdmin = true
    await open(f)
    await press('Revoke Hank Aaron')
    await press('Cancel')
    expect(text()).includes('Revoke node access for Hank Aaron?')
    await press('Confirm revoke')
    expect(f.writes).deep.equals([])
    await animationsEnd()
    expect(text()).not.includes('Revoke node access')
  })
  it('grows and shrinks each account in its place, the search and its words too', async () => {
    const restore = preferMotion(false)
    try {
      const f = fixture()
      await open(f)
      await search('Hank')
      await settle(0)
      expect(easing('Hank Aaron'), 'coming').not.deep.equals([])
      await layOutAll()
      await settle(400)
      expect(easing('Hank Aaron'), 'there').deep.equals([])
      await search('Nobody')
      await settle(40)
      // The account going is still drawn, and said to nobody.
      expect(
        find('Add Hank Aaron')!.closest('[aria-hidden="true"]')
      ).not.equals(null)
      expect(easing('No accounts match.')).not.deep.equals([])
      await layOutAll()
      await settle(400)
      expect(text()).includes('No accounts match').and.not.includes('Hank')
    } finally {
      restore()
    }
  })
  it('ignores a search response that finishes after a newer query', async () => {
    const f = fixture()
    const load = f.client.nodeAccounts.bind(f.client)
    let old!: (rows: NodeAccount[]) => void
    f.client.nodeAccounts = async (query, only) =>
      query === 'old'
        ? await new Promise(resolve => {
            old = resolve
          })
        : await load(query, only)
    await open(f)
    await search('old')
    await search('Nobody')
    await act(async () => {
      old([account])
    })
    expect(text()).includes('No accounts match').and.not.includes('Hank Aaron')
  })
  it('asks once typing pauses, keeping what it shows until then', async () => {
    nodeAdministrationTiming.searchPauseMs = 80
    const f = fixture()
    const load = f.client.nodeAccounts.bind(f.client)
    const queries: string[] = []
    f.client.nodeAccounts = async (query, only) => {
      if (only !== true) queries.push(query!)
      return await load(query, only)
    }
    await open(f)
    for (const typed of ['H', 'Ha', 'Han']) await fill('Find an account', typed)
    expect(queries).deep.equals([])
    expect(text()).not.includes('Search results')
    await settle(120)
    expect(queries).deep.equals(['Han'])
    expect(find('Add Hank Aaron')).not.equals(undefined)
    await fill('Find an account', 'Hanx')
    expect(find('Add Hank Aaron')).not.equals(undefined)
    // Back at what it was, there is nothing to ask.
    await fill('Find an account', 'Han')
    await settle(120)
    expect(queries).deep.equals(['Han'])
    expect(find('Add Hank Aaron')).not.equals(undefined)
  })
  it('draws none of the node settings again for a search or its answer', async () => {
    const f = fixture()
    await open(f)
    /** What the settings were last drawn with, and before that. */
    const drawn = (): unknown[] => {
      const title = [...document.querySelectorAll<HTMLElement>('div')]
        .filter(node => node.textContent === 'NODE ACCESS')
        .at(-1)!
      const key = Object.keys(title).find(name =>
        name.startsWith('__reactFiber$')
      )!
      let fiber = (title as unknown as Record<string, any>)[key]
      while (fiber.memoizedProps?.onSettled == null) fiber = fiber.return
      return [fiber, fiber.alternate].flatMap(each =>
        each == null ? [] : [each.memoizedProps]
      )
    }
    const [first] = drawn()
    for (const typed of ['H', 'Ha', 'Hank']) await search(typed)
    expect(find('Add Hank Aaron')).not.equals(undefined)
    await press('Add Hank Aaron')
    expect(find('Revoke Hank Aaron')).not.equals(undefined)
    expect(drawn()[0]).equals(first)
  })
  it('shows ten matches at most, those that start with the search first', async () => {
    const f = fixture()
    f.users.push(
      ...Array.from({ length: 14 }, (_, at) => ({
        ...account,
        userId: userIdOfGumbo(200 + at),
        displayName: `Chan Ho ${String(at).padStart(2, '0')}`,
        email: `chan${at}@example.com`
      })),
      {
        ...account,
        userId: userIdOfGumbo(107),
        displayName: 'Honus Wagner',
        email: 'handy@example.com'
      }
    )
    await open(f)
    await search('ha')
    const added = [...document.querySelectorAll('[aria-label^="Add "]')].map(
      node => node.getAttribute('aria-label')
    )
    expect(added).deep.equals([
      'Add Hank Aaron',
      'Add Honus Wagner',
      ...Array.from({ length: 8 }, (_, at) => `Add Chan Ho 0${at}`)
    ])
    // More of the name or the address finds the others.
    await search('chan13@')
    await animationsEnd()
    expect(find('Add Chan Ho 13')).not.equals(undefined)
  })
  it('stands the accounts of a new search in the list at once, which alone eases', async () => {
    const restore = preferMotion(false)
    try {
      const f = fixture()
      f.users.push({
        ...account,
        userId: userIdOfGumbo(107),
        displayName: 'Honus Wagner',
        email: 'honus@example.com'
      })
      await open(f)
      await search('Hank')
      await layOutAll()
      await settle(400)
      // Answered while the last accounts are still going.
      await search('Honus')
      expect(find('Add Hank Aaron')).equals(undefined)
      expect(easing('Honus Wagner').length).most(1)
      await layOutAll()
      await settle(400)
      expect(easing('Honus Wagner')).deep.equals([])
    } finally {
      restore()
    }
  })
  it('answers the search typed as a change was being saved', async () => {
    const f = fixture()
    f.users.push({
      ...account,
      userId: userIdOfGumbo(107),
      displayName: 'Honus Wagner',
      email: 'honus@example.com'
    })
    await open(f)
    await search('Hank')
    const save = f.client.changeNodeAccount.bind(f.client)
    let release!: () => void
    f.client.changeNodeAccount = async (id, change) => {
      await new Promise<void>(resolve => {
        release = resolve
      })
      await save(id, change)
    }
    nodeAdministrationTiming.searchPauseMs = 40
    await fill('Find an account', 'Honus')
    await press('Add Hank Aaron')
    await settle(80)
    await act(async () => {
      release()
    })
    await settle()
    await animationsEnd()
    expect(find('Add Honus Wagner')).not.equals(undefined)
    expect(find('Revoke Hank Aaron')).not.equals(undefined)
    expect(text()).not.includes('Looking for accounts')
  })
  it('opens User Management from its row, and has no row without somewhere to go', async () => {
    const f = fixture()
    let opened = 0
    await mount(
      <NodeAdministrationScreen
        client={f.client}
        onChanged={() => undefined}
        onUserManagement={() => {
          opened += 1
        }}
      />
    )
    const row = find('User Management')
    expect(row?.textContent).includes('chevron_right')
    await press('User Management')
    expect(opened).equals(1)
    await unmount()
    await open(f)
    expect(text()).not.includes('User Management')
  })
})
