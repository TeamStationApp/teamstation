/**
 * The native chat scenarios' data, made on the scenario's own stack: the
 * `native-chat` world's people and chats, and the encrypted history each
 * scenario reads, sent at run time by chat engines acting for those people
 * (a world writes through the database only and cannot encrypt). Every key
 * record is this run's own, under its run directory.
 */
import assert from 'node:assert/strict'
import { randomFillSync, randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'

import type { MessageView } from '../../../../src/app/chat/engine/apply'
import { ChatEngine, dmTitle } from '../../../../src/app/chat/engine/engine'
import {
  approveLink,
  type ChatSetup,
  ensureEnrolled,
  pendingLinkCode,
  resetIdentity
} from '../../../../src/app/chat/engine/links'
import {
  type ChatKeyStore,
  recordFromJson,
  recordToJson
} from '../../../../src/app/chat/keyRecord'
import { TeamStationClient } from '../../../../src/common/api'
import { asUserId } from '../../../../src/common/userId'
import type { SeedTablePerson } from '../../../../src/test/chatSeedTable'
import { testPasswordKdf } from '../../../../src/test/passwordFixtures'
import type { HarnessContext } from '../../../core/spec'
import { encode } from '../../../core/video'
import { PHONE_SCHEME } from '../../../rigs/app/pointAtStack'
import { stackFetch } from '../../../rigs/chat/stackFetch'

/** The world's people, by the legacy chat seed's keys. */
export type PersonKey = 'Hc' | 'Ha' | 'Hs' | 'A' | 'P' | 'L' | 'S'

/** One person's chat device, run here: their own engine and key record. */
export interface NativeProvider {
  key: PersonKey
  person: SeedTablePerson
  client: TeamStationClient
  engine: ChatEngine
  keyFile: string
  approve: (code: string, platform: string) => Promise<void>
}

export interface NativeWorld {
  origin: string
  people: Record<PersonKey, SeedTablePerson>
  ids: Record<string, string>
  runDir: string
  /** The person's started provider, the same one each time. */
  provider: (key: PersonKey) => Promise<NativeProvider>
  /** A signed-in API client of the person's, with no chat device. */
  client: (key: PersonKey) => Promise<TeamStationClient>
  /** Gives `key` a new chat identity, as Reset chat on a device does. */
  reset: (key: PersonKey) => Promise<NativeProvider>
  /**
   * Stops the person's started device and waits for it to idle; its key
   * record stays, so the next `provider(key)` is that device coming back.
   */
  away: (key: PersonKey) => Promise<void>
  stop: () => Promise<void>
}

/** What the legacy runner's private fixture file held, made here. */
export interface NativeFixture {
  synthetic: true
  disposable?: boolean
  appId: string
  scheme: string
  apiUrl: string
  conversationId: string
  conversationLabel: string
  scopeName: string
  scopePill: string
  targetText: string
  replyText: string
  originalMessageIds: string[]
  draft: string
  probePost: string
  nativeReplyText?: string
  nativeOwnPostText?: string
  photoPath?: string
  photoLabel?: string
  oversizePhotoPath?: string
  oversizeDocumentName?: string
  oversizeDocumentFolder?: string
  oversizeDocumentPath?: string
  reader?: {
    conversationId: string
    conversationLabel: string
    messageId: string
    body: string
  }
  initialMessagePinned?: boolean
  initialPreferences?: { pinned: boolean; muted: boolean }
  orientationPolicy: 'portrait-only' | 'rotate'
  actor: { userId: string; email: string; password: string }
  peers?: Array<{ userId: string }>
}

export interface DeepScene {
  conversationId: string
  originalId: string
  originalBody: string
  attachmentId: string
  attachmentReplyId: string
  attachmentReplyBody: string
  replyId: string
  replyBody: string
  fileName: string
  fileBytes: string
  fillerCount: number
  navigationPreview?: string
}

export interface ScopedScene {
  conversationId: string
  messageId: string
  bodyStub: string
}

export interface LockedScene {
  conversationId: string
  originalId: string
  originalBody: string
  selfReplyId: string
  selfReplyBody: string
}

export interface PermissionScene {
  synthetic: true
  scenario: 'E6'
  source: string
  platform: string
  actorUserId: string
  conversationId: string
  current: { id: string; body: string }
  readOnlyId: string
  departing: Array<{ userId: string; email: string; password: string }>
}

/**
 * A conversation whose older history the phone lacks until its holder comes
 * back (the legacy native E5 and E7).
 */
export interface RecoveryScene {
  scenario: 'E5' | 'E7'
  conversationId: string
  oldPosts: Array<{ id: string; body: string }>
  current: { id: string; body: string }
  anchor: { id: string; body: string }
  /** The person who holds the older history, away until the scenario brings them back. */
  holder: PersonKey
}

/** Each scene's inputs, by the legacy runner's file for them. */
export interface NativeScene {
  deep?: DeepScene
  scoped?: ScopedScene
  expectedComposer?: 'closed' | 'readOnly'
  hold?: {
    conversationId: string
    messageId: string
    body: string
    holdCount: number
  }
  owned?: {
    synthetic: boolean
    conversationId: string
    originalId: string
    originalBody: string
    selfReplyId: string
    selfReplyBody: string
    authorUserId: string
    preparePersonalPin?: boolean
    pinnedBeforeDelete: boolean
    /** The author's own Delete, sent once the phone shows the pin. */
    deleteOriginal: () => Promise<void>
  }
  listTerminal?: {
    synthetic: true
    actorUserId: string
    zeroRows: [string, string]
    membersConversationId: string
    membersHeading: string
  }
  mediaBounds?: {
    conversationId: string
    pagingReply?: { messageId: string; body: string; originalId: string }
    entries: Array<{
      messageId: string
      fileName?: string
      fileNamePrefix?: string
      contentType: string
      width?: number
      height?: number
    }>
  }
  pending?: {
    conversationId: string
    replyId: string
    replyBody: string
    submittedText: string
    newerText: string
  }
  video?: {
    conversationId: string
    videoMessageId: string
    videoCaption: string
    fileName: string
    contentType: string
    normalAttachAndSend: boolean
    encryptedPost: boolean
  }
  locked?: LockedScene
  lockedReply?: { replyId: string; replyBody: string }
  permissions?: PermissionScene
  recovery?: RecoveryScene
  /** The provider that approves the phone's link, when not the coach's first. */
  approver?: NativeProvider
  /** `intact-record` and `intact-compare`: the retained history an upgrade must keep. */
  intact?: IntactScene
}

/** The Members history an upgrade must keep: three posts and a peer's image. */
export interface IntactScene {
  conversationId: string
  posts: Array<{ id: string; body: string }>
  attachment: { messageId: string; fileName: string }
}

const SYNTHETIC = /@(?:[^@]+\.)?example\.(?:com|test)$/

/** The runner refuses a photo at or over this size. */
const ATTACHMENT_LIMIT = 100 * 1024 * 1024

/** A file key store under the run directory, which never replaces a record. */
function fileStore(keyFile: string): ChatKeyStore {
  return {
    exists: async () => existsSync(keyFile),
    load: async () =>
      existsSync(keyFile)
        ? recordFromJson(readFileSync(keyFile, 'utf8'))
        : undefined,
    save: async record => {
      const file = keyFile + '.' + randomUUID()
      writeFileSync(file, recordToJson(record), { mode: 0o600, flag: 'wx' })
      renameSync(file, keyFile)
    },
    wipe: async () => {
      throw new Error('Expected the synthetic fixture’s own key record')
    }
  }
}

async function signedIn(
  origin: string,
  person: SeedTablePerson
): Promise<TeamStationClient> {
  assert(SYNTHETIC.test(person.email), 'Expected a synthetic chat account')
  const client = new TeamStationClient({
    baseUrl: origin + '/api/v1',
    // A busy stack can answer later than the app's 10 s offline deadline.
    requestDeadlineMs: 60_000,
    fetch: stackFetch,
    passwordKdf: testPasswordKdf
  })
  await client.signInWithPassword(person.email, person.password)
  return client
}

/**
 * A person's chat device: a started engine whose key record is `keyFile`.
 * With `reset`, the device replaces the person's identity first, which
 * revokes every other device of theirs.
 */
async function startProvider(
  origin: string,
  key: PersonKey,
  person: SeedTablePerson,
  keyFile: string,
  reset = false
): Promise<NativeProvider> {
  const client = await signedIn(origin, person)
  const store = fileStore(keyFile)
  const setup: ChatSetup = {
    client,
    store,
    userId: person.userId,
    device: { name: 'Native chat test provider', platform: 'web' }
  }
  if (reset) {
    const enrolment = await ensureEnrolled(setup)
    assert.notEqual(
      enrolment.state,
      'ready',
      'A reset device must not already hold the identity'
    )
    await resetIdentity(setup, enrolment.record)
  }
  const engine = new ChatEngine({ ...setup, client })
  try {
    assert.equal(
      await engine.start(),
      'ready',
      'Use the retained provider keys or a fresh synthetic account'
    )
  } catch (error) {
    engine.stop()
    throw error
  }
  return {
    key,
    person,
    client,
    engine,
    keyFile,
    approve: async (code: string, platform: string) => {
      const requests = (await client.chatLinks()).filter(
        link =>
          link.newDevice.platform === platform && pendingLinkCode(link) === code
      )
      assert.equal(
        requests.length,
        1,
        'Expected only the request shown on the test surface'
      )
      const record = await store.load(person.userId)
      assert(record?.userId === person.userId)
      await approveLink(setup, record, requests[0])
    }
  }
}

/** Seeds `native-chat` for this scenario and starts its people's devices on demand. */
export async function nativeWorld(ctx: HarnessContext): Promise<NativeWorld> {
  const manifest = await ctx.fixture('native-chat')
  const keysDir = join(ctx.runDir, 'chat-keys')
  mkdirSync(keysDir, { recursive: true, mode: 0o700 })
  const person = (key: PersonKey): SeedTablePerson => {
    const account = manifest.accounts[key]
    assert(account != null, `the native-chat world has no ${key}`)
    return {
      userId: asUserId(account.userId),
      name: account.displayName,
      email: account.email,
      password: account.password
    }
  }
  const people: Record<PersonKey, SeedTablePerson> = {
    Hc: person('Hc'),
    Ha: person('Ha'),
    Hs: person('Hs'),
    A: person('A'),
    P: person('P'),
    L: person('L'),
    S: person('S')
  }
  const origin = ctx.stack.origin
  const started = new Map<PersonKey, NativeProvider>()
  const retired: NativeProvider[] = []
  const clients = new Map<PersonKey, TeamStationClient>()
  let resets = 0
  return {
    origin,
    people,
    ids: manifest.ids,
    runDir: ctx.runDir,
    provider: async key => {
      const held = started.get(key)
      if (held != null) return held
      const provider = await startProvider(
        origin,
        key,
        people[key],
        join(keysDir, `${key}.json`)
      )
      started.set(key, provider)
      return provider
    },
    client: async key => {
      const held = clients.get(key)
      if (held != null) return held
      const client = await signedIn(origin, people[key])
      clients.set(key, client)
      return client
    },
    reset: async key => {
      const before = started.get(key)
      if (before != null) {
        before.engine.stop()
        await before.engine.idle()
        retired.push(before)
      }
      resets += 1
      const provider = await startProvider(
        origin,
        key,
        people[key],
        join(keysDir, `${key}-reset-${resets}.json`),
        true
      )
      started.set(key, provider)
      return provider
    },
    away: async key => {
      const held = started.get(key)
      assert(held != null, `${key} has no started chat device`)
      held.engine.stop()
      await held.engine.idle()
      started.delete(key)
      retired.push(held)
    },
    stop: async () => {
      const all = [...started.values(), ...retired]
      for (const provider of all) provider.engine.stop()
      await Promise.all(
        all.map(async provider => {
          await provider.engine.idle().catch(() => undefined)
        })
      )
    }
  }
}

/** Opens a conversation on a provider once, as a person does before posting. */
async function openOn(
  provider: NativeProvider,
  conversationId: string
): Promise<void> {
  await provider.engine.refresh()
  await provider.engine.open(conversationId)
}

/** A post, quoting `quoteId` once the sender has paged back to it. */
async function send(
  provider: NativeProvider,
  conversationId: string,
  body: string,
  quoteId?: string
): Promise<MessageView> {
  await openOn(provider, conversationId)
  if (quoteId != null) {
    let view = await provider.engine.open(conversationId)
    while (
      !view.messages.some(message => message.id === quoteId) &&
      view.hasEarlier
    )
      view = await provider.engine.loadEarlier(conversationId)
  }
  const message = await provider.engine.sendText(
    conversationId,
    body,
    quoteId == null ? {} : { quoteId }
  )
  assert(message != null, 'Synthetic post was not acknowledged')
  return message
}

async function attach(
  provider: NativeProvider,
  conversationId: string,
  file: {
    bytes: Uint8Array
    contentType: string
    fileName: string
    width?: number
    height?: number
    durationMs?: number
  },
  body = ''
): Promise<MessageView> {
  await openOn(provider, conversationId)
  const message = await provider.engine.attach(conversationId, [file], body)
  assert(message != null, 'Synthetic attachment was not acknowledged')
  return message
}

/** Seven vertical colour bars, shifted `phase` pixels: a test card. */
function testCard(width: number, height: number, phase = 0): Buffer {
  const bars = [
    [235, 235, 235],
    [235, 235, 16],
    [16, 235, 235],
    [16, 235, 16],
    [235, 16, 235],
    [235, 16, 16],
    [16, 16, 235]
  ]
  const data = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const bar = bars[Math.floor((((x + phase) % width) * 7) / width)]
      const at = (y * width + x) * 4
      data[at] = bar[0]
      data[at + 1] = bar[1]
      data[at + 2] = bar[2]
      data[at + 3] = 255
    }
  return data
}

