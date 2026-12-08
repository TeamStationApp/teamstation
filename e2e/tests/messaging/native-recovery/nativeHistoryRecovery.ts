/**
 * Native history recovery through the phone's own UI (the legacy native E5
 * and E7): the phone lacks a conversation's older history until its holder
 * comes back, while the chat fault relay holds or fails the phone's history
 * delivery. E5 keeps a draft, its photo and the reader's row while the
 * delivery is held and then lands; E7 sends through an outage, retries, and
 * reads everything after a restart.
 */
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import type { TeamStationClient } from '../../../../src/common/api'
import { encodePng } from '../../../../src/test/rasterImage'
import type { ChatFaultRelay } from '../../../rigs/chat/chatFaultRelay'
import { tapImportedPhoto } from '../../../rigs/chat2Maestro'
import type { RecoveryScene } from '../native-chat/nativeChatScenes'

interface Node {
  id?: string
  type?: string
  text?: string
  label?: string
  bounds?: { x: number; y: number; width: number; height: number }
  children?: Node[]
}
interface NativeDevice {
  hierarchy: () => Promise<Node>
  hierarchyRaw: () => Promise<Uint8Array>
  screenshot: () => Promise<Uint8Array>
  tapOn: (options: object) => Promise<unknown>
  tapOnPoint: (options: { point: string }) => Promise<unknown>
  inputText: (options: { text: string }) => Promise<unknown>
  assertVisible: (options: object) => Promise<unknown>
  addMedia: (options: { files: string[] }) => Promise<unknown>
}
const flatten = (node: Node): Node[] => [
  node,
  ...(node.children ?? []).flatMap(flatten)
]
async function until<T>(
  what: string,
  read: () => Promise<T | undefined>,
  ms = 30000
): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const value = await read()
    if (value != null) return value
    assert(Date.now() < end, what)
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}

