/**
 * Real native permission gates on a conversation whose older history the
 * phone cannot read (the legacy native recovery permission check):
 * a readable post's actions beside locked history, then the read-only,
 * closed and removed gates, each one the app's own.
 */
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import { TeamStationClient } from '../../../../src/common/api'
import { testPasswordKdf } from '../../../../src/test/passwordFixtures'
import { stackFetch } from '../../../rigs/chat/stackFetch'
import type { PermissionScene } from '../native-chat/nativeChatScenes'

interface Node {
  id?: string
  text?: string
  label?: string
  children?: Node[]
}
const flatten = (node: Node): Node[] => [
  node,
  ...(node.children ?? []).flatMap(flatten)
]

const SYNTHETIC = /@(?:[^@]+\.)?example\.(?:com|test)$/

export async function nativeRecoveryPermissions(options: {
  input: PermissionScene
  /** What the phone's link through the app's own screens recorded. */
  link: {
    unlinkedCompositionBlocked?: boolean
    identityLinked?: { actorUserId: string; historyApproval: boolean }
  }
  artifact: (name: string) => string
  platform: string
  actorUserId: string
  conversationId: string
  apiUrl: string
  api: TeamStationClient
  device: {
    hierarchy: () => Promise<Node>
    screenshot: () => Promise<Uint8Array>
    assertVisible: (options: object) => Promise<unknown>
    tapOn: (options: object) => Promise<unknown>
  }
  open: () => Promise<void>
  restart: () => Promise<void>
  openScope: (id: string, expected: string) => Promise<void>
  hold: (id: string, body: string) => Promise<void>
}): Promise<object> {
  const input = options.input
  assert.equal(input.synthetic, true)
  assert.equal(input.scenario, 'E6')
  assert.equal(input.platform, options.platform)
  assert.equal(input.actorUserId, options.actorUserId)
  assert.equal(input.conversationId, options.conversationId)
  // The adults who leave the coach alone with the minor, closing it.
  assert(input.departing.length >= 1)
  const link = options.link
  assert.equal(link.unlinkedCompositionBlocked, true)
  assert.equal(link.identityLinked?.actorUserId, input.actorUserId)
  assert.equal(link.identityLinked?.historyApproval, false)
  const { api, device: m } = options
  const epochs = (await api.chatEpochs(input.conversationId)).epochs
  assert.deepEqual(
    epochs.map(row => row.chainBreak),
    [false, true]
  )
  const posts = (await api.chatMessages(input.conversationId)).filter(
    row => row.kind === 'post'
  )
  const boxes = await api.chatEpochs(input.conversationId, 0, {
    boxesAfter: '0'
  })
  assert(!boxes.boxes.some(box => box.epoch === 1))
  async function picture(name: string): Promise<void> {
    writeFileSync(
      options.artifact(`${options.platform}-${name}.png`),
      await m.screenshot()
    )
  }
  async function blocked(reason: string, name: string): Promise<void> {
    await m.assertVisible({ text: reason, timeout: 30000 })
    const nodes = flatten(await m.hierarchy())
    assert(!nodes.some(node => node.id === 'chat-composer'))
    assert(!nodes.some(node => node.text === 'Send' || node.label === 'Send'))
    await picture(name)
  }
  await options.open()
  await m.assertVisible({ text: 'Locked message', timeout: 30000 })
  await m.assertVisible({ text: input.current.body, timeout: 30000 })
  await options.hold(input.current.id, input.current.body)
  await m.tapOn({ text: 'Reply' })
  await m.assertVisible({ text: 'Cancel reply', timeout: 10000 })
  await m.tapOn({ text: 'Cancel reply' })
  await picture('readable-actions-with-locked-history')

  const readOnly = (await api.chatConversations()).find(
    row => row.id === input.readOnlyId
  )
  assert(
    readOnly?.kind === 'divisionAnnouncements' &&
      !readOnly.canPost &&
      !readOnly.closed,
    'Actual native actor must have a read-only announcement scope'
  )
  await options.openScope(
    readOnly.id,
    'Only division staff post here. You can react.'
  )
  await blocked(
    'Only division staff post here. You can react.',
    'read-only-blocked'
  )

  for (const person of input.departing) {
    assert(SYNTHETIC.test(person.email))
    assert.notEqual(person.userId, input.actorUserId)
    const peer = new TeamStationClient({
      baseUrl: options.apiUrl,
      // A busy stack can answer later than the app's 10 s offline deadline.
      requestDeadlineMs: 60_000,
      fetch: stackFetch,
      passwordKdf: testPasswordKdf
    })
    await peer.signInWithPassword(person.email, person.password)
    await peer.leaveDm(input.conversationId)
  }
  const closed = (await api.chatConversations()).find(
    row => row.id === input.conversationId
  )
  assert(closed?.closed === true && !closed.canPost)
  await options.openScope(
    input.conversationId,
    'This chat is closed. You can read it, but not post.'
  )
  await blocked(
    'This chat is closed. You can read it, but not post.',
    'closed-blocked'
  )
  await m.assertVisible({ text: input.current.body, timeout: 30000 })
  await m.assertVisible({ text: 'Locked message' })
  assert.deepEqual((await api.chatEpochs(input.conversationId)).epochs, epochs)
  assert.deepEqual(
    (await api.chatMessages(input.conversationId)).filter(
      row => row.kind === 'post'
    ),
    posts
  )
  await api.leaveDm(input.conversationId)
  // Reopening the same native URL can retain its existing screen. A cold
  // application must attempt authorized access again, as a browser reload does.
  await options.restart()
  await options.openScope(input.conversationId, 'Chat could not be opened.')
  await blocked('Chat could not be opened.', 'removed-blocked')
  await assert.rejects(
    async () => await api.chatMessages(input.conversationId),
    { code: 'notFound' }
  )
  return {
    source: input.source,
    platform: input.platform,
    unlinked: true,
    readOnly: true,
    closed: true,
    removed: true,
    readableReplyAction: true,
    epochs: epochs.length,
    posts: posts.length
  }
}