/** A test-card PNG at `path`. */
export function testCardPng(
  path: string,
  width: number,
  height: number
): string {
  const png = new PNG({ width, height })
  testCard(width, height).copy(png.data)
  writeFileSync(path, PNG.sync.write(png))
  return path
}

/** A PNG of random pixels, stored uncompressed, so it stays over the limit. */
function oversizePng(path: string): string {
  const side = 6200
  const png = new PNG({ width: side, height: side })
  randomFillSync(png.data)
  for (let i = 3; i < png.data.length; i += 4) png.data[i] = 255
  writeFileSync(path, PNG.sync.write(png, { deflateLevel: 0 }))
  assert(statSync(path).size > ATTACHMENT_LIMIT, 'Oversize photo too small')
  return path
}

/** A six-second clip of a moving test card, for the video attachment. */
function testCardClip(path: string, scratch: string): string {
  const width = 320
  const height = 240
  const painted = Array.from({ length: 60 }, (_, index) => ({
    image: jpeg.encode(
      { data: testCard(width, height, index * 8), width, height },
      90
    ).data,
    at: index / 10
  }))
  encode(painted, path, scratch)
  return path
}

const NOTES = 'Practice notes: bring water and a glove.\n'
const NOTE_FILE = {
  bytes: new TextEncoder().encode(NOTES),
  contentType: 'text/plain',
  fileName: 'practice-notes.txt'
}

