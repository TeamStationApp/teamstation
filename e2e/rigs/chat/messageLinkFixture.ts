import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

import { ChatEngine } from '../../../src/app/chat/engine/engine'
import {
  approveLink,
  pendingLinkCode
} from '../../../src/app/chat/engine/links'
import type { OutgoingFile } from '../../../src/app/chat/engine/send'
import {
  type ChatKeyStore,
  recordFromJson,
  recordToJson
} from '../../../src/app/chat/keyRecord'
import { TeamStationClient } from '../../../src/common/api'
import { asUserId } from '../../../src/common/userId'
import type { SeedTablePerson } from '../../../src/test/chatSeedTable'
import { testPasswordKdf } from '../../../src/test/passwordFixtures'
import type { HarnessContext } from '../../core/spec'

interface Account {
  actor: string
  keyFile: string
}

interface Provider {
  person: SeedTablePerson
  engine: ChatEngine
  approve: (code: string, platform: string) => Promise<void>
}

export interface ChatLinkFixture {
  /**
   * The system pickers' public labels for the photo and document
   * `seedPickerMedia` adds to the phone, and its camera's. Absent on the web,
   * where the browser's own file chooser stands in.
   */
  composerPanel?: {
    libraryPhoto: string
    libraryWidth: number
    libraryHeight: number
    documentFolders: string[]
    shutter: string
    acceptPhoto: string
  }
  /** A two-file post by the observer, moved back a week by `messaging-dated`. */
  datedCaptionId?: string
  origin: string
  /** The world's two people, by actor. */
  people: Record<string, SeedTablePerson>
  /** This run's own directory for the chat devices' key records. */
  keysDir: string
  observer: Account
  sender: Account
  conversationId: string
}

/**
 * The `messaging` world: two adults on one team and their direct
 * conversation, seeded on this scenario's stack. Each chat device is this
 * run's own, its keys made the first time a provider starts and kept under
 * the run directory. New test devices link by their displayed code.
 */
export async function fixtureFor(
  ctx: HarnessContext
): Promise<ChatLinkFixture> {
  const world = await ctx.fixture('messaging')
  const keysDir = join(ctx.runDir, 'chat-keys')
  mkdirSync(keysDir, { recursive: true, mode: 0o700 })
  const people: Record<string, SeedTablePerson> = {}
  for (const actor of ['observer', 'sender']) {
    const account = world.accounts[actor]
    assert(account != null, `the messaging world has no ${actor}`)
    people[actor] = {
      userId: asUserId(account.userId),
      name: account.displayName,
      email: account.email,
      password: account.password
    }
  }
  const conversationId = world.ids.conversation
  assert(conversationId != null, 'the messaging world has no conversation')
  return {
    origin: ctx.stack.origin,
    people,
    keysDir,
    observer: { actor: 'observer', keyFile: join(keysDir, 'observer.json') },
    sender: { actor: 'sender', keyFile: join(keysDir, 'sender.json') },
    conversationId
  }
}

/**
 * A two-file caption the observer sent, dated more than a week back by the
 * `messaging-dated` world, for the edit scenario's original.
 */
export async function datedCaption(
  ctx: HarnessContext,
  fixture: ChatLinkFixture,
  author: Provider,
  caption: string
): Promise<string> {
  const files: OutgoingFile[] = [
    {
      bytes: Buffer.from('Practice plan for Thursday.\n'),
      contentType: 'text/plain',
      fileName: 'practice-plan.txt'
    },
    {
      bytes: Buffer.from('Field directions: park behind the dugout.\n'),
      contentType: 'text/plain',
      fileName: 'field-directions.txt'
    }
  ]
  const sent = await author.engine.attach(
    fixture.conversationId,
    files,
    caption
  )
  assert(sent?.mine === true, 'the dated caption must be sent')
  const moved = await ctx.fixture('messaging-dated')
  assert(
    moved.ids.moved.split(',').includes(sent.id),
    'messaging-dated must move the caption back'
  )
  fixture.datedCaptionId = sent.id
  return sent.id
}

// Authentication sessions are each bound to one chat device.
export async function authenticatedActor(
  fixture: ChatLinkFixture,
  account: Account,
  _usage: 'provider' | 'browser'
): Promise<{
  person: SeedTablePerson
  client: TeamStationClient
  token: string
}> {
  const person = fixture.people[account.actor]
  assert(
    person != null && /@(?:[^@]+\.)?example\.(com|test)$/.test(person.email),
    'Expected a synthetic chat account'
  )
  const client = new TeamStationClient({
    baseUrl: fixture.origin + '/api/v1',
    passwordKdf: testPasswordKdf
  })
  const { token } = await client.signInWithPassword(
    person.email,
    person.password
  )
  return { person, client, token }
}

