import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import {
  AccessibilityInfo,
  BackHandler,
  Dimensions,
  Keyboard,
  Platform,
  TextInput
} from 'react-native'

import { asAddedPerson, TeamStationClient } from '../../common/api'
import { userIdOfGumbo } from '../../common/userId'
import { pass } from '../../test/easedIn'
import {
  fill,
  find,
  mount,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { steadily } from '../../test/steadyClock'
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
const panel = (): HTMLElement | null =>
  document.querySelector('[data-testid="account-search-results"]')

/** Whether it is on show, and not on its way out. */
const isOpen = (): boolean =>
  panel() != null && panel()!.getAttribute('aria-hidden') !== 'true'

/** Closed, the panel takes no touch while it shrinks, and is then gone. */
async function panelGone(): Promise<void> {
  const going = panel()
  if (going != null) {
    expect(going.getAttribute('aria-hidden')).equals('true')
    expect(getComputedStyle(going).pointerEvents).equals('none')
  }
  for (let turn = 0; turn < 100 && panel() != null; turn++) await pass(20)
  expect(panel(), 'the results gone').equals(null)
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
      await panelGone()
      expect(removed()).equals(1)
    })
  })
  /** The search on a page that scrolls, its answers held back. */
  async function searchOn(
    os: 'web' | 'android',
    work: (seen: {
      input: HTMLInputElement
      asked: string[]
      answer: () => Promise<void>
      /** The foot of the panel and of its field, as they are drawn. */
      feet: () => { panel: number; field: number }
      /** Moves the field with no scroll. */
      nudge: (by: number) => void
      commits: () => number
      keyboard: (top?: number) => Promise<void>
      /** Scrolls it to each place in turn, 5 ms apart. */
      scrollPage: (...places: number[]) => Promise<void>
    }) => Promise<void>
  ): Promise<void> {
    const originalOS = Platform.OS
    const getDimensions = Dimensions.get.bind(Dimensions)
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Restored below.
    const reduces = AccessibilityInfo.isReduceMotionEnabled
    const listen = Keyboard.addListener.bind(Keyboard)
    const heard = new Map<string, Set<(event: any) => void>>()
    const proto = window.HTMLElement.prototype
    const rect = Object.getOwnPropertyDescriptor(proto, 'getBoundingClientRect')
    Object.defineProperty(Platform, 'OS', {
      value: os,
      configurable: true
    })
    Keyboard.addListener = ((event: string, callback: (event: any) => void) => {
      const all = heard.get(event) ?? new Set()
      heard.set(event, all.add(callback))
      return { remove: () => all.delete(callback) }
    }) as typeof Keyboard.addListener
    // react-native-web lets go of the focus for any scroll of a page that does
    // so for a drag; a phone's own scroll keeps it.
    const State: { blurTextInput: typeof TextInput.State.blurTextInput } =
      TextInput.State
    const lose = State.blurTextInput
    State.blurTextInput = () => undefined
    // jsdom's window has no height, and says nothing of motion.
    Dimensions.get = () => ({ width: 375, height: 800, scale: 1, fontScale: 1 })
    AccessibilityInfo.isReduceMotionEnabled = async () => false
    let top = 500
    Object.defineProperty(proto, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top, left: 0, width: 300, height: 48 })
    })
    let commits = 0
    const asked: string[] = []
    let held: Array<() => void> = []
    const api = client()
    const search = api.searchPeopleAccounts.bind(api)
    api.searchPeopleAccounts = async (...args) => {
      asked.push(args[1])
      await new Promise<void>(resolve => held.push(resolve))
      return await search(...args)
    }
    try {
      await mount(
        <React.Profiler
          id="add-people"
          onRender={() => {
            commits++
          }}
        >
          <AddPeopleScreen
            client={api}
            group={group}
            scopeName="Demo"
            onDone={() => {}}
            onCancel={() => {}}
          />
        </React.Profiler>
      )
      const input = document.querySelector<HTMLInputElement>(
        '[aria-label="Search users"]'
      )!
      let page: HTMLElement = input
      while (getComputedStyle(page).overflowY !== 'auto')
        page = page.parentElement!
      await work({
        input,
        asked,
        answer: async () => {
          const now = held
          held = []
          await act(async () => {
            for (const go of now) go()
          })
          await settle()
        },
        feet: () => {
          const node = panel()!
          const { transform } = node.parentElement!.style
          const moved = /translateY\((-?[\d.]+)px\)/.exec(transform)?.[1]
          return {
            panel: parseFloat(node.style.top) + Number(moved ?? 0),
            field: top + 48
          }
        },
        nudge: by => {
          top += by
        },
        commits: () => commits,
        keyboard: async at => {
          await act(async () => {
            const name = at == null ? 'keyboardDidHide' : 'keyboardDidShow'
            for (const callback of heard.get(name) ?? [])
              callback({ endCoordinates: { screenY: at } })
          })
          await settle()
        },
        scrollPage: async (...places) => {
          await act(async () => {
            for (const to of places) {
              top -= to - page.scrollTop
              page.scrollTop = to
              page.dispatchEvent(new window.Event('scroll'))
              await new Promise(resolve => setTimeout(resolve, 5))
            }
            await new Promise(resolve => setTimeout(resolve, 35))
          })
        }
      })
    } finally {
      await unmount()
      if (rect == null)
        delete (proto as { getBoundingClientRect?: unknown })
          .getBoundingClientRect
      else Object.defineProperty(proto, 'getBoundingClientRect', rect)
      State.blurTextInput = lose
      Dimensions.get = getDimensions
      AccessibilityInfo.isReduceMotionEnabled = reduces
      Keyboard.addListener = listen
      Object.defineProperty(Platform, 'OS', {
        value: originalOS,
        configurable: true
      })
    }
  }

  // U1
  it(
    'keeps the results of a focus while the page scrolls its field clear',
    steadily(async () => {
      await searchOn('android', async seen => {
        await fill('Search users', 'M')
        await seen.answer()
        await act(async () => {
          seen.input.blur()
        })
        await press('Close account results')
        const before = seen.asked.length
        await act(async () => {
          seen.input.focus()
        })
        for (const to of [50, 120, 200]) {
          await seen.scrollPage(to)
          expect(panel(), `the page ${to} down`).not.equals(null)
          const { panel: at, field } = seen.feet()
          expect(at, `at its foot, ${to} down`).closeTo(field, 1)
        }
        await seen.answer()
        expect(find('Select Mookie B')).not.equals(undefined)
        expect(seen.asked.length - before).equals(1)
      })
    })
  )

  it(
    'takes the results along with every scroll, however soon after the last',
    steadily(async () => {
      await searchOn('web', async seen => {
        await fill('Search users', 'M')
        await seen.answer()
        await seen.scrollPage(20, 50, 90)
        const { panel: at, field } = seen.feet()
        expect(at).closeTo(field, 1)
      })
    })
  )

  it(
    'draws the results under the header, where their field goes as well',
    steadily(async () => {
      await searchOn('web', async seen => {
        await fill('Search users', 'M')
        await seen.answer()
        // The field is 500 down, under a header of 48.
        await seen.scrollPage(620)
        let clip = panel()!.parentElement!
        while (getComputedStyle(clip).overflowY !== 'hidden')
          clip = clip.parentElement!
        expect(clip.style.top).equals('48px')
        // In it the panel keeps its place in the window.
        expect(panel()!.parentElement!.style.top).equals('-48px')
        const { panel: at, field } = seen.feet()
        expect(at).closeTo(field, 1)
      })
    })
  )

  // U2
  it(
    'searches again when the keyboard comes back to the field still in focus',
    steadily(async () => {
      await searchOn('android', async seen => {
        await act(async () => {
          seen.input.focus()
        })
        await seen.keyboard(400)
        await fill('Search users', 'M')
        await seen.answer()
        const before = seen.asked.length
        await seen.keyboard(360)
        expect(seen.asked.length, 'a new height').equals(before)
        await seen.keyboard()
        expect(document.activeElement).equals(seen.input)
        await seen.keyboard(400)
        await seen.answer()
        expect(seen.asked.length - before).equals(1)
        expect(find('Select Mookie B')).not.equals(undefined)
      })
    })
  )

  it(
    'searches no more on the keyboard’s return once the field is empty or left',
    steadily(async () => {
      await searchOn('android', async seen => {
        await act(async () => {
          seen.input.focus()
        })
        await seen.keyboard(400)
        await fill('Search users', 'M')
        await seen.answer()
        await seen.keyboard()
        await fill('Search users', '')
        const before = seen.asked.length
        await seen.keyboard(400)
        expect(seen.asked.length, 'nothing typed').equals(before)
        await fill('Search users', 'M')
        await seen.answer()
        await seen.keyboard()
        await act(async () => {
          seen.input.blur()
        })
        const left = seen.asked.length
        await seen.keyboard(400)
        expect(seen.asked.length, 'the focus elsewhere').equals(left)
      })
    })
  )

  // U3
  for (const os of ['android', 'web'] as const)
    it(
      `closes the results once the page has taken their field out of sight on ${os}, and bounds them by its new place`,
      steadily(async () => {
        await searchOn(os, async seen => {
          await act(async () => {
            seen.input.focus()
          })
          await fill('Search users', 'M')
          await seen.answer()
          const high = (): number => parseFloat(panel()!.style.maxHeight)
          const first = high()
          await seen.scrollPage(200)
          await pass(250)
          expect(high() - first).equals(200)
          const { panel: at, field } = seen.feet()
          expect(at).closeTo(field, 1)
          // Its top a point or two behind the header's foot.
          await seen.scrollPage(500 - 48 + 2)
          await pass(250)
          await panelGone()
        })
      })
    )
  it(
    'closes the results once a scroll has settled with the focus gone on a phone, and keeps them on the web',
    steadily(async () => {
      for (const os of ['android', 'web'] as const)
        await searchOn(os, async seen => {
          await fill('Search users', 'M')
          await seen.answer()
          await act(async () => {
            seen.input.blur()
          })
          await seen.scrollPage(50)
          await pass(250)
          if (os === 'android') await panelGone()
          else expect(isOpen(), 'on the web').equals(true)
        })
    })
  )

  // U4
  it(
    'keeps closed results closed through a scroll and a late answer, and draws nothing for a scroll',
    steadily(async () => {
      await searchOn('android', async seen => {
        await act(async () => {
          seen.input.focus()
        })
        await fill('Search users', 'M')
        await pass(300)
        const open = seen.commits()
        for (const to of [10, 20, 30]) await seen.scrollPage(to)
        expect(seen.commits(), 'open, still scrolling').equals(open)
        await press('Close account results')
        await panelGone()
        const closed = seen.commits()
        for (const to of [60, 90]) await seen.scrollPage(to)
        await pass(250)
        expect(seen.commits(), 'closed').equals(closed)
        await seen.answer()
        expect(panel()).equals(null)
      })
    })
  )

  // U5
  it(
    'grows the results from the field, and opens them elsewhere only once they have gone',
    steadily(async () => {
      await searchOn('android', async seen => {
        const scale = (): number =>
          Number(
            /scale\(([\d.]+)\)/.exec(
              (panel()!.firstElementChild as HTMLElement).style.transform
            )?.[1]
          )
        await act(async () => {
          seen.input.focus()
        })
        await fill('Search users', 'M')
        const sizes: number[] = []
        for (let turn = 0; turn < 60 && sizes.at(-1) !== 1; turn++) {
          if (panel() != null) sizes.push(scale())
          await pass(4)
        }
        expect(sizes.filter(size => size > 0.3 && size < 1)).not.deep.equals([])
        await seen.answer()
        await pass(300)
        expect(scale()).equals(1)
        const old = panel()!.style.top
        await press('Close account results')
        expect(find('Close account results'), 'no backdrop').equals(undefined)
        expect(panel(), 'on its way out').not.equals(null)
        seen.nudge(-100)
        await fill('Search users', 'Mo')
        expect(panel()!.style.top, 'still going').equals(old)
        expect(panel()!.getAttribute('aria-hidden')).equals('true')
        await pass(400)
        expect(isOpen()).equals(true)
        expect(seen.feet().panel).equals(seen.feet().field)
        // At the same place it turns back.
        await press('Close account results')
        await fill('Search users', 'M')
        await pass(20)
        expect(isOpen()).equals(true)
      })
    })
  )
  it(
    'eases the results to their field when it is measured off them',
    steadily(async () => {
      await searchOn('android', async seen => {
        await act(async () => {
          seen.input.focus()
        })
        await fill('Search users', 'M')
        await seen.answer()
        seen.nudge(-20)
        await seen.scrollPage(50)
        expect(seen.feet().panel - seen.feet().field).closeTo(20, 1)
        await pass(500)
        expect(seen.feet().panel).closeTo(seen.feet().field, 1)
      })
    })
  )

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
      await panelGone()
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
    await panelGone()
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
    await panelGone()
    await fill('Search users', 'error')
    await settle()
    expect(text()).contains('Accounts could not load')
    await press('Close account results')
    await panelGone()
    await fill('Search users', ' ')
    await settle()
    await panelGone()
  })
})