const DEEP = new Set([
  'deep',
  'attachment-probe',
  'quote-hold-probe',
  'attachment-short',
  'attachment-quote',
  'jump-record',
  'nested-record',
  'fault-page',
  'fault-empty',
  'fault-cancel',
  'fault-send',
  'owned-delete-live'
])
const PHOTO = new Set([
  'picker',
  'picker-large',
  'picker-inspect',
  'fault-send',
  'fault-pending-send'
])
const OVERSIZE = new Set(['picker', 'picker-large'])
const LOCKED = new Set([
  'locked-setup',
  'locked-phase1',
  'locked-phase2',
  'locked-unpin',
  'locked-sync'
])
/** The history-recovery scenes, whose phone is the coach's first chat device. */
const RECOVERY = new Set(['recovery-draft', 'recovery-retry'])

/**
 * The coach's Members chat with their own original and Hs's reply to it,
 * and a direct conversation with parent A: what every native scene starts
 * from. Locked and permission scenes replace the conversation with their own.
 */
async function baseFixture(
  ctx: HarnessContext,
  world: NativeWorld,
  branch: string,
  appId: string
): Promise<NativeFixture> {
  const members = world.ids.hawksMembers
  const actorPerson = world.people.Hc
  const fixture: NativeFixture = {
    synthetic: true,
    disposable: true,
    appId,
    scheme: PHONE_SCHEME,
    apiUrl: world.origin + '/api/v1',
    conversationId: members,
    conversationLabel: '',
    scopeName: 'Hawks',
    scopePill: 'Team Members',
    targetText: '',
    replyText: '',
    originalMessageIds: [],
    draft: 'Retained draft for ' + branch,
    probePost: 'Acknowledged post for ' + branch,
    nativeReplyText: 'Native reply for ' + branch,
    orientationPolicy: 'portrait-only',
    actor: {
      userId: actorPerson.userId,
      email: actorPerson.email,
      password: actorPerson.password
    },
    peers: [world.people.Hs, world.people.A].map(person => ({
      userId: person.userId
    })),
    initialPreferences: { pinned: false, muted: false },
    initialMessagePinned: false
  }
  // The coach has no chat identity yet: the scene enrols them later.
  if (RECOVERY.has(branch)) return fixture
  const actor = await world.provider('Hc')
  if (LOCKED.has(branch) || branch === 'recovery-permissions') return fixture
  const original = await send(actor, members, 'Original message for ' + branch)
  const reply = await send(
    await world.provider('Hs'),
    members,
    'Reply for ' + branch,
    original.id
  )
  const dm = await actor.client.createDm([world.people.A.userId])
  const other = await send(actor, dm.id, 'Independent chat for ' + branch)
  const listed = await actor.client.chatConversations()
  const title = listed.find(row => row.id === members)?.title
  assert(title != null, 'The Members chat must have its title')
  fixture.conversationLabel = title
  fixture.targetText = original.body
  fixture.replyText = reply.body
  fixture.originalMessageIds = [original.id, reply.id]
  fixture.reader = {
    conversationId: dm.id,
    conversationLabel: dmTitle(
      actorPerson.userId,
      undefined,
      listed.find(row => row.id === dm.id)?.people ?? dm.people ?? []
    ),
    messageId: other.id,
    body: other.body
  }
  return fixture
}