export async function nativeHistoryRecovery(options: {
  input: RecoveryScene
  faults: ChatFaultRelay
  /** The relay's actor for the phone's person in the conversation. */
  actor: string
  /** The holder's own device coming back, and going away again. */
  holder: { back: () => Promise<void>; away: () => Promise<void> }
  artifact: (name: string) => string
  platform: string
  actorUserId: string
  conversationId: string
  api: TeamStationClient
  device: NativeDevice
  open: () => Promise<void>
  reveal: (id: string) => Promise<void>
  composerValue: () => Promise<string>
  stop: () => Promise<void>
  restart: () => Promise<void>
}): Promise<object> {
  const { input, faults, holder, api, device: m } = options
  assert(['E5', 'E7'].includes(input.scenario))
  assert.equal(input.conversationId, options.conversationId)
  assert(input.oldPosts.length > 0)
  assert(input.oldPosts.some(post => post.id === input.anchor.id))
  const epochs = (await api.chatEpochs(input.conversationId)).epochs
  assert.deepEqual(
    epochs.map(epoch => epoch.chainBreak),
    [false, true]
  )
  const originalPosts = (await api.chatMessages(input.conversationId)).filter(
    post => post.kind === 'post'
  )
  const picture = async (name: string): Promise<void> => {
    writeFileSync(
      options.artifact(`${options.platform}-${name}.png`),
      await m.screenshot()
    )
  }
  async function readable(post: { id: string; body: string }): Promise<void> {
    await options.reveal(post.id)
    await m.assertVisible({ text: post.body, timeout: 30000 })
  }
  try {
    await options.open()
    await options.reveal(input.anchor.id)
    await m.assertVisible({ text: 'Locked message', timeout: 30000 })
    const beforeBoxes = await api.chatEpochs(input.conversationId, 0, {
      boxesAfter: '0'
    })
    assert(
      !beforeBoxes.boxes.some(box => box.epoch === 1),
      'Recipient must genuinely lack historical distribution'
    )
    if (input.scenario === 'E5') {
      const gate = 'native-draft-history'
      await faults.control([options.actor, 'history-delay', gate, '60000'])
      const file = options.artifact('recovery-photo.png')
      // Physical photo pickers need an ordinary thumbnail-sized image.
      const side = 128
      const pixels = Buffer.alloc(
        side * side * 4,
        Buffer.from([38, 125, 72, 255])
      )
      pixels.fill(255, side * 63 * 4, side * 65 * 4)
      writeFileSync(file, encodePng(side, side, pixels))
      await m.addMedia({ files: [file] })
      await m.tapOn({ text: 'Attach' })
      await m.tapOn({ text: 'Photos' })
      await tapImportedPhoto(m, options.platform)
      const attachment = await until(
        'Prepared attachment must be visible',
        async () =>
          flatten(await m.hierarchy())
            .flatMap(node => [node.text, node.label])
            .find(
              text =>
                text?.startsWith('Remove ') === true &&
                !text.includes('reaction')
            )
      )
      const draft = 'Keep this draft while older history is recovered'
      await m.tapOn({ id: 'chat-composer' })
      await m.inputText({ text: draft })
      await options.reveal(input.anchor.id)
      let readerAnchor: RecoveryScene['anchor'] | undefined
      async function snapshot(): Promise<{
        anchor: string
        y: number
        draft: string
        focused: boolean
        unread: number
        reads: unknown
      }> {
        const nodes = flatten(await m.hierarchy())
        if (readerAnchor == null) {
          const header = nodes.find(
            node => node.id === 'chat-conversation-identity'
          )?.bounds
          const composer = nodes.find(
            node => node.id === 'chat-composer'
          )?.bounds
          assert(
            header != null && composer != null,
            'Actual reading band must be measurable'
          )
          const candidates = nodes
            .filter(
              node =>
                node.bounds != null &&
                node.bounds.y >= header.y + header.height &&
                node.bounds.y < composer.y &&
                input.oldPosts.some(
                  post => node.id === 'chat-message-' + post.id
                )
            )
            .sort((a, b) => a.bounds!.y - b.bounds!.y)
          readerAnchor = input.oldPosts.find(
            post => candidates[0]?.id === 'chat-message-' + post.id
          )
          assert(
            readerAnchor != null,
            'First fully visible historical reader row must exist'
          )
        }
        const row = nodes.find(
          node => node.id === 'chat-message-' + readerAnchor!.id
        )
        assert(
          row?.bounds != null && row.bounds.height > 0,
          'Reader anchor must be rendered'
        )
        await m.assertVisible({ text: attachment, timeout: 10000 })
        const raw = Buffer.from(await m.hierarchyRaw()).toString('utf8')
        const focused =
          options.platform === 'ios'
            ? raw.includes('XCUIElementTypeKeyboard')
            : /<[^>]*resource-id="[^"]*chat-composer"[^>]*focused="true"/.test(
                raw
              )
        const conversation = (await api.chatConversations()).find(
          row => row.id === input.conversationId
        )
        assert(conversation != null)
        return {
          anchor: readerAnchor.id,
          y: row.bounds.y,
          draft: await options.composerValue(),
          focused,
          unread: conversation.unread,
          reads: (await api.chatReads(input.conversationId)).filter(
            row => row.userId === options.actorUserId
          )
        }
      }
      const before = await snapshot()
      writeFileSync(
        options.artifact(`${options.platform}-draft-before-hierarchy.json`),
        JSON.stringify(await m.hierarchy(), null, 2)
      )
      assert.equal(before.draft, draft)
      assert(
        before.focused,
        'Draft must retain the actual keyboard focus before recovery'
      )
      await holder.back()
      await until('Real native history delivery must be held', async () => {
        const rows = (await faults.audit()).filter(row => row.gateId === gate)
        assert(
          !rows.some(row => row.event === 'delay-released'),
          'History hold expired before explicit release'
        )
        return rows.some(row => row.event == null && row.remaining === 0)
          ? true
          : undefined
      })
      await picture('draft-before-history')
      await faults.control(['clear'])
      // Do not scroll after release: assert the existing reader location.
      await m.assertVisible({ text: readerAnchor!.body, timeout: 30000 })
      const after = await snapshot()
      writeFileSync(
        options.artifact(`${options.platform}-draft-history-measurements.json`),
        JSON.stringify({ before, after, attachment }, null, 2)
      )
      await picture('draft-after-history')
      assert.equal(after.draft, before.draft)
      assert(after.focused, 'Historical recovery must not dismiss the keyboard')
      assert(
        Math.abs(after.y - before.y) <= 2,
        'Historical row expansion must preserve the reader anchor'
      )
      assert.equal(after.unread, before.unread)
      assert.deepEqual(after.reads, before.reads)
      await holder.away()
      assert.deepEqual(
        (await api.chatMessages(input.conversationId)).filter(
          post => post.kind === 'post'
        ),
        originalPosts
      )
    } else {
      const gate = 'native-history-outage'
      await faults.control([options.actor, 'history-outage', gate])
      await options.stop()
      await options.restart()
      await options.open()
      await m.assertVisible({
        text: 'Older messages could not be recovered yet.',
        timeout: 30000
      })
      await until(
        'Real native history fetch must reach the outage',
        async () =>
          (await faults.audit()).some(
            row => row.gateId === gate && row.event == null
          )
            ? true
            : undefined
      )
      const body =
        'Current native message while historical fetch is unavailable'
      await m.tapOn({ id: 'chat-composer' })
      await m.inputText({ text: body })
      await m.tapOn({ text: 'Send' })
      await m.assertVisible({ text: body, timeout: 30000 })
      await picture('history-error-current-send')
      await m.tapOn({ text: 'Try again' })
      await faults.control(['clear'])
      await options.stop()
      await holder.back()
      await until(
        'Holder must distribute old keys while native recipient is stopped',
        async () =>
          (
            await api.chatEpochs(input.conversationId, 0, { boxesAfter: '0' })
          ).boxes.some(box => box.epoch === 1)
            ? true
            : undefined
      )
      await holder.away()
      await options.restart()
      await options.open()
      for (const post of input.oldPosts) await readable(post)
      await readable(input.current)
      await m.assertVisible({ text: body, timeout: 30000 })
      const posts = (await api.chatMessages(input.conversationId)).filter(
        post => post.kind === 'post'
      )
      assert.equal(posts.length, originalPosts.length + 1)
      assert.equal(new Set(posts.map(post => post.id)).size, posts.length)
      await picture('retry-restarted-history')
    }
    assert.deepEqual(
      (await api.chatEpochs(input.conversationId)).epochs,
      epochs
    )
  } catch (error) {
    // The body's own failure is the one reported; the harness deletes any
    // rule this clear could not.
    await faults.control(['clear']).catch(() => undefined)
    throw error
  }
  await faults.control(['clear'])
  return {
    scenario: input.scenario,
    platform: options.platform,
    realReturningHolder: true,
    historyIndependentOfSending: true,
    epochsUnchanged: true
  }
}
