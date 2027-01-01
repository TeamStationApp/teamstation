import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Dimensions, Keyboard, Platform, TextInput } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import { defaultModelSettings } from '../../common/modelSettings'
import type { NodeAccount } from '../../common/nodeAdministration'
import { defaultNodeSettings } from '../../common/nodeSettings'
import { userIdOfGumbo } from '../../common/userId'
import { propsAbove, propsOf } from '../../test/fiberProps'
import {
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
import { steadily } from '../../test/steadyClock'
import { HeaderSlotProvider } from '../components/headerSlot'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { Reveal, type RevealProps } from '../components/Reveal'
import {
  NodeAdministrationScreen,
  nodeAdministrationTiming
} from './NodeAdministrationScreen'
import { Below, NodeSettingsCard } from './NodeSettingsCard'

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
    expect(find('Account emails')?.getAttribute('aria-checked')).equals('false')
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
    await settle(400)
    expect(text()).not.includes('Revoke node access')
    expect(f.writes).length(1)
    await press('Revoke Hank Aaron')
    await press('Confirm revoke')
    expect(f.writes).deep.equals([
      { id: userIdOfGumbo(106), isNodeAdmin: true },
      { id: userIdOfGumbo(106), isNodeAdmin: false }
    ])
    await settle(400)
    expect(find('Add Hank Aaron')).not.equals(undefined)
    await search('')
    expect(text()).not.includes('Hank Aaron')
  })
  it('turns account emails on from anywhere on the row, one save at a time, and says why one failed', async () => {
    const f = fixture()
    const saves: boolean[] = []
    let release!: () => void
    f.client.setAccountMail = async next => {
      saves.push(next)
      await new Promise<void>(resolve => {
        release = resolve
      })
    }
    await open(f)
    const row = (): HTMLElement => find('Account emails')!
    await press('Account emails')
    // While that save is out the row takes no other press.
    expect(row().getAttribute('aria-disabled')).equals('true')
    await press('Account emails')
    await act(async () => {
      row().dispatchEvent(
        new window.KeyboardEvent('keydown', { key: ' ', bubbles: true })
      )
    })
    expect(saves).deep.equals([true])
    await act(async () => {
      release()
    })
    await settle()
    expect(row().getAttribute('aria-checked')).equals('true')
    expect(row().getAttribute('aria-disabled')).not.equals('true')
    f.client.setAccountMail = async next => {
      saves.push(next)
      throw new Error('Mail offline')
    }
    await press('Account emails')
    await settle()
    expect(saves).deep.equals([true, false])
    expect(text()).includes('Mail offline')
    expect(row().getAttribute('aria-checked')).equals('true')
  })
  it(
    'grows a refused save’s line in with its Retry, and collapses both as the next starts',
    steadily(async () => {
      const putBack = preferMotion(false)
      try {
        const f = fixture()
        f.client.setAccountMail = async () => {
          throw new Error('Mail offline')
        }
        await open(f)
        await press('Account emails')
        await settle()
        // The settings card's own refused read is an alert too.
        const said = (): Element | undefined =>
          [...document.querySelectorAll('[role="alert"]')].find(
            node => node.textContent === 'Mail offline'
          )
        const line = said()!
        const held = (): RevealProps => propsAbove<RevealProps>(line, Reveal)[0]
        expect(held().shown).equals(true)
        expect(
          propsAbove<RevealProps>(find('Retry accounts')!, Reveal)[0]
        ).equals(held())
        await layOutAll()
        await settle(300)
        f.client.setAccountMail = async () => {}
        await press('Account emails')
        expect(held().shown).equals(false)
        expect(line.textContent).equals('Mail offline')
        await settle(500)
        expect(said()).equals(undefined)
      } finally {
        putBack()
      }
    })
  )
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
    // A failed search looks for nothing: Retry stands alone.
    await settle(400)
    expect(text())
      .not.includes('Looking for accounts')
      .and.not.includes('Search results')
    f.client.nodeAccounts = load
    f.users[1].suspended = false
    await press('Retry accounts')
    await settle()
    expect(text()).includes('Hank Aaron').and.not.includes('Lookup offline')
    // Nor does one answered before say that nobody matches as it is read
    // again, here after a change, and fails.
    f.client.nodeAccounts = async () => {
      throw new Error('Lookup offline')
    }
    await press('Add Hank Aaron')
    await settle(400)
    expect(f.writes).length(1)
    expect(text())
      .includes('Lookup offline')
      .and.not.includes('No accounts match')
      .and.not.includes('Search results')
  })
  it('moves Node access only as what stands above it changes height', async () => {
    const f = fixture()
    const load = f.client.nodeAccounts.bind(f.client)
    await open(f)
    let release: Array<() => void> = []
    f.client.nodeAccounts = async (query, only) => {
      await new Promise<void>(resolve => {
        release.push(resolve)
      })
      return await load(query, only)
    }
    const answer = async (): Promise<void> => {
      await act(async () => {
        for (const each of release) each()
        release = []
      })
      await settle(20)
    }
    /** What its place depends on: it fades across each time that changes. */
    const place = (): string => {
      const title = [...document.querySelectorAll('div')]
        .filter(node => node.textContent === 'NODE ACCESS')
        .at(-1)!
      return propsAbove<{ after: string }>(title, Below)[0].after
    }
    const alone = place()
    await search('Nobody')
    expect(text()).includes('Looking for accounts')
    const underLine = place()
    expect(underLine).not.equals(alone)
    await answer()
    expect(text()).includes('No accounts match.')
    expect(place()).equals(underLine)
    await search('Hank')
    await answer()
    expect(find('Add Hank Aaron')).not.equals(undefined)
    expect(place()).not.equals(underLine)
    await search('')
    expect(place()).equals(alone)
    await answer()
    expect(place()).equals(alone)
  })
  it('scrolls the revoke question over its buttons, in a sheet no taller than the screen', async () => {
    const f = fixture()
    f.users[1].isNodeAdmin = true
    await open(f)
    await press('Revoke Hank Aaron')
    const question = [...document.querySelectorAll('div')]
      .filter(node => node.textContent === 'Revoke node access for Hank Aaron?')
      .at(-1)!
    let scroller = question.parentElement!
    while (getComputedStyle(scroller).overflowY !== 'auto')
      scroller = scroller.parentElement!
    expect(scroller.textContent).includes('and game history remain')
    expect(scroller.contains(find('Confirm revoke')!)).equals(false)
    expect(getComputedStyle(scroller).flexShrink).equals('1')
    // No taller than the screen, for the question to scroll at all.
    let sheet = scroller.parentElement!
    while (getComputedStyle(sheet).maxHeight === 'none')
      sheet = sheet.parentElement!
    expect(sheet.contains(find('Confirm revoke')!)).equals(true)
    expect(parseFloat(getComputedStyle(sheet).maxHeight)).equals(
      Dimensions.get('window').height
    )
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
    await settle(400)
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
    await settle(400)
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
    const drawn = (): unknown => propsOf<object>(NodeSettingsCard)[0]
    const first = drawn()
    for (const typed of ['H', 'Ha', 'Hank']) await search(typed)
    expect(find('Add Hank Aaron')).not.equals(undefined)
    await press('Add Hank Aaron')
    expect(find('Revoke Hank Aaron')).not.equals(undefined)
    expect(drawn()).equals(first)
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
    await settle(400)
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
    await settle(400)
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

/** How far down the page the accounts stand, as the stand-in measures it. */
const SECTIONS_AT = 2400
const HEADER = 60
/** The page's own gap, left between the header and what is brought to it. */
const PAGE_GAP = 20

describe('node access on a phone', () => {
  const { searchPauseMs } = nodeAdministrationTiming
  const platform = Platform.OS
  const state = TextInput.State as unknown as Record<string, unknown>
  const own = (['addListener', 'isVisible', 'metrics'] as const).map(
    name => [name, Object.getOwnPropertyDescriptor(Keyboard, name)] as const
  )
  let heard: Map<string, () => void>
  let keyboardUp = false
  let scrolls: Array<{ y: number; animated: boolean }>
  /** The settings' fields scrolled above the keyboard. */
  let revealed: number
  beforeEach(() => {
    Platform.OS = 'ios'
    nodeAdministrationTiming.searchPauseMs = PAUSE_MS
    heard = new Map()
    scrolls = []
    revealed = 0
    keyboardUp = false
    // The browser has neither this nor a keyboard.
    state.currentlyFocusedInput = () =>
      document.activeElement?.tagName === 'INPUT'
        ? document.activeElement
        : null
    Keyboard.isVisible = () => keyboardUp
    Keyboard.metrics = () => ({
      screenX: 0,
      screenY: -10,
      width: 402,
      height: 300
    })
    Keyboard.addListener = (name: string, listener: () => void) => {
      heard.set(name, listener)
      return {
        remove: () => {
          if (heard.get(name) === listener) heard.delete(name)
        }
      }
    }
  })
  afterEach(async () => {
    await unmount()
    Platform.OS = platform
    nodeAdministrationTiming.searchPauseMs = searchPauseMs
    Reflect.deleteProperty(state, 'currentlyFocusedInput')
    for (const [name, was] of own)
      if (was == null) Reflect.deleteProperty(Keyboard, name)
      else Object.defineProperty(Keyboard, name, was)
  })

  const scroller = (): HTMLElement =>
    document.querySelector<HTMLElement>('[data-breakpoint]')!.parentElement!
      .parentElement!
  /** What the page's scroller was last given, by name. */
  const scrollerProp = (name: string): ((...args: number[]) => void) => {
    const key = Object.keys(scroller()).find(each =>
      each.startsWith('__reactFiber$')
    )!
    let fiber = (scroller() as unknown as Record<string, any>)[key]
    while (fiber.memoizedProps?.[name] == null) fiber = fiber.return
    return fiber.memoizedProps[name]
  }
  /** Measures and scrolls stand in for a layout jsdom has not. */
  const watchScrolls = (): void => {
    for (const node of document.querySelectorAll<HTMLElement>('div'))
      Object.assign(node, {
        measureLayout: (
          _content: unknown,
          answer: (x: number, y: number) => void
        ) => {
          answer(0, SECTIONS_AT)
        }
      })
    Object.assign(scroller(), {
      scrollTo: (to: { y: number; animated: boolean }) => {
        scrolls.push(to)
      },
      scrollResponderScrollNativeHandleToKeyboard: () => {
        revealed += 1
      }
    })
  }
  async function openPhone(
    f: ReturnType<typeof fixture>,
    around: (page: React.ReactElement) => React.ReactElement = page => page
  ): Promise<void> {
    Object.assign(f.client, {
      nodeSettings: async () => defaultNodeSettings,
      modelSettings: async () => ({
        settings: { tessSlug: null, tessContextTokens: null, recapSlug: null },
        defaults: defaultModelSettings,
        unchecked: []
      })
    })
    await mount(
      around(
        <HeaderSlotProvider headerHeight={HEADER} onHandoff={() => undefined}>
          <NodeAdministrationScreen
            client={f.client}
            onChanged={id => {
              f.changed.push(id)
            }}
          />
        </HeaderSlotProvider>
      )
    )
    watchScrolls()
  }
  const dock = (): HTMLElement | null =>
    document.querySelector<HTMLElement>('[data-testid="search-dock"]')
  const field = (label: string): HTMLInputElement =>
    document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
  async function focus(label: string): Promise<void> {
    await act(async () => {
      field(label).focus()
    })
    await settle(20)
  }
  async function keyboard(name: string): Promise<void> {
    await act(async () => {
      heard.get(name)?.()
    })
    await settle(20)
  }

  it('floats the search over the foot of the page, which ends clear of it; a browser keeps it in the page', async () => {
    await openPhone(fixture())
    const input = field('Find an account')
    expect(dock()!.contains(input)).equals(true)
    expect(input.placeholder).equals('Find an account')
    expect(scroller().contains(input)).equals(false)
    expect(document.querySelectorAll('input[aria-label="Find an account"]'))
      .property('length')
      .equals(1)
    const clearance = document.querySelector(
      '[data-testid="search-field-clearance"]'
    )!
    expect(scroller().contains(clearance)).equals(true)
    expect(
      [...document.querySelectorAll('div')]
        .find(node => node.textContent === 'NODE ACCESS')!
        .compareDocumentPosition(clearance) & Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    await unmount()
    Platform.OS = platform
    await open(fixture())
    expect(dock()).equals(null)
    expect(
      document.querySelector('[data-testid="search-field-clearance"]')
    ).equals(null)
    expect(scroller().contains(field('Find an account'))).equals(true)
  })

  it('has no search until the accounts stand under the settings', async () => {
    const f = fixture()
    let arrive!: () => void
    await openPhone(f, page => {
      f.client.nodeSettings = async () => {
        await new Promise<void>(resolve => {
          arrive = resolve
        })
        return defaultNodeSettings
      }
      return page
    })
    expect(dock()).equals(null)
    await act(async () => {
      arrive()
    })
    await settle(20)
    expect(dock()).not.equals(null)
  })

  for (const reduced of [false, true])
    it(`brings what a search found into view, ${reduced ? 'at once with Reduce Motion on' : 'eased'}`, async () => {
      const restore = preferMotion(reduced)
      try {
        await openPhone(fixture())
        await search('Hank')
        await settle(400)
        expect(scrolls).deep.equals([
          { y: SECTIONS_AT - HEADER - PAGE_GAP, animated: !reduced }
        ])
        // A change to an account is no new search.
        await press('Add Hank Aaron')
        await settle(400)
        expect(find('Revoke Hank Aaron')).not.equals(undefined)
        expect(scrolls).length(1)
        // Nor is an emptied field one with something to show.
        await search('')
        await settle(400)
        expect(scrolls).length(1)
        await search('Nobody')
        await settle(400)
        expect(text()).includes('No accounts match')
        expect(scrolls).length(2)
      } finally {
        restore()
      }
    })

  it('brings a failed search into view too', async () => {
    const f = fixture()
    await openPhone(f)
    f.client.nodeAccounts = async () => {
      throw new Error('Lookup offline')
    }
    await search('Hank')
    await settle(400)
    expect(text()).includes('Lookup offline')
    expect(scrolls).length(1)
  })

  it(
    'waits for what it found to have its height, and gives way to a drag',
    steadily(async () => {
      const restore = preferMotion(true)
      try {
        await openPhone(fixture())
        await search('Hank')
        for (let step = 0; step < 4; step++) {
          await act(async () => {
            scrollerProp('onContentSizeChange')(402, 3000 + step)
          })
          await settle(30)
        }
        expect(scrolls).deep.equals([])
        await settle(100)
        expect(scrolls).length(1)
        await act(async () => {
          scrollerProp('onContentSizeChange')(402, 3100)
        })
        await settle(100)
        expect(scrolls).length(1)
        await search('Babe')
        await act(async () => {
          scrollerProp('onScrollBeginDrag')()
        })
        await settle(200)
        expect(scrolls).length(1)
      } finally {
        restore()
      }
    })
  )

  it('stands aside while a setting is typed, never moving the page for a search, and comes back with what was typed', async () => {
    const f = fixture()
    await openPhone(f)
    await fill('Find an account', 'Hank')
    await focus('Jev API key')
    expect(dock()).equals(null)
    await fill('Jev API key', 'k')
    await settle(400)
    // The search was answered, below the field being typed in.
    expect(find('Add Hank Aaron')).not.equals(undefined)
    expect(scrolls).deep.equals([])
    // From one setting to the next it stays away.
    const nextField = document.querySelectorAll<HTMLInputElement>('input')
    const other = [...nextField].find(
      input =>
        input !== field('Jev API key') &&
        scroller().contains(input) &&
        input.type === 'text'
    )!
    await act(async () => {
      other.focus()
    })
    await settle(20)
    expect(dock()).equals(null)
    await act(async () => {
      other.blur()
    })
    await settle(20)
    expect(dock()!.contains(field('Find an account'))).equals(true)
    expect(field('Find an account').value).equals('Hank')
  })

  it('scrolls a setting above the keyboard, and comes back as that keyboard is put away', async () => {
    await openPhone(fixture())
    await focus('Jev API key')
    expect(revealed).equals(0)
    await keyboard('keyboardDidShow')
    expect(revealed).equals(1)
    expect(dock()).equals(null)
    // Android's Back: the field keeps the focus.
    await keyboard('keyboardDidHide')
    expect(dock()).not.equals(null)
    await keyboard('keyboardDidShow')
    expect(dock()).equals(null)
    await act(async () => {
      field('Jev API key').blur()
    })
    await settle(20)
    // With the keyboard already up there is no word of its coming.
    keyboardUp = true
    revealed = 0
    await focus('Jev API key')
    expect(revealed).equals(1)
  })

  it('leaves a setting to the page on Android, which scrolls it itself', async () => {
    Platform.OS = 'android'
    await openPhone(fixture())
    await focus('Jev API key')
    await keyboard('keyboardDidShow')
    expect(revealed).equals(0)
    expect(dock()).equals(null)
  })

  it('stands aside before the keyboard is up, for a setting tapped again after Android’s Back', async () => {
    Platform.OS = 'android'
    await openPhone(fixture())
    await focus('Jev API key')
    await keyboard('keyboardDidShow')
    await keyboard('keyboardDidHide')
    // Its focus went with the keyboard, so a tap gives it anew.
    expect(document.activeElement).not.equals(field('Jev API key'))
    expect(dock()).not.equals(null)
    await focus('Jev API key')
    expect(dock()).equals(null)
  })

  it('stands aside for the field of a dialog, leaving the page where it is, until the dialog has gone', async () => {
    const presence = createModalPresence(0)
    await openPhone(fixture(), page => (
      <ModalPresenceProvider presence={presence}>{page}</ModalPresenceProvider>
    ))
    await press('iOS TestFlight: Not set')
    expect(presence.open()).equals(1)
    await focus('iOS TestFlight')
    expect(dock()).equals(null)
    await keyboard('keyboardDidShow')
    expect(revealed).equals(0)
    await press('Cancel')
    await settle(500)
    expect(presence.open()).equals(0)
    expect(dock()).not.equals(null)
  })

  it('asks before it revokes, over the docked search, and moves nothing', async () => {
    const f = fixture()
    f.users[1].isNodeAdmin = true
    await openPhone(f)
    await press('Revoke Hank Aaron')
    expect(text()).includes('Revoke node access for Hank Aaron?')
    expect(
      dock()!.compareDocumentPosition(find('Confirm revoke')!) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    await press('Confirm revoke')
    await settle(400)
    expect(f.writes).deep.equals([
      { id: userIdOfGumbo(106), isNodeAdmin: false }
    ])
    expect(text()).not.includes('Hank Aaron')
    expect(scrolls).deep.equals([])
  })

  it('draws neither the page nor a setting again at a key press', async () => {
    await openPhone(fixture())
    const props = scrollerProp('onContentSizeChange')
    const key = Object.keys(scroller()).find(each =>
      each.startsWith('__reactProps$')
    )!
    const drawn = (): unknown =>
      (scroller() as unknown as Record<string, unknown>)[key]
    const before = drawn()
    nodeAdministrationTiming.searchPauseMs = 1000
    for (const typed of ['H', 'Ha', 'Han']) await fill('Find an account', typed)
    expect(field('Find an account').value).equals('Han')
    expect(drawn()).equals(before)
    expect(scrollerProp('onContentSizeChange')).equals(props)
  })
})