/**
 * The scene a scenario of the legacy runner's `branch` reads, made on the
 * stack: `chat-history-recovery-native-scenes.ts` and the fixture producers
 * it stood for, at run time.
 */
export async function prepareNativeScene(
  ctx: HarnessContext,
  world: NativeWorld,
  branch: string,
  platform: 'ios' | 'android',
  appId: string
): Promise<{ fixture: NativeFixture; scene: NativeScene }> {
  const fixture = await baseFixture(ctx, world, branch, appId)
  const scene: NativeScene = {}
  const out = join(ctx.runDir, 'scene')
  mkdirSync(out, { recursive: true, mode: 0o700 })
  const { people } = world
  const group = world.ids.hawksMembers

  if (PHOTO.has(branch))
    fixture.photoPath = testCardPng(join(out, 'practice-photo.png'), 64, 64)
  if (OVERSIZE.has(branch))
    fixture.oversizePhotoPath = oversizePng(join(out, 'oversize-photo.png'))
  if (branch === 'picker-document-large') {
    // A document just over the limit, which the picker must refuse by size.
    const name = 'division-archive-notes.txt'
    const path = join(out, name)
    writeFileSync(path, Buffer.alloc(ATTACHMENT_LIMIT + 1024 * 1024, 'a'))
    fixture.oversizeDocumentName = name
    fixture.oversizeDocumentFolder = 'Downloads'
    fixture.oversizeDocumentPath = path
  }

  if (DEEP.has(branch)) {
    // An original with its file just below it, more than a page above the
    // current replies to each.
    const hc = await world.provider('Hc')
    const ha = await world.provider('Ha')
    const hs = await world.provider('Hs')
    const room = await hc.client.createDm([people.Ha.userId, people.Hs.userId])
    const originalBody = (
      'Original practice plan: ' +
      'warm up, field grounders, run the bases and finish with batting. '.repeat(
        4
      )
    ).trim()
    // ASCII only, so its length is its code points.
    assert(/^[\x20-\x7e]+$/.test(originalBody) && originalBody.length > 200)
    const original = await send(hs, room.id, originalBody)
    const file = await attach(hs, room.id, NOTE_FILE)
    const fillerCount = 105
    for (let index = 0; index < fillerCount; index++)
      await send(
        index % 2 === 0 ? ha : hs,
        room.id,
        `Filler ${index + 1} for the long practice thread`
      )
    // Current replies: one to the file, one to the original far above.
    const fileReply = await send(
      hc,
      room.id,
      'Thanks for the practice notes file.',
      file.id
    )
    const reply = await send(
      ha,
      room.id,
      'Current reply to the original practice plan.',
      original.id
    )
    // The actor has read it all, so opening it pages back only on demand.
    assert(reply.seq != null)
    await hc.client.markChatRead(room.id, reply.seq)
    scene.deep = {
      conversationId: room.id,
      originalId: original.id,
      originalBody,
      attachmentId: file.id,
      attachmentReplyId: fileReply.id,
      attachmentReplyBody: fileReply.body,
      replyId: reply.id,
      replyBody: reply.body,
      fileName: NOTE_FILE.fileName,
      fileBytes: NOTES,
      fillerCount
    }
  }

  if (branch === 'restricted-closed') {
    // Under the league's LAO rules, the coach left alone with a minor: the
    // chat closes, readable but not open to posts. Only the minor's staff may
    // share a direct chat with them (#351): Hawks' owner posts and leaves.
    const admin = await world.client('L')
    assert(await admin.setSafesport(world.ids.league, true))
    const hc = await world.provider('Hc')
    const room = await hc.client.createDm([people.Ha.userId, people.P.userId])
    const ha = await world.provider('Ha')
    const note = await send(ha, room.id, 'Closed chat note for the reader')
    assert((await ha.client.leaveDm(room.id)).closed)
    const listed = (await hc.client.chatConversations()).find(
      row => row.id === room.id
    )
    assert(listed?.closed === true && !listed.canPost)
    scene.scoped = {
      conversationId: room.id,
      messageId: note.id,
      bodyStub: note.body
    }
    scene.expectedComposer = 'closed'
  }
  if (branch === 'restricted-readOnly') {
    // A division admin's announcement the coach may read and react to.
    const admin = await world.provider('S')
    const announcements = world.ids.divisionAnnouncements
    const note = await send(admin, announcements, 'Division notice for readers')
    const listed = (
      await (await world.provider('Hc')).client.chatConversations()
    ).find(row => row.id === announcements)
    assert(listed != null && !listed.canPost && !listed.closed)
    scene.scoped = {
      conversationId: announcements,
      messageId: note.id,
      bodyStub: note.body
    }
    scene.expectedComposer = 'readOnly'
  }
  if (branch === 'read-fixture')
    scene.scoped = {
      conversationId: group,
      messageId: fixture.originalMessageIds[1],
      bodyStub: fixture.replyText
    }
  if (branch === 'hold-probe')
    scene.hold = {
      conversationId: group,
      messageId: fixture.originalMessageIds[1],
      body: fixture.replyText,
      holdCount: 3
    }
  if (branch === 'owned-delete-live') {
    // A peer's note the actor quotes and pins; the peer deletes it while
    // the phone shows the pin.
    const hs = await world.provider('Hs')
    const hc = await world.provider('Hc')
    const original = await send(hs, group, 'Owned delete original note')
    const selfReply = await send(
      hc,
      group,
      'Self reply to the deletable note',
      original.id
    )
    await hc.client.pinChatMessage(group, original.id, true)
    scene.owned = {
      synthetic: true,
      conversationId: group,
      originalId: original.id,
      originalBody: original.body,
      selfReplyId: selfReply.id,
      selfReplyBody: selfReply.body,
      authorUserId: people.Hs.userId,
      preparePersonalPin: false,
      pinnedBeforeDelete: true,
      deleteOriginal: async () => {
        await openOn(hs, group)
        await hs.engine.deleteMessage(group, original.id)
      }
    }
  }
  if (branch === 'retention' || branch === 'top-retention') {
    // The two-person DM with the first peer that the reading checks use.
    await (await world.provider('Hc')).client.createDm([people.Hs.userId])
  }
  if (branch === 'list-terminal') {
    // Enough rows to scroll, then two whose latest posts put them on top.
    const hc = await world.provider('Hc')
    const rooms: string[] = []
    for (let index = 0; index < 20; index++)
      rooms.push(
        (await hc.client.createDm([people.Ha.userId, people.Hs.userId])).id
      )
    await send(hc, rooms[0], 'Second newest row')
    await send(hc, rooms[1], 'Newest row')
    scene.listTerminal = {
      synthetic: true,
      actorUserId: people.Hc.userId,
      zeroRows: [rooms[1], rooms[0]],
      membersConversationId: group,
      membersHeading: 'Members'
    }
  }
  if (branch === 'media-bounds') {
    const hc = await world.provider('Hc')
    const hs = await world.provider('Hs')
    const room = await hc.client.createDm([people.Ha.userId, people.Hs.userId])
    const photo = testCardPng(join(out, 'media-photo.png'), 320, 240)
    const picture = await attach(hs, room.id, {
      bytes: readFileSync(photo),
      contentType: 'image/png',
      fileName: 'media-photo.png',
      width: 320,
      height: 240
    })
    const file = await attach(hs, room.id, NOTE_FILE)
    scene.mediaBounds = {
      conversationId: room.id,
      entries: [
        {
          messageId: picture.id,
          fileNamePrefix: 'media-photo',
          contentType: 'image/png',
          width: 320,
          height: 240
        },
        {
          messageId: file.id,
          fileName: NOTE_FILE.fileName,
          contentType: NOTE_FILE.contentType
        }
      ]
    }
  }
  if (branch === 'video-record') {
    // A short moving test card, attached with its caption by a peer.
    const hs = await world.provider('Hs')
    const clip = testCardClip(join(out, 'practice-clip.mp4'), out)
    const caption = 'Practice clip ' + randomUUID().slice(0, 8)
    const video = await attach(
      hs,
      group,
      {
        bytes: readFileSync(clip),
        contentType: 'video/mp4',
        fileName: 'practice-clip.mp4',
        width: 320,
        height: 240,
        durationMs: 6000
      },
      caption
    )
    scene.video = {
      conversationId: group,
      videoMessageId: video.id,
      videoCaption: caption,
      fileName: 'practice-clip.mp4',
      contentType: 'video/mp4',
      normalAttachAndSend: true,
      encryptedPost: true
    }
  }

  if (LOCKED.has(branch)) {
    // The locked-history chain: the coach's original, readable to the
    // retaining peer Hs; then the coach resets chat, so the phone that
    // links to the new identity holds none of the old history.
    const hc = await world.provider('Hc')
    const hs = await world.provider('Hs')
    const tag = randomUUID().slice(0, 8)
    const originalBody = 'Locked history original ' + tag
    const original = await send(hc, group, originalBody)
    const seen = (await hs.engine.open(group)).messages.find(
      message => message.id === original.id
    )
    assert.equal(seen?.body, originalBody, 'The retaining peer must read it')
    const reset = await world.reset('Hc')
    if (branch !== 'locked-setup')
      await reset.client.pinChatMessage(group, original.id, true)
    if (branch === 'locked-phase2') {
      // A reset identity is left out of a holder's chained epoch until an
      // approver lets it in (and that approval would open the old history
      // too). Its own first post starts a fresh epoch boxed to it; Hs then
      // replies in that epoch, while the original stays locked.
      await send(reset, group, 'Fresh start after the reset ' + tag)
    }
    // Hs's current reply to the locked original, in the identity's new epoch.
    const reply = await send(
      hs,
      group,
      'Current reply to the locked original ' + tag,
      original.id
    )
    if (branch === 'locked-phase2') {
      await openOn(reset, group)
      const heard = (await reset.engine.open(group)).messages.find(
        message => message.id === reply.id
      )
      assert.equal(
        heard?.body,
        reply.body,
        'The reset identity must read the new-epoch reply'
      )
    }
    scene.locked = {
      conversationId: group,
      originalId: original.id,
      originalBody,
      selfReplyId: reply.id,
      selfReplyBody: reply.body
    }
    scene.lockedReply = { replyId: reply.id, replyBody: reply.body }
    scene.approver = reset
    const listed = await reset.client.chatConversations()
    fixture.conversationLabel =
      listed.find(row => row.id === group)?.title ?? ''
    fixture.scopeName = fixture.conversationLabel
    fixture.scopePill = ''
    fixture.targetText = originalBody
    fixture.replyText = originalBody
    fixture.originalMessageIds = [original.id]
    fixture.draft = 'Locked chain draft'
    fixture.probePost = 'Locked chain probe'
    fixture.peers = [{ userId: people.Hs.userId }]
  }

  if (branch === 'recovery-permissions') {
    // E6: a direct conversation of the coach, Hawks' owner and a minor under
    // the league's LAO rules (only the minor's staff may share it, #351),
    // whose old post the coach's reset identity cannot read, and the coach's
    // own post after the reset.
    const admin = await world.client('L')
    assert(await admin.setSafesport(world.ids.league, true))
    const hc = await world.provider('Hc')
    const ha = await world.provider('Ha')
    const room = await hc.client.createDm([people.Ha.userId, people.P.userId])
    await send(ha, room.id, 'Older note before the reset')
    // Nobody who holds the old keys keeps running to hand them over.
    ha.engine.stop()
    await ha.engine.idle()
    const reset = await world.reset('Hc')
    const current = await send(reset, room.id, 'Current note after the reset')
    scene.approver = reset
    scene.permissions = {
      synthetic: true,
      scenario: 'E6',
      source: 'native-chat',
      platform,
      actorUserId: people.Hc.userId,
      conversationId: room.id,
      current: { id: current.id, body: current.body },
      readOnlyId: world.ids.divisionAnnouncements,
      departing: (['Ha'] as const).map(key => ({
        userId: people[key].userId,
        email: people[key].email,
        password: people[key].password
      }))
    }
    const listed = await reset.client.chatConversations()
    const label = dmTitle(
      people.Hc.userId,
      undefined,
      listed.find(row => row.id === room.id)?.people ?? []
    )
    fixture.conversationId = room.id
    fixture.conversationLabel = label
    fixture.scopeName = label
    fixture.scopePill = 'Direct message'
    fixture.targetText = current.body
    fixture.replyText = current.body
    fixture.originalMessageIds = [current.id, current.id]
  }

  if (RECOVERY.has(branch)) {
    // E5 and E7: Hs posts in a direct conversation with the coach before
    // the coach has any chat device, then goes away. The coach's first
    // device opens it locked and posts, starting a fresh epoch; only Hs,
    // coming back, can grant the older history, with no approval.
    const scenario = branch === 'recovery-draft' ? 'E5' : 'E7'
    const hs = await world.provider('Hs')
    const room = await hs.client.createDm([people.Hc.userId])
    const oldPosts: Array<{ id: string; body: string }> = []
    const first = await send(hs, room.id, 'History from the first segment')
    oldPosts.push({ id: first.id, body: first.body })
    if (scenario === 'E5')
      // Enough older history that the conversation scrolls.
      for (let index = 0; index < 24; index++) {
        const older = await send(
          hs,
          room.id,
          `Older practice note ${index + 1}: ` +
            'Keep the earlier practice details available while the conversation continues. '
              .repeat(4)
              .trimEnd()
        )
        oldPosts.push({ id: older.id, body: older.body })
      }
    // Nobody who holds the old keys runs while the coach enrols.
    await world.away('Hs')
    const hc = await world.provider('Hc')
    const current = await send(
      hc,
      room.id,
      'Current note while older history is locked'
    )
    assert.deepEqual(
      (await hc.client.chatEpochs(room.id)).epochs.map(
        epoch => epoch.chainBreak
      ),
      [false, true],
      'The coach’s first post must start a fresh epoch'
    )
    assert(
      !(await hc.client.chatEpochs(room.id, 0, { boxesAfter: '0' })).boxes.some(
        box => box.epoch === 1
      ),
      'The coach must lack the older history'
    )
    scene.approver = hc
    scene.recovery = {
      scenario,
      conversationId: room.id,
      oldPosts,
      current: { id: current.id, body: current.body },
      anchor: oldPosts[Math.floor(oldPosts.length / 2)],
      holder: 'Hs'
    }
    const listed = await hc.client.chatConversations()
    const label = dmTitle(
      people.Hc.userId,
      undefined,
      listed.find(row => row.id === room.id)?.people ?? []
    )
    fixture.conversationId = room.id
    fixture.conversationLabel = label
    fixture.scopeName = label
    fixture.scopePill = 'Direct message'
    fixture.targetText = current.body
    fixture.replyText = current.body
    fixture.originalMessageIds = [current.id, current.id]
  }

  if (branch === 'fault-pending-send') {
    const a = await world.provider('A')
    const reader = fixture.reader
    assert(reader != null)
    const context = await send(
      a,
      reader.conversationId,
      'Earlier context for the pending send'
    )
    const reply = await send(
      a,
      reader.conversationId,
      'Reply above the pending send',
      context.id
    )
    scene.pending = {
      conversationId: reader.conversationId,
      replyId: reply.id,
      replyBody: reply.body,
      // Short: Android clears each draft one key at a time inside the hold.
      submittedText: 'Pending send',
      newerText: 'Newer draft'
    }
  }
  if (branch === 'intact-record' || branch === 'intact-compare') {
    // The base fixture's original and reply, one more post, and a peer's
    // image: what the phone shows before an upgrade and must show after it.
    const hs = await world.provider('Hs')
    const third = await send(
      await world.provider('Hc'),
      group,
      'Kept across the upgrade for ' + branch
    )
    const fileName = 'intact-photo.png'
    const picture = await attach(hs, group, {
      bytes: readFileSync(testCardPng(join(out, fileName), 320, 240)),
      contentType: 'image/png',
      fileName,
      width: 320,
      height: 240
    })
    scene.intact = {
      conversationId: group,
      posts: [
        { id: fixture.originalMessageIds[0], body: fixture.targetText },
        { id: fixture.originalMessageIds[1], body: fixture.replyText },
        { id: third.id, body: third.body }
      ],
      attachment: { messageId: picture.id, fileName }
    }
  }
  return { fixture, scene }
}