export async function providerFor(
  fixture: ChatLinkFixture,
  account: Account
): Promise<Provider> {
  const { person, client } = await authenticatedActor(
    fixture,
    account,
    'provider'
  )
  const store: ChatKeyStore = {
    exists: async () => existsSync(account.keyFile),
    load: async () =>
      existsSync(account.keyFile)
        ? recordFromJson(readFileSync(account.keyFile, 'utf8'))
        : undefined,
    save: async record => {
      const file = account.keyFile + '.' + randomUUID()
      writeFileSync(file, recordToJson(record), { mode: 0o600, flag: 'wx' })
      renameSync(file, account.keyFile)
    },
    wipe: async () => {
      throw new Error('Expected the synthetic fixture’s own key record')
    }
  }
  const setup = {
    client,
    store,
    userId: person.userId,
    device: { name: 'Chat link test provider', platform: 'web' as const }
  }
  const engine = new ChatEngine(setup)
  try {
    assert.equal(
      await engine.start(),
      'ready',
      'Use the retained provider keys or a fresh synthetic account'
    )
    assert(
      engine.conversations().some(room => room.id === fixture.conversationId),
      'Actor must belong to the synthetic room'
    )
    await engine.open(fixture.conversationId)
    return {
      person,
      engine,
      approve: async (code: string, platform: string) => {
        const requests = (await client.chatLinks()).filter(
          link =>
            link.newDevice.platform === platform &&
            pendingLinkCode(link) === code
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
  } catch (error) {
    engine.stop()
    throw error
  }
}

/**
 * The link preview scenarios' destination: a real public page outside the
 * app's own domain, whose host the app is willing to preview. The app refuses
 * previews of any teamstation.app host, which rules out the stack's pages
 * stand-in. Its copy can change, so a check reads only what is steady: a
 * preview exists, has a title, and points at this host.
 */
export const PREVIEW_URL = 'https://edge.app/'
export const PREVIEW_HOST = 'edge.app'

/** A preview built from `PREVIEW_URL`: a non-empty title and its host. */
export function assertPreviewOfDestination(
  preview: { title?: string; url: string } | undefined
): asserts preview is { title: string; url: string } {
  assert(preview != null, 'The message must carry a link preview')
  assert(
    typeof preview.title === 'string' && preview.title.trim() !== '',
    'The link preview must have a title'
  )
  assert.equal(new URL(preview.url).host, PREVIEW_HOST)
}

/**
 * The page's title as it is served now (`og:title`, else `<title>`), read
 * by the runner, so a check that a message never discloses it needs no copy.
 */
export async function destinationTitle(): Promise<string> {
  const response = await fetch(PREVIEW_URL, {
    signal: AbortSignal.timeout(15000)
  })
  assert(response.ok, PREVIEW_URL + ' answered ' + response.status)
  const html = await response.text()
  const og = /<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i.exec(
    html
  )?.[1]
  const title = og ?? /<title>([^<]+)<\/title>/i.exec(html)?.[1]
  assert(title != null && title.trim() !== '', PREVIEW_URL + ' has no title')
  return title.trim()
}

/**
 * Puts the composer scenario's photo and document on the phone with maestro-d
 * `addMedia`, and answers the system pickers' public labels for them and for
 * the camera. The photo is the newest in the library, so the Photos picker's
 * first tile is it (`tapImportedPhoto`).
 */
export async function seedPickerMedia(
  m: { addMedia: (options: { files: string[] }) => Promise<unknown> },
  platform: 'ios' | 'android',
  photo: { path: string; width: number; height: number },
  document: string
): Promise<NonNullable<ChatLinkFixture['composerPanel']>> {
  await m.addMedia({ files: [photo.path, document] })
  return platform === 'ios'
    ? {
        libraryPhoto: '^Photo, .*',
        libraryWidth: photo.width,
        libraryHeight: photo.height,
        documentFolders: ['^Browse$', '^Recents$'],
        shutter: '^(Take Picture|PhotoCapture)$',
        acceptPhoto: '^(Use Photo|Done)$'
      }
    : {
        libraryPhoto: '^Photo taken.*',
        libraryWidth: photo.width,
        libraryHeight: photo.height,
        documentFolders: ['^Show roots$', '^Downloads$'],
        shutter: '^(Shutter|Take photo|Capture)$',
        acceptPhoto: '^(Done|OK|Accept)$'
      }
}
