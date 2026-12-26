import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { BackHandler, Dimensions, Keyboard, Platform } from 'react-native'

import { asAddedPerson, TeamStationClient } from '../../common/api'
import { userIdOfGumbo } from '../../common/userId'
import {
  fill,
  find,
  mount,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { AddPeopleScreen } from './AddPeopleScreen'

const group = { kind: 'team' as const, id: 'tem_demo' }
const first = {
  userId: userIdOfGumbo(301),
  displayName: 'Mookie B',
  avatarUrl: null,
  affiliations: 'Demo Hawks'
}
const second = {
  userId: userIdOfGumbo(302),
  displayName: 'Mike T',
  avatarUrl: null,
  affiliations: ''
}
const rows = [first, second]
function client(): TeamStationClient {
  const api = new TeamStationClient({ baseUrl: '/api/v1' })
  api.searchPeopleAccounts = async (_group, q, excluded) =>
    rows.filter(
      row =>
        row.displayName.toLowerCase().includes(q.toLowerCase()) &&
        excluded?.includes(row.userId) !== true
    )
  api.addPersonAccount = async (_group, userId) =>
    asAddedPerson({
      added: true,
      person: { ...rows.find(row => row.userId === userId)! }
    })
  return api
}
/**
 * Opens the account results with Platform.OS as `os` and console.error
 * recorded. BackHandler.addEventListener is recorded too; on web it still
 * calls react-native-web's own, which logs an error when used.
 */
async function openResultsOn(
  os: 'web' | 'android',
  work: (seen: {
    backs: Array<() => boolean | null | undefined>
    removed: () => number
    errors: unknown[][]
  }) => Promise<void>
): Promise<void> {
  const originalOS = Platform.OS
  // eslint-disable-next-line @typescript-eslint/unbound-method -- Restored below.
  const originalBack = BackHandler.addEventListener
  const originalError = console.error
  const backs: Array<() => boolean | null | undefined> = []
  const errors: unknown[][] = []
  let removed = 0
  Object.defineProperty(Platform, 'OS', { value: os, configurable: true })
  BackHandler.addEventListener = (event, handler) => {
    backs.push(() => handler({ type: 'hardwareBackPress', timeStamp: 0 }))
    const own =
      os === 'web' ? originalBack.call(BackHandler, event, handler) : undefined
    return {
      remove: () => {
        removed++
        own?.remove()
      }
    }
  }
  console.error = (...args: unknown[]) => {
    errors.push(args)
  }
  try {
    await mount(
      <AddPeopleScreen
        client={client()}
        group={group}
        scopeName="Demo"
        onDone={() => {}}
        onCancel={() => {}}
      />
    )
    await fill('Search users', 'M')
    await settle()
    expect(find('Select Mookie B')).not.equals(undefined)
    await work({ backs, removed: () => removed, errors })
  } finally {
    await unmount()
    Object.defineProperty(Platform, 'OS', {
      value: originalOS,
      configurable: true
    })
    BackHandler.addEventListener = originalBack
    console.error = originalError
  }
}
describe('account selection screen', () => {
  afterEach(unmount)
  it('adds no hardware Back listener and logs no error when the results open on web', async () => {
    await openResultsOn('web', async ({ backs, errors }) => {
      expect(backs).lengthOf(0)
      expect(errors).deep.equals([])
    })
  })
  it('closes the results with hardware Back on Android', async () => {
    await openResultsOn('android', async ({ backs, removed }) => {
      expect(backs).lengthOf(1)
      let handled: boolean | null | undefined
      await act(async () => {
        handled = backs[0]()
      })
      expect(handled).equals(true)
      expect(
        document.querySelector('[data-testid="account-search-results"]')
      ).equals(null)
      expect(removed()).equals(1)
    })
  })
  it('leaves no results at the field’s old place when the page scrolls it above the keyboard, and opens them at its new one', async () => {
    await openResultsOn('android', async () => {
      const input = document.querySelector<HTMLInputElement>(
        '[aria-label="Search users"]'
      )!
      const panel = (): HTMLElement | null =>
        document.querySelector('[data-testid="account-search-results"]')
      let page: HTMLElement = input
      while (getComputedStyle(page).overflowY !== 'auto')
        page = page.parentElement!
      let top = 500
      const proto = window.HTMLElement.prototype
      const rect = Object.getOwnPropertyDescriptor(
        proto,
        'getBoundingClientRect'
      )
      Object.defineProperty(proto, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ top, left: 0, width: 300, height: 48 })
      })
      const reveal = async (): Promise<void> => {
        await act(async () => {
          page.dispatchEvent(new window.Event('scroll'))
          await new Promise(resolve => setTimeout(resolve, 120))
        })
      }
      try {
        await reveal()
        expect(panel()).equals(null)
        // Focused with its text in it, a search starts at the old place.
        await act(async () => {
          input.blur()
          await new Promise(resolve => setTimeout(resolve, 20))
        })
        await act(async () => {
          input.focus()
          await new Promise(resolve => setTimeout(resolve, 20))
        })
        expect(panel()!.style.top).equals('548px')
        top = 300
        await reveal()
        expect(panel()).equals(null)
        await settle()
        expect(panel()).equals(null)
        await fill('Search users', 'Mo')
        await settle()
        expect(panel()!.style.top).equals('348px')
      } finally {
        if (rect == null)
          delete (proto as { getBoundingClientRect?: unknown })
            .getBoundingClientRect
        else Object.defineProperty(proto, 'getBoundingClientRect', rect)
      }
    })
  })
  it('bounds results above an already-open keyboard and updates after keyboard changes', async () => {
    const getDimensions = Dimensions.get.bind(Dimensions)
    Dimensions.get = () => ({ width: 375, height: 667, scale: 1, fontScale: 1 })
    const metrics = Keyboard.metrics?.bind(Keyboard)
    const listen = Keyboard.addListener.bind(Keyboard)
    const callbacks = new Map<string, (event: any) => void>()
    Keyboard.metrics = () => ({
      screenX: 0,
      screenY: 180,
      width: 375,
      height: 300
    })
    Keyboard.addListener = ((event: string, callback: (event: any) => void) => {
      callbacks.set(event, callback)
      return {
        remove() {
          callbacks.delete(event)
        }
      }
    }) as typeof Keyboard.addListener
    try {
      const api = client()
      api.searchPeopleAccounts = async () =>
        Array.from({ length: 5 }, (_, n) => ({
          userId: userIdOfGumbo(400 + n),
          displayName: `Demo${n} Person`,
          avatarUrl: null,
          affiliations: ''
        }))
      await mount(
        <AddPeopleScreen
          client={api}
          group={group}
          scopeName="Demo"
          onDone={() => {}}
          onCancel={() => {}}
        />
      )
      await fill('Search users', 'Demo')
      await settle()
      const panel = (): HTMLElement | null =>
        document.querySelector('[data-testid="account-search-results"]')
      expect(Number.parseFloat(panel()!.style.maxHeight)).equals(168)
      await press('Select Demo4 Person')
      expect(text()).contains('Demo4 Person ×')
      await act(async () => {
        callbacks.get('keyboardDidShow')!({ endCoordinates: { screenY: 140 } })
      })
      await fill('Search users', 'Dem')
      await settle()
      expect(Number.parseFloat(panel()!.style.maxHeight)).equals(128)
      await act(async () => {
        callbacks.get('keyboardDidHide')!({})
      })
      expect(panel()).equals(null)
      await unmount()
    } finally {
      Dimensions.get = getDimensions
      Keyboard.metrics = metrics
      Keyboard.addListener = listen
    }
  })
  for (const [os, event] of [
    ['ios', 'keyboardWillChangeFrame'],
    ['web', 'keyboardDidShow']
  ] as const) {
    it(`keeps the results open and re-bounds them when the keyboard frame changes on ${os}, drawing nothing again when nothing moved`, async () => {
      const originalOS = Platform.OS
      const getDimensions = Dimensions.get.bind(Dimensions)
      const metrics = Keyboard.metrics?.bind(Keyboard)
      const listen = Keyboard.addListener.bind(Keyboard)
      const callbacks = new Map<string, (event: any) => void>()
      Object.defineProperty(Platform, 'OS', { value: os, configurable: true })
      Dimensions.get = () => ({
        width: 375,
        height: 667,
        scale: 1,
        fontScale: 1
      })
      Keyboard.metrics = () => ({
        screenX: 0,
        screenY: 180,
        width: 375,
        height: 300
      })
      Keyboard.addListener = ((
        name: string,
        callback: (event: any) => void
      ) => {
        callbacks.set(name, callback)
        return {
          remove() {
            callbacks.delete(name)
          }
        }
      }) as typeof Keyboard.addListener
      let commits = 0
      try {
        await mount(
          <React.Profiler
            id="add-people"
            onRender={() => {
              commits++
            }}
          >
            <AddPeopleScreen
              client={client()}
              group={group}
              scopeName="Demo"
              onDone={() => {}}
              onCancel={() => {}}
            />
          </React.Profiler>
        )
        await fill('Search users', 'M')
        await settle()
        const panel = (): HTMLElement | null =>
          document.querySelector('[data-testid="account-search-results"]')
        expect(Number.parseFloat(panel()!.style.maxHeight)).equals(168)
        // The keyboard's own strip can change its frame after the last key,
        // with the field where it was: the results stay, bounded above it.
        await act(async () => {
          callbacks.get(event)!({ endCoordinates: { screenY: 140 } })
        })
        await settle()
        expect(panel()).not.equals(null)
        expect(find('Select Mookie B')).not.equals(undefined)
        expect(Number.parseFloat(panel()!.style.maxHeight)).equals(128)
        // The frame changes again, after another key, with the keyboard and
        // the field where they were: the results are not drawn again.
        const before = commits
        await act(async () => {
          callbacks.get(event)!({ endCoordinates: { screenY: 140 } })
        })
        await settle()
        expect(commits).equals(before)
        expect(Number.parseFloat(panel()!.style.maxHeight)).equals(128)
      } finally {
        await unmount()
        Object.defineProperty(Platform, 'OS', {
          value: originalOS,
          configurable: true
        })
        Dimensions.get = getDimensions
        Keyboard.metrics = metrics
        Keyboard.addListener = listen
      }
    })
  }
  it("runs no search for the old words when a screen reader's Clear empties the field", async () => {
    const asked: string[] = []
    const api = client()
    const search = api.searchPeopleAccounts.bind(api)
    api.searchPeopleAccounts = async (group, q, excluded) => {
      asked.push(q)
      return await search(group, q, excluded)
    }
    await mount(
      <AddPeopleScreen
        client={api}
        group={group}
        scopeName="Demo"
        onDone={() => {}}
        onCancel={() => {}}
      />
    )
    await fill('Search users', 'M')
    await settle()
    const field = document.querySelector<HTMLInputElement>(
      'input[aria-label="Search users"]'
    )!
    await act(async () => {
      field.blur()
    })
    const before = asked.length
    // A press from the reader's cursor: a click with no pointer, with focus
    // outside the field. Focus lands in the field once it is empty.
    await act(async () => {
      find('Clear Search users')!.dispatchEvent(
        new document.defaultView!.MouseEvent('click', {
          bubbles: true,
          cancelable: true,
          detail: 0
        })
      )
    })
    await settle()
    expect(field.value).equals('')
    expect(document.activeElement).equals(field)
    expect(asked.slice(before), 'no search for the old words').deep.equals([])
  })

  it('selects multiple accounts, excludes selections, removes them and submits pills alone', async () => {
    const api = client()
    const sent: string[] = []
    api.addPersonAccount = async (_group, userId) => {
      sent.push(userId)
      return asAddedPerson({
        added: true,
        person: rows.find(row => row.userId === userId)
      })
    }
    let notice = ''
    await mount(
      <AddPeopleScreen
        client={api}
        group={group}
        scopeName="Demo"
        onDone={value => {
          notice = value ?? ''
        }}
        onCancel={() => {}}
      />
    )
    expect(find('Add people')?.getAttribute('aria-disabled')).equals('true')
    await fill('Search users', 'M')
    await settle()
    await press('Select Mookie B')
    expect(
      document.querySelector<HTMLInputElement>('[aria-label="Search users"]')!
        .value
    ).equals('')
    expect(
      document.querySelector('[data-testid="account-search-results"]')
    ).equals(null)
    await fill('Search users', 'M')
    await settle()
    expect(find('Select Mookie B')).equals(undefined)
    await press('Select Mike T')
    await press('Remove Mookie B')
    await fill('Search users', 'Mookie')
    await settle()
    await press('Select Mookie B')
    await press('Add people')
    expect(sent).deep.equals([second.userId, first.userId])
    expect(notice).contains('Added 2, invited 0')
  })
  it('keeps invalid addresses blocking and deduplicates mixed success counts', async () => {
    const api = client()
    let calls = 0
    api.addPerson = async (_kind, _id, email) => {
      calls++
      return asAddedPerson(
        email === 'existing@example.test'
          ? { added: true, person: first }
          : {
              added: false,
              invited: {
                inviteId: 'inv_demo',
                code: 'demo-fixture',
                email,
                invitedAt: '2026-01-01'
              }
            }
      )
    }
    let notice = ''
    await mount(
      <AddPeopleScreen
        client={api}
        group={group}
        scopeName="Demo"
        onDone={value => {
          notice = value ?? ''
        }}
        onCancel={() => {}}
      />
    )
    await fill('Search users', 'Mookie')
    await settle()
    await press('Select Mookie B')
    await fill('E-mail addresses', 'bad-address')
    expect(find('Add people')?.getAttribute('aria-disabled')).equals('true')
    await fill('E-mail addresses', 'existing@example.test, new@example.test')
    await press('Add people')
    expect(calls).equals(2)
    expect(notice).contains('Added 1, invited 1')
    expect(notice).contains('Mookie B, new@example.test')
    expect(notice).not.contains('existing@example.test')
  })
  it('retains failed accounts and addresses for retry while clearing successful ones', async () => {
    const api = client()
    api.addPersonAccount = async (_group, userId) => {
      if (userId === first.userId) throw new Error('Try this account again')
      return asAddedPerson({ added: true, person: second })
    }
    api.addPerson = async () => {
      throw new Error('Try this address again')
    }
    await mount(
      <AddPeopleScreen
        client={api}
        group={group}
        scopeName="Demo"
        onDone={() => {}}
        onCancel={() => {}}
      />
    )
    for (const name of ['Mookie B', 'Mike T']) {
      await fill('Search users', name)
      await settle()
      await press(`Select ${name}`)
    }
    await fill('E-mail addresses', 'retry@example.test')
    await press('Add people')
    expect(find('Remove Mookie B')).not.equals(undefined)
    expect(find('Remove Mike T')).equals(undefined)
    expect(text()).contains('Added 1, invited 0, 2 failed')
    api.addPersonAccount = async () =>
      asAddedPerson({ added: true, person: first })
    api.addPerson = async () => asAddedPerson({ added: false })
    await press('Add people')
  })
  it('ignores stale results and dismissal, and presents no-match and error states', async () => {
    const api = client()
    let resolveOld: ((rows: Array<typeof first>) => void) | undefined
    api.searchPeopleAccounts = async (_group, q) =>
      q === 'old'
        ? await new Promise(resolve => {
            resolveOld = resolve
          })
        : q === 'error'
          ? await Promise.reject(new Error('offline'))
          : []
    await mount(
      <AddPeopleScreen
        client={api}
        group={group}
        scopeName="Demo"
        onDone={() => {}}
        onCancel={() => {}}
      />
    )
    await fill('Search users', 'old')
    await settle()
    await fill('Search users', 'nothing')
    await settle()
    expect(text()).contains('No accounts match')
    await act(async () => {
      resolveOld?.([first])
    })
    expect(find('Select Mookie B')).equals(undefined)
    await act(async () => {
      document.dispatchEvent(
        new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      )
    })
    expect(
      document.querySelector('[data-testid="account-search-results"]')
    ).equals(null)
    await fill('Search users', 'error')
    await settle()
    expect(text()).contains('Accounts could not load')
    await press('Close account results')
    expect(
      document.querySelector('[data-testid="account-search-results"]')
    ).equals(null)
    await fill('Search users', ' ')
    await settle()
    expect(
      document.querySelector('[data-testid="account-search-results"]')
    ).equals(null)
  })
})
