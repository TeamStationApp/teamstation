import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  AccessibilityInfo,
  StyleSheet,
  Text,
  type TextStyle
} from 'react-native'
import Animated from 'react-native-reanimated'

import {
  asChatConversation,
  type ChatConversation,
  type ChatPerson,
  type MessageReach,
  type TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import { chatAgeRecord, TestChatAge } from '../../test/chatAgeTesting'
import { motionAbove, propsAbove } from '../../test/fiberProps'
import { modalFadeEnds } from '../../test/modalFade'
import { preferMotion, withMotion } from '../../test/motionPreference'
import { statesSeen } from '../../test/statesSeen'
import { FADE_IN } from '../components/presenceMotion'
import { Reveal } from '../components/Reveal'
import { SceneShownProvider } from '../components/sceneShown'
import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { chat } from './chatViews.test.helpers'
import { type MessageRow, PersonMessageButton } from './PersonMessageButton'

let root: Root | undefined
const person: ChatPerson = {
  userId: 'usr_recipient',
  shortName: 'Mike T',
  avatarUrl: null,
  affiliations: ''
}
const conversation = asChatConversation(
  chat({ id: 'cnv_direct', title: 'Mike T' })
)
/** The face and size of the app's other error lines. */
const ERROR_FACE = [tsBallpark.regularTextFont, tsBallpark.rem(0.875)]
const faceOf = (line: Element): unknown[] => {
  const { fontFamily, fontSize } = StyleSheet.flatten(
    propsAbove<{ style: object }>(line, Text)[0].style
  ) as TextStyle
  return [fontFamily, fontSize]
}
/** The row its card gives it. */
const ROW = { gapBefore: 12, style: { paddingTop: 5 } }
const delay = async (): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, 20))
}
const message = (): HTMLElement | null =>
  document.querySelector('[data-testid="person-message"]')
const words = (): string => document.body.textContent ?? ''
const sheet = (): HTMLElement | null =>
  document.querySelector('[data-testid="chat-age-sheet"]')
const agree = (): HTMLElement | null =>
  document.querySelector('[data-testid="chat-age-adult"]')
const decline = (): HTMLElement | null =>
  document.querySelector('[data-testid="chat-age-close"]')
const ok = (): HTMLElement | null =>
  document.querySelector('[data-testid="chat-age-ok"]')
function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
} {
  let complete!: (value: T) => void
  let fail!: (error: unknown) => void
  const promise = new Promise<T>((resolve, reject) => {
    complete = resolve
    fail = reject
  })
  return { promise, resolve: complete, reject: fail }
}
async function settle(action: () => void = () => {}): Promise<void> {
  await act(async () => {
    action()
    await delay()
  })
}
async function render(
  client: Partial<TeamStationClient>,
  onOpenChat: (chat: {
    id: string
    title: string
  }) => void | Promise<void> = () => {},
  userId = person.userId
): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await settle(() => {
    root!.render(
      <ThemeProvider>
        <PersonMessageButton
          row={ROW}
          name="Mike T"
          client={client as TeamStationClient}
          userId={userId}
          onOpenChat={onOpenChat}
        />
      </ThemeProvider>
    )
  })
}
afterEach(async function () {
  await settle(() => root?.unmount())
  root = undefined
})

/** Sizes the window, as the breakpoint reads it; returns the undo. */
function windowWidth(width: number): () => void {
  const old = Object.getOwnPropertyDescriptor(
    document.documentElement,
    'clientWidth'
  )
  Object.defineProperty(document.documentElement, 'clientWidth', {
    configurable: true,
    get: () => width
  })
  window.dispatchEvent(new window.Event('resize'))
  return () => {
    if (old != null)
      Object.defineProperty(document.documentElement, 'clientWidth', old)
    else
      delete (document.documentElement as unknown as Record<string, unknown>)
        .clientWidth
    window.dispatchEvent(new window.Event('resize'))
  }
}

/**
 * Has every view stand in its parent, as a browser lays a page out, which
 * jsdom does not: only then does Reanimated draw what fades out. Returns the
 * undo.
 */
function laidOutInParent(): () => void {
  const proto = window.HTMLElement.prototype
  const old = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
  Object.defineProperty(proto, 'offsetParent', {
    configurable: true,
    get(this: HTMLElement) {
      return this.parentElement
    }
  })
  return () => {
    Object.defineProperty(proto, 'offsetParent', old)
  }
}

/** What the row is laid out with below: the card, the line and the pill. */
const WIDTHS = { card: 360, line: 250, pill: 98 }

/**
 * Where a view stands across its card, from the card's left, as a browser
 * lays out boxes one under another: as wide as the box around it when it
 * stretches, else as wide as what it holds, at the side it is aligned to.
 * What fades out is out of the flow, at its own left and width.
 */
function across(node: HTMLElement): { left: number; width: number } {
  const around = node.parentElement
  if (around == null || around === document.body)
    return { left: 0, width: WIDTHS.card }
  const box = across(around)
  if (node.style.position === 'absolute')
    return {
      left: box.left + parseFloat(node.style.left),
      width: parseFloat(node.style.width)
    }
  const own = window.getComputedStyle(node).alignSelf
  const side =
    own === '' || own === 'auto'
      ? window.getComputedStyle(around).alignItems
      : own
  if (side !== 'flex-end') return box
  const width = widthOf(node)
  return { left: box.left + box.width - width, width }
}
/** How wide what a view holds makes it. */
function widthOf(node: HTMLElement): number {
  if (node.getAttribute('role') === 'alert') return WIDTHS.line
  if (node === message()) return WIDTHS.pill
  return Math.max(
    0,
    ...[...(node.children as HTMLCollectionOf<HTMLElement>)]
      .filter(child => child.style.position !== 'absolute')
      .map(widthOf)
  )
}

