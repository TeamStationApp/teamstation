import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { HttpError } from '../../common/errors'
import { onSteadyClock } from '../../test/steadyClock'
import { fakeWindowSize } from '../../test/windowSize'
import { lstrings } from '../locales/strings'
import { ThemeProvider } from '../theme/ThemeContext'
import { settleChatMessageActions } from './chatViews.test.helpers'
import {
  type ConversationFiles,
  ConversationScreen
} from './ConversationScreen'
import type { ConversationView } from './engine/engine'
import {
  type DeleteFixture,
  deleteFixture,
  me
} from './engine/optimisticDelete.test.helpers'

/**
 * D9: the conversation screen over a real chat engine whose post is held:
 * an own Delete shows the message removed before the server answers, and a
 * failed one brings it back with the send failure line.
 */
let root: Root | undefined
let restore: Array<() => void> = []

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  for (const undo of restore.reverse()) undo()
  restore = []
})

const delay = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

const text = (): string => document.body.textContent ?? ''

async function settle(ms = 30): Promise<void> {
  await act(async () => {
    await delay(ms)
  })
}

async function until(what: string, check: () => boolean): Promise<void> {
  for (let i = 0; i < 150; i++) {
    if (check()) return
    await settle(20)
  }
  throw new Error(`Timed out waiting for ${what}: ${text().slice(0, 400)}`)
}

function button(label: string): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
    node =>
      (node.getAttribute('aria-label') ?? '') === label ||
      (node.getAttribute('aria-label') == null &&
        (node.textContent ?? '').endsWith(label))
  )
}

async function press(label: string): Promise<void> {
  const found = button(label)
  expect(found, label).not.equals(undefined)
  await act(async () => {
    found!.click()
    await delay(20)
  })
  await settleChatMessageActions()
}

/** Holds the mouse on the words until the long press fires. */
async function longPress(words: string): Promise<void> {
  const node = [...document.querySelectorAll<HTMLElement>('div')].find(
    candidate =>
      candidate.textContent === words && candidate.children.length === 0
  )
  expect(node, words).not.equals(undefined)
  const menu = (): boolean =>
    [...document.querySelectorAll('[aria-label]')].some(found =>
      (found.getAttribute('aria-label') ?? '').startsWith('Message from ')
    )
  for (let attempt = 0; attempt < 3 && !menu(); attempt++) {
    await act(async () => {
      for (const type of ['mousedown', 'mouseup']) {
        node!.dispatchEvent(
          new document.defaultView!.MouseEvent(type, {
            bubbles: true,
            button: 0,
            buttons: type === 'mousedown' ? 1 : 0
          })
        )
        if (type === 'mousedown') await delay(600)
      }
      await delay(20)
    })
  }
  await settleChatMessageActions()
}

const files: ConversationFiles = {
  PICK_SOURCES: ['photos', 'files'],
  pickFiles: async () => [],
  bytesUri: async () => 'blob:unused',
  releaseUri: async () => {},
  saveFile: async () => {}
}

/**
 * The fixture's engine, as far as the screen needs it without a server: it
 * opens to the seeded chat, which this device may post in.
 */
async function screen(): Promise<DeleteFixture> {
  const f = await deleteFixture()
  const engine = f.engine
  const read = engine.view.bind(engine)
  engine.view = (id: string): ConversationView | undefined => {
    const found = read(id)
    return found == null ? undefined : { ...found, composer: 'enabled' }
  }
  engine.open = async (id: string) => engine.view(id)!
  engine.close = () => {}
  engine.markRead = async () => false
  engine.typing = () => true
  engine.loadEarlier = async (id: string) => engine.view(id)!
  restore.push(fakeWindowSize(), () => {
    engine.stop()
  })
  const matchMedia = Object.getOwnPropertyDescriptor(globalThis, 'matchMedia')
  Object.defineProperty(globalThis, 'matchMedia', {
    configurable: true,
    value: () => ({
      matches: false,
      addListener: () => {},
      removeListener: () => {}
    })
  })
  restore.push(() => {
    if (matchMedia == null)
      delete (globalThis as { matchMedia?: unknown }).matchMedia
    else Object.defineProperty(globalThis, 'matchMedia', matchMedia)
  })
  const host = document.createElement('div')
  document.body.appendChild(host)
  restore.push(() => {
    host.remove()
  })
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <ConversationScreen
          engine={engine}
          userId={me}
          conversationId="cnv_1"
          onMembers={() => {}}
          files={files}
          paneHeader
          swipe={false}
        />
      </ThemeProvider>
    )
    await delay(20)
  })
  await until('the chat', () => text().includes('my second words'))
  return f
}

async function confirmDelete(words: string): Promise<void> {
  await longPress(words)
  await press('Delete')
  expect(text()).contains('This message will be removed for everyone.')
  await press('Delete')
}

describe('optimistic own delete on the conversation screen', function () {
  // D10 reads the spotlight's exit part-way.
  onSteadyClock()

  it('D9: shows an own message deleted before the server answers, and brings back one that failed', async function () {
    const f = await screen()
    await confirmDelete('my second words')
    await until(
      'the message removed',
      () => !text().includes('my second words')
    )
    expect(text()).contains(lstrings.chat_removed_author)
    expect(f.posts).has.length(1)
    f.land(f.posts[0])
    await act(async () => {
      f.posts[0].result.resolve(undefined)
      await delay(20)
    })
    expect(text()).not.contains('my second words')
    expect(text()).not.contains(lstrings.chat_send_failed)

    await confirmDelete('my first words, edited')
    await until(
      'the second message removed',
      () => !text().includes('my first words, edited')
    )
    expect(f.posts).has.length(2)
    await act(async () => {
      f.posts[1].result.reject(new HttpError('internal', 'Server error'))
      await delay(20)
    })
    await until('the message back', () =>
      text().includes('my first words, edited')
    )
    expect(text()).contains(lstrings.chat_send_failed)
  })

  it('D10: an own Delete closes the spotlight by its exit, with the message as it was opened', async function () {
    const f = await screen()
    await longPress('my second words')
    await press('Delete')
    const spotlight = (): HTMLElement | null =>
      document.querySelector<HTMLElement>(
        '[data-testid="chat-message-spotlight"]'
      )
    const preview = (): string =>
      spotlight()?.querySelector(
        '[data-testid="chat-message-spotlight-preview"]'
      )?.textContent ?? ''
    expect(preview()).contains('my second words')
    const confirm = button('Delete')!
    // The tap marks the post removed at once; the spotlight still leaves by
    // its own exit, and its preview stays the message it opened on.
    await act(async () => {
      confirm.click()
      await delay(20)
    })
    expect(f.posts).has.length(1)
    expect(spotlight(), 'the spotlight is leaving, not gone').not.equals(null)
    expect(getComputedStyle(spotlight()!).pointerEvents).equals('none')
    expect(preview()).contains('my second words')
    expect(preview()).not.contains(lstrings.chat_removed_author)
    await until('the exit ends', () => spotlight() == null)
    expect(text()).not.contains('my second words')
    expect(text()).contains(lstrings.chat_removed_author)
  })
})