/** Lays every view out across its card, which jsdom does not; the undo. */
function laidOutAcross(): () => void {
  const proto = window.HTMLElement.prototype
  const undo = [laidOutInParent()]
  const laidOut = {
    offsetLeft: (node: HTMLElement) =>
      across(node).left -
      (node.parentElement == null ? 0 : across(node.parentElement).left),
    offsetWidth: (node: HTMLElement) => across(node).width
  }
  for (const [name, read] of Object.entries(laidOut)) {
    const old = Object.getOwnPropertyDescriptor(proto, name)!
    Object.defineProperty(proto, name, {
      configurable: true,
      get(this: HTMLElement) {
        return read(this)
      }
    })
    undo.push(() => {
      Object.defineProperty(proto, name, old)
    })
  }
  Object.defineProperty(proto, 'getBoundingClientRect', {
    configurable: true,
    value(this: HTMLElement) {
      const { left, width } = across(this)
      return { left, right: left + width, width, top: 0, bottom: 0, height: 0 }
    }
  })
  undo.push(() => {
    Reflect.deleteProperty(proto, 'getBoundingClientRect')
  })
  return () => {
    for (const putBack of undo) putBack()
  }
}

describe('the person Message hero action', function () {
  withMotion()

  it('waits for the reach and hides people the reader cannot message, or a failed lookup', async function () {
    const lookup = deferred<'direct' | 'proxies' | null>()
    const client = {
      dmReach: async (userId: string) => {
        expect(userId).equals(person.userId)
        return await lookup.promise
      }
    }
    await render(client)
    expect(message()).equals(null)
    await settle(() => {
      lookup.resolve('direct')
    })
    expect(message()).not.equals(null)
    await render({ dmReach: async () => null })
    expect(message()).equals(null)
    await render({
      dmReach: async () => {
        throw new Error('offline')
      }
    })
    expect(message()).equals(null)
  })

  it('draws a role-badge-size pill with a chat icon, named for the person', async function () {
    const undo = windowWidth(1024)
    try {
      await render({ dmReach: async () => 'direct' })
      const button = message()!
      expect(button.getAttribute('aria-label')).equals('Message Mike T')
      expect(button.getAttribute('role')).equals('button')
      expect(button.textContent).contains('Message')
      // The chat glyph comes first, drawn from the icon font.
      const glyph = button.firstElementChild as HTMLElement
      expect(glyph.textContent).equals('chat')
      expect(glyph.style.fontFamily).contains('Material Symbols')
      // A role badge's height ("League admin"), not the tab bar's.
      expect(getComputedStyle(button).height).equals('24px')
    } finally {
      undo()
    }
  })

  it('draws the icon alone on a phone, still named for the person', async function () {
    const undo = windowWidth(390)
    try {
      await render({ dmReach: async () => 'direct' })
      const button = message()!
      expect(button.getAttribute('aria-label')).equals('Message Mike T')
      expect(button.textContent).equals('chat')
      expect(getComputedStyle(button).width).equals('24px')
    } finally {
      undo()
    }
  })

  it('is labelled Message alone for a person it may not name', async function () {
    if (root == null) {
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
    }
    await settle(() => {
      root!.render(
        <ThemeProvider>
          <PersonMessageButton
            row={ROW}
            name=""
            client={
              { dmReach: async () => 'direct' } as unknown as TeamStationClient
            }
            userId={person.userId}
            onOpenChat={() => {}}
          />
        </ThemeProvider>
      )
    })
    expect(message()?.getAttribute('aria-label')).equals('Message')
  })

  it('opens the picker for a player who cannot sign in, and messages whom it chooses', async function () {
    const calls: string[][] = []
    const opened: unknown[] = []
    await render(
      {
        dmReach: async () => 'proxies',
        dmProxies: async () => ({
          player: { userId: person.userId, shortName: 'Mike T' },
          kind: 'guardians' as const,
          why: 'noAccount' as const,
          people: [{ ...person, userId: 'usr_guardian', shortName: 'Gwen G' }]
        }),
        createDm: async ids => {
          calls.push(ids)
          return conversation
        }
      },
      chat => {
        opened.push(chat)
      }
    )
    await settle(() => {
      message()!.click()
    })
    expect(words()).contains("Mike T doesn't have an account")
    await settle(() => {
      document
        .querySelector<HTMLElement>('[data-testid="dm-proxy-usr_guardian"]')!
        .click()
    })
    expect(calls).deep.equals([['usr_guardian']])
    expect(opened).length(1)
    // It fades out as it was.
    expect(words()).contains('Gwen G')
    await modalFadeEnds()
    expect(document.querySelector('[data-testid="dm-proxy-picker"]')).equals(
      null
    )
  })

  it('closes the picker on Cancel and messages nobody', async function () {
    let made = 0
    await render(
      {
        dmReach: async () => 'proxies',
        dmProxies: async () => ({
          player: { userId: person.userId, shortName: 'Mike T' },
          kind: 'coaches' as const,
          why: 'noAccount' as const,
          people: [{ ...person, userId: 'usr_coach', shortName: 'Cory C' }]
        }),
        createDm: async () => {
          made++
          return conversation
        }
      },
      undefined
    )
    await settle(() => {
      message()!.click()
    })
    expect(words()).contains('Choose a coach to message')
    await settle(() => {
      document
        .querySelector<HTMLElement>('[data-testid="dm-proxy-cancel"]')!
        .click()
    })
    expect(words()).contains('Choose a coach to message')
    await modalFadeEnds()
    expect(document.querySelector('[data-testid="dm-proxy-picker"]')).equals(
      null
    )
    expect(made).equals(0)
  })

  it('opens the exact conversation and prevents duplicates while creation and navigation finish', async function () {
    const created = deferred<ChatConversation>()
    const navigated = deferred<undefined>()
    const calls: string[][] = []
    const opened: unknown[] = []
    await render(
      {
        dmReach: async () => 'direct',
        createDm: async ids => {
          calls.push(ids)
          return await created.promise
        }
      },
      async chat => {
        opened.push(chat)
        await navigated.promise
      }
    )
    await settle(() => {
      message()!.click()
      message()!.click()
    })
    expect(calls).deep.equals([[person.userId]])
    await settle(() => {
      created.resolve(conversation)
    })
    expect(opened).deep.equals([
      { id: conversation.id, title: conversation.title }
    ])
    await settle(() => {
      message()!.click()
    })
    expect(calls).length(1)
    await settle(() => {
      navigated.resolve(undefined)
    })
    expect(message()!.getAttribute('aria-disabled')).not.equals('true')
  })

  it('keeps failed creation retryable, including malformed adult requirements', async function () {
    const failures = [
      new Error('offline'),
      new HttpError('forbidden', 'Include an adult', {
        reason: 'adultRequired',
        playerIds: []
      }),
      new HttpError('forbidden', 'Include an adult', {
        reason: 'adultRequired',
        playerIds: [4]
      })
    ]
    let calls = 0
    let opened = false
    await render(
      {
        dmReach: async () => 'direct',
        createDm: async () => {
          if (calls < failures.length) throw failures[calls++]
          return { ...conversation, title: null }
        }
      },
      chat => {
        expect(chat.title).equals('')
        opened = true
      }
    )
    for (const ignored of failures) {
      expect(ignored).not.equals(undefined)
      await settle(() => {
        message()!.click()
      })
      expect(document.querySelector('[role="alert"]')).not.equals(null)
      expect(message()!.getAttribute('aria-disabled')).not.equals('true')
    }
    await settle(() => {
      message()!.click()
    })
    expect(opened).equals(true)
    expect(document.querySelector('[role="alert"]')).equals(null)
  })

  it('ignores old eligibility and creation after changing people or leaving', async function () {
    const lookup = deferred<'direct' | 'proxies' | null>()
    await render({ dmReach: async () => await lookup.promise })
    await render({ dmReach: async () => null }, undefined, 'usr_other')
    await settle(() => {
      lookup.resolve('direct')
    })
    expect(message()).equals(null)
    for (const reject of [false, true]) {
      const created = deferred<ChatConversation>()
      let opened = false
      await render(
        {
          dmReach: async () => 'direct',
          createDm: async () => await created.promise
        },
        () => {
          opened = true
        }
      )
      await settle(() => {
        message()!.click()
      })
      await settle(() => root?.unmount())
      root = undefined
      await settle(() => {
        if (reject) created.reject(new Error('offline'))
        else created.resolve(conversation)
      })
      expect(opened).equals(false)
    }
  })

  it('lets the user include a required adult or cancel the choice', async function () {
    const calls: string[][] = []
    let opened = false
    let adultFailure = true
    await render(
      {
        dmReach: async () => 'direct',
        createDm: async ids => {
          calls.push(ids)
          if (ids.length === 1)
            throw new HttpError('forbidden', 'Include an adult', {
              reason: 'adultRequired',
              playerIds: [person.userId]
            })
          if (adultFailure) {
            adultFailure = false
            throw new Error('offline')
          }
          return conversation
        },
        includedAdults: async () => [
          { userId: 'usr_adult', shortName: 'Aaron J', label: 'Guardian' }
        ]
      },
      () => {
        opened = true
      }
    )
    const clickText = (text: string): void => {
      const target = [
        ...document.querySelectorAll<HTMLElement>('[role="button"]')
      ].find(node => node.textContent === text)
      expect(target, text).not.equals(undefined)
      target!.click()
    }
    await settle(() => {
      message()!.click()
    })
    await settle()
    expect(words()).contains('Aaron J')
    await settle(() => {
      clickText('Cancel')
    })
    // It fades out with the adults it had.
    expect(words()).contains('Aaron J')
    await modalFadeEnds()
    expect(words()).not.contains('Aaron J')
    await settle(() => {
      message()!.click()
    })
    await settle()
    await settle(() => {
      clickText('Aaron JGuardian')
    })
    await settle(() => {
      clickText('Start with them')
    })
    expect(opened).equals(false)
    expect(words()).contains('Aaron J')
    await modalFadeEnds()
    expect(words()).not.contains('Aaron J')
    expect(document.querySelector('[role="alert"]')).not.equals(null)
    await settle(() => {
      message()!.click()
    })
    await settle()
    await settle(() => {
      clickText('Aaron JGuardian')
    })
    await settle(() => {
      clickText('Start with them')
    })
    expect(calls.at(-1)).deep.equals([person.userId, 'usr_adult'])
    expect(opened).equals(true)
  })

  it('starts each opening of either sheet with none of the last one’s search or pick', async function () {
    let asked = 0
    const calls: string[][] = []
    await render({
      dmReach: async () => 'direct',
      createDm: async ids => {
        calls.push(ids)
        throw new HttpError('forbidden', 'Include an adult', {
          reason: 'adultRequired',
          playerIds: [person.userId]
        })
      },
      includedAdults: async () => {
        asked++
        return [
          { userId: 'usr_adult', shortName: 'Aaron J', label: 'Guardian' }
        ]
      }
    })
    const button = (label: string): HTMLElement =>
      [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
        node => node.textContent === label
      )!
    expect(asked).equals(0)
    await settle(() => {
      message()!.click()
    })
    await settle()
    await settle(() => {
      button('Aaron JGuardian').click()
    })
    expect(button('Start with them').getAttribute('aria-disabled')).not.equals(
      'true'
    )
    await settle(() => {
      button('Cancel').click()
    })
    // Pressed again while the sheet fades.
    await settle(() => {
      message()!.click()
    })
    await settle()
    expect(asked).equals(2)
    expect(button('Start with them').getAttribute('aria-disabled')).equals(
      'true'
    )
    expect(calls).length(2)
  })

  describe('in a row of its card’s own', function () {
    afterEach(async () => {
      await preferMotion(false)
    })
    const drawn: Array<MessageRow | undefined> = []
    async function renderRow(
      client: Partial<TeamStationClient>,
      shown?: MessageRow,
      row = ROW
    ): Promise<void> {
      if (root == null) {
        drawn.length = 0
        const host = document.createElement('div')
        document.body.appendChild(host)
        root = createRoot(host)
      }
      await settle(() => {
        root!.render(
          <ThemeProvider>
            <PersonMessageButton
              row={row}
              name="Mike T"
              client={client as TeamStationClient}
              userId={person.userId}
              onOpenChat={() => {}}
              shown={shown}
              onDrawn={is => {
                drawn.push(is)
              }}
            />
          </ThemeProvider>
        )
      })
    }
    const rows = (): Array<{
      shown?: boolean
      resizes?: boolean
      gapBefore?: number
    }> => propsAbove(message()!, Reveal)

    it('grows in as its read answers, with its gap, its card told nothing', async function () {
      await preferMotion(false)
      const lookup = deferred<'direct' | null>()
      let reads = 0
      const client = {
        dmReach: async () => {
          reads++
          return await lookup.promise
        }
      }
      await renderRow(client)
      expect(message()).equals(null)
      expect(drawn).deep.equals([undefined])
      await settle(() => {
        lookup.resolve('direct')
      })
      expect(rows()).length(1)
      expect(rows()[0]).includes({ shown: true, resizes: true, gapBefore: 12 })
      expect(drawn).deep.equals([undefined])
      expect(reads).equals(1)
    })

    /** A failed DM's line, and the box it fades in. */
    const alert = (): HTMLElement | null =>
      document.querySelector('[role="alert"]')
    /** The fade in of the line's own box, inside the button's copy. */
    const lineFade = (): unknown =>
      propsAbove<{ entering?: unknown }>(alert()!, Animated.View)[0].entering
    const lineBox = (): { shown?: boolean; still?: boolean } =>
      propsAbove<{ shown?: boolean; still?: boolean }>(alert()!, Reveal)[0]
    const fails = {
      dmReach: async () => 'direct' as const,
      createDm: async () => {
        throw new Error('offline')
      }
    }

    it('eases its height as its failure line fades in, inside the row', async function () {
      await preferMotion(false)
      await renderRow(fails)
      await settle(() => {
        message()!.click()
      })
      // The line only fades: the row around it, not the line, eases.
      expect(lineBox()).includes({ still: true, shown: true })
      const [, row] = propsAbove<object>(alert()!, Reveal)
      expect(row).includes({ resizes: true })
      expect(lineFade()).equals(FADE_IN)
      // In the size and face of the app's other error lines.
      expect(faceOf(alert()!)).deep.equals(ERROR_FACE)
    })

    it('fades the line out with the next press, out of the row’s flow', async function () {
      await preferMotion(false)
      const again = deferred<ChatConversation>()
      let calls = 0
      await renderRow({
        dmReach: async () => 'direct',
        createDm: async () => {
          if (calls++ === 0) throw new Error('offline')
          return await again.promise
        }
      })
      await settle(() => {
        message()!.click()
      })
      const words = alert()!.textContent
      const putBack = laidOutInParent()
      try {
        await settle(() => {
          message()!.click()
        })
      } finally {
        putBack()
      }
      // The line itself has gone from the row, which closes over it, and the
      // web's own copy of it, never played out here, fades over the page.
      const copy = alert()!.parentElement!.parentElement!
      expect(alert()!.textContent).equals(words)
      expect(copy.style.position).equals('absolute')
      expect(copy.style.animationName).equals('FadeOut')
      expect(message()!.parentElement!.contains(copy)).equals(true)
      copy.remove()
    })

    it('keeps the line and the button where they stood across the card as the line goes', async function () {
      await preferMotion(false)
      const again = deferred<ChatConversation>()
      let calls = 0
      const putBack = laidOutAcross()
      try {
        const client: Partial<TeamStationClient> = {
          dmReach: async () => 'direct',
          createDm: async () => {
            if (calls++ === 0) throw new Error('offline')
            return await again.promise
          }
        }
        // In a row its card would have only as wide as what it holds.
        const style = { ...ROW.style, alignSelf: 'flex-end' }
        await renderRow(client, undefined, { ...ROW, style })
        const pill = { left: WIDTHS.card - WIDTHS.pill, width: WIDTHS.pill }
        expect(across(message()!)).deep.equals(pill)
        await settle(() => {
          message()!.click()
        })
        // Each place the line, or the copy of it that fades out, is drawn at.
        const lineAt = (): string =>
          alert() == null ? 'gone' : String(across(alert()!).left)
        const stood = String(WIDTHS.card - WIDTHS.line)
        expect(lineAt()).equals(stood)
        const seen = statesSeen(document.body, () =>
          [lineAt(), across(message()!).left].join()
        )
        await settle(() => {
          message()!.click()
        })
        const copy = alert()!.parentElement!.parentElement!
        expect(copy.style.animationName).equals('FadeOut')
        expect(lineAt()).equals(stood)
        expect(across(message()!)).deep.equals(pill)
        expect(seen).deep.equals([])
        copy.remove()
      } finally {
        putBack()
      }
    })

    it('has the line stand with its card, faded out meanwhile, with Reduce Motion on', async function () {
      await preferMotion(true)
      await renderRow(fails)
      await settle(() => {
        message()!.click()
      })
      expect(lineBox()).includes({ shown: true })
      expect(lineFade()).equals(undefined)
    })

    it('waits for its card with Reduce Motion on, then stands there at once', async function () {
      await preferMotion(true)
      const client = { dmReach: async () => 'direct' as const }
      await renderRow(client, 'none')
      expect(message()).equals(null)
      expect(drawn.at(-1)).equals('button')
      await renderRow(client, 'button')
      expect(message()).not.equals(null)
      expect(rows()[0].shown).equals(true)
    })

    it('tells its card what it has only while Reduce Motion is on', async function () {
      await preferMotion(false)
      const listeners: Array<(reduced: boolean) => void> = []
      AccessibilityInfo.addEventListener = ((
        _name: string,
        listener: (reduced: boolean) => void
      ) => {
        listeners.push(listener)
        return { remove: () => undefined }
      }) as typeof AccessibilityInfo.addEventListener
      const change = async (reduced: boolean): Promise<void> => {
        await settle(() => {
          for (const listener of listeners) listener(reduced)
        })
      }
      await renderRow({ dmReach: async () => 'direct' })
      expect(message()).not.equals(null)
      expect(drawn).deep.equals([undefined])
      await change(true)
      expect(drawn).deep.equals([undefined, 'button'])
      await change(false)
      expect(drawn).deep.equals([undefined, 'button', undefined])
      expect(message()).not.equals(null)
    })

    it('goes on drawing what its card shows once it has nothing, doing nothing', async function () {
      await preferMotion(true)
      let made = 0
      const createDm = async (): Promise<ChatConversation> => {
        made++
        return conversation
      }
      await renderRow({ dmReach: async () => 'direct', createDm }, 'button')
      const button = message()!
      await renderRow({ dmReach: async () => null, createDm }, 'button')
      expect(drawn.at(-1)).equals('none')
      expect(message()).equals(button)
      expect(button.style.opacity).equals('')
      await settle(() => {
        button.click()
      })
      expect(made).equals(0)
      await renderRow({ dmReach: async () => null, createDm }, 'none')
      expect(message()).equals(null)
    })
  })

  for (const blocked of [false, true])
    it(`draws Message ${blocked ? 'under 13 and makes no DM past the notice' : 'before the age sheet and makes no DM until it is agreed to'}`, async () => {
      const host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      const record = chatAgeRecord()
      const made: string[][] = []
      const opened: string[] = []
      const client = {
        dmReach: async () => 'direct',
        createDm: async (ids: string[]) => {
          made.push(ids)
          return conversation
        }
      } as unknown as TeamStationClient
      await settle(() => {
        root!.render(
          <ThemeProvider>
            <TestChatAge access={blocked ? 'blocked' : 'ask'} record={record}>
              <PersonMessageButton
                row={ROW}
                name="Mike T"
                client={client}
                userId={person.userId}
                onOpenChat={chat => {
                  opened.push(chat.id)
                }}
              />
            </TestChatAge>
          </ThemeProvider>
        )
      })
      expect(message()).not.equals(null)
      await settle(() => {
        message()!.click()
      })
      expect(sheet()).not.equals(null)
      if (blocked) {
        expect(words()).includes('Chat Is for Ages 13 and Up')
        expect(agree()).equals(null)
        await settle(() => {
          ok()!.click()
        })
        expect(sheet()).equals(null)
        expect(made).deep.equals([])
        return
      }
      expect(words()).includes('Your Age')
      await settle(() => {
        decline()!.click()
      })
      expect(sheet()).equals(null)
      expect(made).deep.equals([])
      expect(record.answers).deep.equals([])
      // Asked again on the next press.
      await settle(() => {
        message()!.click()
      })
      expect(sheet()).not.equals(null)
      await settle(() => {
        agree()!.click()
      })
      expect(record.answers).deep.equals([{ adult: true }])
      expect(sheet()).equals(null)
      expect(made).deep.equals([[person.userId]])
      expect(opened).deep.equals(['cnv_direct'])
      // Agreed once: the next press goes straight to the DM.
      await settle(() => {
        message()!.click()
      })
      expect(sheet()).equals(null)
      expect(made.length).equals(2)
    })

  for (const settled of ['allowed', 'ask'] as const)
    it(`holds a press made while the age answer is pending, then acts when it is ${settled}`, async () => {
      const host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      const made: string[][] = []
      const client = {
        dmReach: async () => 'direct',
        createDm: async (ids: string[]) => {
          made.push(ids)
          return conversation
        }
      } as unknown as TeamStationClient
      const page = (
        access: 'pending' | 'allowed' | 'ask'
      ): React.ReactElement => (
        <ThemeProvider>
          <TestChatAge access={access}>
            <PersonMessageButton
              row={ROW}
              name="Mike T"
              client={client}
              userId={person.userId}
              onOpenChat={() => undefined}
            />
          </TestChatAge>
        </ThemeProvider>
      )
      await settle(() => {
        root!.render(page('pending'))
      })
      await settle(() => {
        message()!.click()
      })
      expect(sheet()).equals(null)
      expect(made).deep.equals([])
      expect(message()!.getAttribute('aria-disabled')).equals('true')
      await settle(() => {
        root!.render(page(settled))
      })
      if (settled === 'allowed') {
        expect(made).deep.equals([[person.userId]])
        expect(sheet()).equals(null)
      } else {
        expect(made).deep.equals([])
        expect(sheet()).not.equals(null)
        // Closed, so the shared teardown finds no sheet to take down.
        await settle(() => {
          decline()!.click()
        })
        expect(sheet()).equals(null)
      }
    })

  for (const settled of ['allowed', 'ask'] as const)
    it(`drops a press held while pending once its screen is covered, doing nothing when it is ${settled}`, async () => {
      const host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      const made: string[][] = []
      const client = {
        dmReach: async () => 'direct',
        createDm: async (ids: string[]) => {
          made.push(ids)
          return conversation
        }
      } as unknown as TeamStationClient
      const page = (
        access: 'pending' | 'allowed' | 'ask',
        shown: boolean
      ): React.ReactElement => (
        <ThemeProvider>
          <TestChatAge access={access}>
            <SceneShownProvider value={shown}>
              <PersonMessageButton
                row={ROW}
                name="Mike T"
                client={client}
                userId={person.userId}
                onOpenChat={() => undefined}
              />
            </SceneShownProvider>
          </TestChatAge>
        </ThemeProvider>
      )
      await settle(() => {
        root!.render(page('pending', true))
      })
      await settle(() => {
        message()!.click()
      })
      // A frame pushed over the person page while the answer is pending.
      await settle(() => {
        root!.render(page('pending', false))
      })
      await settle(() => {
        root!.render(page(settled, false))
      })
      await settle(() => {
        root!.render(page(settled, true))
      })
      expect(made).deep.equals([])
      expect(sheet()).equals(null)
      expect(message()!.getAttribute('aria-disabled')).not.equals('true')
    })

  describe('for somebody with no age on file', function () {
    const draw = async (
      client: TeamStationClient,
      userId: string,
      record = chatAgeRecord(),
      opened: string[] = []
    ): Promise<void> => {
      const host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      await settle(() => {
        root!.render(
          <ThemeProvider>
            <TestChatAge access="ask" userId="usr_viewer" record={record}>
              <PersonMessageButton
                row={ROW}
                name="Mike T"
                client={client}
                userId={userId}
                onOpenChat={chat => {
                  opened.push(chat.id)
                }}
              />
            </TestChatAge>
          </ThemeProvider>
        )
      })
    }

    it('reads no reach until an answer, then opens the DM', async () => {
      const lookups: string[] = []
      const made: string[][] = []
      const opened: string[] = []
      const client = {
        dmReach: async (userId: string) => {
          lookups.push(userId)
          return 'direct'
        },
        createDm: async (ids: string[]) => {
          made.push(ids)
          return conversation
        }
      } as unknown as TeamStationClient
      await draw(client, person.userId, chatAgeRecord(), opened)
      expect(message()).not.equals(null)
      expect(lookups).deep.equals([])
      await settle(() => {
        message()!.click()
      })
      await settle(() => {
        agree()!.click()
      })
      expect(lookups).includes(person.userId)
      expect(made).deep.equals([[person.userId]])
      expect(opened).deep.equals(['cnv_direct'])
    })

    for (const reduced of [false, true])
      it(`${reduced ? 'stands at once, with its card,' : 'grows in from nothing'} on a card already on show, with Reduce Motion ${reduced ? 'on' : 'off'}`, async () => {
        await preferMotion(reduced)
        try {
          const client = {} as unknown as TeamStationClient
          await draw(client, person.userId)
          // Nothing is laid out here, so a box that grows waits, closed.
          let closed = false
          for (let at = message(); at != null; at = at.parentElement)
            if (at.style.height === '0px') closed = true
          expect(closed).equals(!reduced)
        } finally {
          await preferMotion(false)
        }
      })

    it('draws nothing on their own page', async () => {
      const client = {
        dmReach: async () => 'direct'
      } as unknown as TeamStationClient
      await draw(client, 'usr_viewer')
      expect(message()).equals(null)
    })

    it('says so after an answer when this person is nobody they may message', async () => {
      const made: string[][] = []
      const client = {
        dmReach: async () => null,
        createDm: async (ids: string[]) => {
          made.push(ids)
          return conversation
        }
      } as unknown as TeamStationClient
      await draw(client, person.userId)
      await settle(() => {
        message()!.click()
      })
      await settle(() => {
        agree()!.click()
      })
      expect(made).deep.equals([])
      expect(message()).equals(null)
      expect(words()).includes('You can’t message this person.')
      const line = document.querySelector('[role="alert"]')!
      expect(faceOf(line)).deep.equals(ERROR_FACE)
    })
  })

  describe('from the age answer until the reach is read', function () {
    afterEach(async () => {
      await preferMotion(false)
    })
    const refusal = (): Element | null =>
      [...document.querySelectorAll('[role="alert"]')].find(
        node => node.textContent === 'You can’t message this person.'
      ) ?? null
    /** Whether what a view stands in, up to its row, is still on show. */
    const stands = (node: Element | null): boolean =>
      node != null &&
      propsAbove<{ shown?: boolean }>(node, Reveal).every(
        box => box.shown !== false
      )
    const shows = (): string =>
      stands(refusal()) ? 'refusal' : stands(message()) ? 'button' : 'none'

    /**
     * The button for somebody with no age on file, its reaches answered one
     * after another by the test, and every state its row goes through.
     */
    async function ask(age: { viewer?: string; user?: string } = {}): Promise<{
      made: string[][]
      seen: string[]
      told: Array<MessageRow | undefined>
      reaches: Array<ReturnType<typeof deferred<MessageReach | null>>>
      /** Draws again with another access, person or scene on top. */
      page: (
        access: 'ask' | 'allowed' | 'blocked' | 'pending',
        user?: string,
        shown?: boolean
      ) => Promise<void>
    }> {
      const made: string[][] = []
      const told: Array<MessageRow | undefined> = []
      const reaches: Array<ReturnType<typeof deferred<MessageReach | null>>> =
        []
      const client = {
        dmReach: async () => {
          const next = deferred<MessageReach | null>()
          reaches.push(next)
          return await next.promise
        },
        dmProxies: async () => ({
          player: { userId: person.userId, shortName: 'Mike T' },
          kind: 'guardians' as const,
          why: 'noAccount' as const,
          people: [{ ...person, userId: 'usr_guardian', shortName: 'Gwen G' }]
        }),
        createDm: async (ids: string[]) => {
          made.push(ids)
          return conversation
        }
      } as unknown as TeamStationClient
      const host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      const page = async (
        access: 'ask' | 'allowed' | 'blocked' | 'pending',
        user = age.user ?? person.userId,
        shown = true
      ): Promise<void> => {
        await settle(() => {
          root!.render(
            <ThemeProvider>
              <TestChatAge access={access} userId={age.viewer ?? 'usr_viewer'}>
                <SceneShownProvider value={shown}>
                  <PersonMessageButton
                    row={ROW}
                    name="Mike T"
                    client={client}
                    userId={user}
                    onOpenChat={() => undefined}
                    onDrawn={is => {
                      told.push(is)
                    }}
                  />
                </SceneShownProvider>
              </TestChatAge>
            </ThemeProvider>
          )
        })
      }
      await page('ask')
      return { made, told, reaches, page, seen: statesSeen(host, shows) }
    }
    const pressAndAnswer = async (): Promise<void> => {
      await settle(() => {
        message()!.click()
      })
      await settle(() => {
        agree()!.click()
      })
      expect(sheet()).equals(null)
    }

    for (const reduced of [false, true]) {
      const how = reduced ? ', with Reduce Motion on' : ''
      it(`keeps the button where it stood, then starts the one DM${how}`, async () => {
        await preferMotion(reduced)
        const { made, seen, told, reaches } = await ask()
        const button = message()!
        await pressAndAnswer()
        expect(message()).equals(button)
        expect(button.getAttribute('aria-disabled')).equals('true')
        // Neither press starts a DM of its own.
        await settle(() => {
          button.click()
          button.click()
        })
        expect(made).deep.equals([])
        expect(reaches).length(1)
        await settle(() => {
          reaches[0].resolve('direct')
        })
        expect(made).deep.equals([[person.userId]])
        expect(message()).equals(button)
        expect(button.getAttribute('aria-disabled')).not.equals('true')
        expect(seen).deep.equals([])
        expect(told).deep.equals(reduced ? ['button'] : [undefined])
      })

      it(`opens the picker over the button that stood${how}`, async () => {
        await preferMotion(reduced)
        const { made, seen, reaches } = await ask()
        const button = message()!
        await pressAndAnswer()
        await settle(() => {
          reaches[0].resolve('proxies')
        })
        // With Reduce Motion on the sheet's own words fade before the list.
        for (let tries = 0; tries < 50 && !words().includes('Gwen G'); tries++)
          await settle()
        expect(words()).contains('Gwen G')
        expect(message()).equals(button)
        expect(seen).deep.equals([])
        expect(made).deep.equals([])
      })

      it(`has the button give way to the refusal, the row never closing${how}`, async () => {
        await preferMotion(reduced)
        const { made, seen, told, reaches } = await ask()
        await pressAndAnswer()
        await settle(() => {
          reaches[0].resolve(null)
        })
        expect(shows()).equals('refusal')
        expect(message()).equals(null)
        expect(seen).deep.equals(['refusal'])
        expect(told).deep.equals(reduced ? ['button', 'refusal'] : [undefined])
        expect(made).deep.equals([])
        // It fades in where the button stood, or stands with its faded card.
        expect(motionAbove(refusal()!).props.entering).equals(
          reduced ? undefined : FADE_IN
        )
      })

      it(`takes the button away once the reach cannot be read${how}`, async () => {
        await preferMotion(reduced)
        const { made, seen, told, reaches } = await ask()
        await pressAndAnswer()
        await settle(() => {
          reaches[0].reject(new Error('offline'))
        })
        // Read once more, as chat is open; the button waits for that too.
        expect(reaches).length(2)
        expect(seen).deep.equals([])
        await settle(() => {
          reaches[1].reject(new Error('offline'))
        })
        expect(shows()).equals('none')
        expect(told).deep.equals(reduced ? ['button', 'none'] : [undefined])
        expect(made).deep.equals([])
      })
    }

    it('acts on the second read when the first fails', async () => {
      const { made, seen, reaches } = await ask()
      await pressAndAnswer()
      await settle(() => {
        reaches[0].reject(new Error('offline'))
      })
      await settle(() => {
        reaches[1].resolve('direct')
      })
      expect(made).deep.equals([[person.userId]])
      expect(seen).deep.equals([])
    })

    it('waits with a press made after an age given elsewhere, for one DM', async () => {
      const { made, seen, reaches, page } = await ask()
      await page('allowed')
      const button = message()!
      expect(button.getAttribute('aria-disabled')).not.equals('true')
      await settle(() => {
        button.click()
      })
      await settle(() => {
        button.click()
      })
      expect(made).deep.equals([])
      await settle(() => {
        reaches[0].resolve('direct')
      })
      expect(made).deep.equals([[person.userId]])
      expect(seen).deep.equals([])
    })

    it('goes without a word when nobody pressed and there is no messaging them', async () => {
      await preferMotion(true)
      const { told, reaches, page } = await ask()
      await page('allowed')
      await settle(() => {
        reaches[0].resolve(null)
      })
      expect(shows()).equals('none')
      expect(told).deep.equals(['button', 'none'])
    })

    it('goes when the answer is under 13 and the reach is refused', async () => {
      const { seen, reaches, page } = await ask()
      await page('blocked')
      expect(seen).deep.equals([])
      await settle(() => {
        reaches[0].reject(new Error('underage'))
      })
      expect(shows()).equals('none')
      expect(reaches).length(1)
    })

    it('stays through an age that is saved after the first read is refused', async () => {
      const { made, seen, reaches, page } = await ask()
      await page('pending')
      await settle(() => {
        reaches[0].reject(new Error('ageRequired'))
      })
      await settle(() => {
        message()!.click()
      })
      await page('allowed')
      await settle(() => {
        reaches[1].resolve('direct')
      })
      expect(made).deep.equals([[person.userId]])
      expect(seen).deep.equals([])
    })

    it('holds no button, and no press, for another person', async () => {
      const { made, reaches, page } = await ask()
      await pressAndAnswer()
      await page('allowed', 'usr_other')
      expect(shows()).equals('none')
      await settle(() => {
        for (const read of reaches) read.resolve('direct')
      })
      expect(shows()).equals('button')
      expect(made).deep.equals([])
    })

    it('draws nothing on the viewer’s own page, before an answer or after', async () => {
      await preferMotion(true)
      const { told, page } = await ask({ user: 'usr_viewer' })
      await page('allowed')
      expect(message()).equals(null)
      expect(told).deep.equals(['none'])
    })

    it('drops the press once its page is covered', async () => {
      const { made, reaches, page } = await ask()
      await pressAndAnswer()
      await page('ask', undefined, false)
      await settle(() => {
        reaches[0].resolve('direct')
      })
      await page('ask')
      expect(made).deep.equals([])
      expect(shows()).equals('button')
      expect(message()!.getAttribute('aria-disabled')).not.equals('true')
    })
  })

  it('reads the reach again once chat is allowed, after a refusal while the age was pending', async () => {
    const lookups: string[] = []
    let ageOnFile = false
    const client = {
      dmReach: async (userId: string) => {
        lookups.push(userId)
        // The server refuses a reach until the viewer's age is on file.
        if (!ageOnFile) throw new Error('ageRequired')
        return 'direct'
      }
    } as unknown as TeamStationClient
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const page = (access: 'pending' | 'allowed'): React.ReactElement => (
      <ThemeProvider>
        <TestChatAge access={access} userId="usr_viewer">
          <PersonMessageButton
            row={ROW}
            name="Mike T"
            client={client}
            userId={person.userId}
            onOpenChat={() => undefined}
          />
        </TestChatAge>
      </ThemeProvider>
    )
    await settle(() => {
      root!.render(page('pending'))
    })
    expect(lookups).deep.equals([person.userId])
    expect(message()).equals(null)
    // An iPhone's age reaches the server: the reach is read again, and the
    // pill shows.
    ageOnFile = true
    await settle(() => {
      root!.render(page('allowed'))
    })
    expect(lookups).deep.equals([person.userId, person.userId])
    expect(message()).not.equals(null)
  })

  it('withdraws its sheet when the button goes', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const client = {
      dmReach: async () => 'direct'
    } as unknown as TeamStationClient
    const page = (shown: boolean): React.ReactElement => (
      <ThemeProvider>
        <TestChatAge access="ask">
          {shown && (
            <PersonMessageButton
              row={ROW}
              name="Mike T"
              client={client}
              userId={person.userId}
              onOpenChat={() => undefined}
            />
          )}
        </TestChatAge>
      </ThemeProvider>
    )
    await settle(() => {
      root!.render(page(true))
    })
    await settle(() => {
      message()!.click()
    })
    expect(sheet()).not.equals(null)
    await settle(() => {
      root!.render(page(false))
    })
    expect(sheet()).equals(null)
  })
})
