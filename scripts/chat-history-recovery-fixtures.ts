/** Disposable fixture preparation; private settings and outputs never enter git. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { Agent, fetch as undiciFetch } from 'undici'

import { ChatEngine, dmTitle } from '../src/app/chat/engine/engine'
import {
  type ChatKeyStore,
  recordFromJson,
  recordToJson
} from '../src/app/chat/keyRecord'
import { TeamStationClient } from '../src/common/api'
import { makeId } from '../src/common/ids'
import { passwordBytes } from '../src/common/passwordProtocol'
import { addEmail } from '../src/server/auth/emails'
import { hashPassword, nativeArgon } from '../src/server/auth/passwords'
import { drainDirty } from '../src/server/chat/reconciler'
import { makeDatabase } from '../src/server/db/database'
import { mintUserId } from '../src/server/users/mintUserId'
import {
  recoveryFixtureEnvironment,
  type RecoveryFixtureOwner,
  requireFixtureFields,
  validateRecoveryOwner
} from '../src/test/chatRecoveryFixtureContract'
import { readSeedTable } from '../src/test/chatSeedTable'
import {
  assembleChat2Fixtures,
  prepareChat2Scene
} from './chat-history-recovery-chat2'
import {
  NATIVE_SCENE_BRANCHES,
  prepareNativeScene
} from './chat-history-recovery-native-scenes'

/**
 * The fixture clients' requests, each on its own connection. A producer can
 * hold the browser for minutes, the API then resets the idle pooled socket,
 * and fetch never retries a POST that meets it.
 */
const freshConnections = new Agent({ pipelining: 0 })
const fixtureFetch = (async (input: string, init?: object) =>
  await undiciFetch(input, {
    ...init,
    dispatcher: freshConnections
  })) as unknown as typeof fetch

function privateJson(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value, null, 2), {
    mode: 0o600,
    flag: 'wx'
  })
}

interface OwnedRelay {
  endpoint: string
  token: string
  audit: string
}

/** The owned relay `CHAT_RECOVERY_RELAY` names, checked against the owner. */
function ownedRelay(owner: RecoveryFixtureOwner): OwnedRelay {
  const relayFile = process.env.CHAT_RECOVERY_RELAY
  assert(
    relayFile != null &&
      resolve(relayFile).startsWith(resolve(owner.artifacts) + '/'),
    'CHAT_RECOVERY_RELAY must name the owned relay settings'
  )
  const ready = JSON.parse(readFileSync(relayFile, 'utf8')) as OwnedRelay & {
    disposable: true
    source: string
    upstream: string
  }
  assert.equal(ready.disposable, true)
  assert.equal(ready.source, owner.source)
  assert.equal(ready.upstream, owner.apiUrl)
  return ready
}

interface FixtureProvider {
  client: TeamStationClient
  engine: ChatEngine
  keyFile: string
  sessionFile: string
}

/**
 * A signed-in synthetic person with a started chat engine whose keys stay in
 * the fixture directory. It never replaces an identity.
 */
async function fixtureProvider(
  apiUrl: string,
  actor: { email: string; password: string; userId: string },
  out: string,
  key: string
): Promise<FixtureProvider> {
  assert(actor.email.endsWith('@chat.example.com'))
  const client = new TeamStationClient({
    baseUrl: apiUrl,
    fetch: fixtureFetch,
    passwordKdf: async (password, parameters) =>
      await nativeArgon(passwordBytes(password), parameters)
  })
  const session = await client.signInWithPassword(actor.email, actor.password)
  assert.equal(
    (await client.whoAmI())?.id,
    actor.userId,
    'API and fixture database disagree'
  )
  const keyFile = join(out, key + '-keys.json')
  const sessionFile = join(out, key + '-session.json')
  privateJson(sessionFile, session)
  const store: ChatKeyStore = {
    exists: async () => existsSync(keyFile),
    load: async () =>
      existsSync(keyFile)
        ? recordFromJson(readFileSync(keyFile, 'utf8'))
        : undefined,
    save: async record => {
      writeFileSync(keyFile, recordToJson(record), { mode: 0o600 })
    },
    wipe: async () => {
      throw new Error('Fixture provider identity replacement is prohibited')
    }
  }
  const engine = new ChatEngine({
    client,
    store,
    userId: actor.userId,
    device: { name: 'Synthetic fixture provider', platform: 'web' }
  })
  assert.equal(await engine.start(), 'ready')
  return { client, engine, keyFile, sessionFile }
}

export async function prepareRecoveryFixture(args: string[]): Promise<string> {
  const { values } = parseArgs({
    args,
    options: {
      runner: { type: 'string' },
      scenario: { type: 'string' },
      surface: { type: 'string' },
      out: { type: 'string' }
    }
  })
  // The browser runners (web, reply, entity) are the harness specs under
  // e2e/tests/messaging/ now, on the chat-recovery world; only the native
  // and chat2 scenes are still produced here.
  assert(
    values.runner != null && ['native', 'chat2'].includes(values.runner),
    'The browser recovery runners are e2e/tests/messaging/ harness specs'
  )
  assert(values.scenario != null && /^[a-zA-Z0-9_-]+$/.test(values.scenario))
  assert(
    values.surface != null && ['web', 'ios', 'android'].includes(values.surface)
  )
  assert(values.out != null)
  assert(
    (values.runner === 'native' &&
      (['default', 'intact'].includes(values.scenario) ||
        NATIVE_SCENE_BRANCHES.some(name => name === values.scenario))) ||
      (values.runner === 'chat2' &&
        ['prepare', 'assemble'].includes(values.scenario)),
    'This scenario requires its specialized fixture producer'
  )
  const ownerFile = process.env.CHAT_RECOVERY_OWNER_FILE
  assert(
    ownerFile != null,
    'CHAT_RECOVERY_OWNER_FILE must name the private disposable server settings'
  )
  const owner = JSON.parse(
    readFileSync(ownerFile, 'utf8')
  ) as RecoveryFixtureOwner
  const git = (...args: string[]): string =>
    execFileSync('git', args, { encoding: 'utf8' }).trim()
  const settings = JSON.parse(readFileSync('serverConfig.json', 'utf8')) as {
    databaseUrl: string
    listenPort: number
    ffmpegPath: string
    space: { endpoint: string }
  }
  validateRecoveryOwner(owner, {
    source: git('rev-parse', 'HEAD'),
    branch: git('branch', '--show-current'),
    databaseUrl: settings.databaseUrl
  })
  assert.equal(
    Number(new URL(owner.apiUrl).port),
    settings.listenPort,
    'Fixture API must be the owned configured server'
  )
  assert.equal(
    git('status', '--porcelain'),
    '',
    'Commit the fixture source before preparation'
  )
  const out = resolve(values.out)
  assert(
    out.startsWith(resolve(owner.artifacts) + '/'),
    'Fixture output must be inside the owned artifact directory'
  )
  if (values.runner === 'chat2' && values.scenario === 'assemble') {
    // The parts recorded on the devices join the existing scene; no reset.
    assert(existsSync(join(out, 'chat2-scene.json')), 'Prepare chat2 first')
    const partsFile = process.env.CHAT2_PARTS_FILE
    assert(partsFile != null, 'CHAT2_PARTS_FILE must name the recorded parts')
    const files = assembleChat2Fixtures({
      out,
      parts: JSON.parse(readFileSync(partsFile, 'utf8'))
    })
    return files[values.surface === 'web' ? 'web-wide' : values.surface]
  }
  assert(!existsSync(out), 'Every scenario needs a new fixture directory')
  mkdirSync(out, { recursive: true, mode: 0o700 })
  privateJson(join(out, 'owner.json'), owner)
  if (values.runner === 'native' && values.scenario === 'intact') {
    assert(values.surface === 'ios' || values.surface === 'android')
    const webFile = process.env.CHAT_RECOVERY_INTACT_WEB_FIXTURE
    assert(
      webFile != null &&
        resolve(webFile).startsWith(resolve(owner.artifacts) + '/')
    )
    const web = JSON.parse(readFileSync(webFile, 'utf8')) as {
      disposable: true
      source: string
      apiUrl: string
      artifacts: string
      seedFile: string
    }
    assert.equal(web.disposable, true)
    assert.equal(web.source, owner.source)
    assert.equal(web.apiUrl, owner.apiUrl)
    assert(resolve(web.artifacts).startsWith(resolve(owner.artifacts) + '/'))
    assert(resolve(web.seedFile).startsWith(resolve(web.artifacts) + '/'))
    const receipt = JSON.parse(
      readFileSync(join(web.artifacts, 'intact-upgrade-results.json'), 'utf8')
    ) as {
      current: { source: string }
      conversationId: string
      actorKey: string
      posts: Array<{ id: string; body: string }>
      attachment: { messageId: string; fileName: string }
      safetyWordsUnchanged: boolean
      encryptedMessagesUnchanged: boolean
      imageDecodedOnBothVersionsAndRestart: boolean
      freshBoundaries: number
    }
    assert.equal(receipt.current.source, owner.source)
    assert(
      receipt.safetyWordsUnchanged &&
        receipt.encryptedMessagesUnchanged &&
        receipt.imageDecodedOnBothVersionsAndRestart
    )
    assert.equal(receipt.freshBoundaries, 0)
    assert.equal(receipt.posts.length, 4)
    const people = readSeedTable(readFileSync(web.seedFile, 'utf8'))
    const actor = people[receipt.actorKey]
    assert(actor?.email.endsWith('@chat.example.com'))
    const api = new TeamStationClient({
      baseUrl: owner.apiUrl,
      fetch: fixtureFetch,
      passwordKdf: async (password, parameters) =>
        await nativeArgon(passwordBytes(password), parameters)
    })
    await api.signInWithPassword(actor.email, actor.password)
    const conversation = (await api.chatConversations()).find(
      row => row.id === receipt.conversationId
    )
    assert(conversation != null)
    const messages = await api.chatMessages(conversation.id)
    assert.deepEqual(
      messages.filter(row => row.kind === 'post').map(row => row.id),
      receipt.posts.map(row => row.id)
    )
    const epochs = await api.chatEpochs(conversation.id, 0)
    assert.equal(epochs.epochs.length, 1)
    assert.equal(epochs.epochs[0].chainBreak, false)
    const label = dmTitle(actor.userId, undefined, conversation.people ?? [])
    const fixture = {
      synthetic: true,
      disposable: true,
      appId: 'app.teamstation.app',
      scheme: 'teamstation',
      apiUrl: owner.apiUrl,
      conversationId: conversation.id,
      conversationLabel: label,
      scopeName: label,
      scopePill: 'Direct message',
      targetText: receipt.posts[0].body,
      replyText: receipt.posts[1].body,
      originalMessageIds: receipt.posts.map(row => row.id),
      draft: 'Retained history draft',
      probePost: 'Retained history probe',
      orientationPolicy: 'portrait-only',
      actor,
      peers: (conversation.people ?? [])
        .filter(person => person.userId !== actor.userId)
        .map(person => ({ userId: person.userId }))
    }
    requireFixtureFields(fixture, [
      'actor.userId',
      'actor.email',
      'actor.password',
      'conversationId',
      'targetText',
      'replyText',
      'originalMessageIds'
    ])
    privateJson(join(out, 'fixture.json'), fixture)
    privateJson(join(out, 'intact.json'), {
      synthetic: true,
      actorUserId: actor.userId,
      conversationId: conversation.id,
      posts: receipt.posts,
      attachment: receipt.attachment
    })
    const link = join(out, 'link-request.json')
    const env = {
      TS_CHAT_WEB_URL: owner.webUrl,
      TS_CHAT_API_URL: owner.apiUrl,
      CHAT_UI_SEED_FILE: web.seedFile,
      CHAT_UI_ARTIFACTS: out,
      CHAT_UI_NATIVE_FIXTURE_FILE: join(out, 'fixture.json'),
      CHAT_UI_NATIVE_RESULTS: join(out, 'results'),
      CHAT_UI_NATIVE_LINK_REQUEST: link,
      CHAT_UI_LOCKED_LINK_REQUEST: link,
      CHAT_UI_NATIVE_STAGE: 'M4',
      CHAT_UI_NATIVE_DISPOSABLE: '1',
      CHAT_PLATFORM: values.surface,
      CHAT_UI_LOCKED_ACTOR: receipt.actorKey,
      CHAT_UI_LOCKED_CONVERSATION: conversation.id,
      CHAT_UI_LOCKED_ORIGINAL: receipt.posts[0].id,
      CHAT_UI_LOCKED_ORIGINAL_BODY: receipt.posts[0].body,
      CHAT_UI_PROFILE_DIR: join(web.artifacts, 'profiles', 'holder'),
      CHAT_RECOVERY_INTACT_FIXTURE: join(out, 'intact.json'),
      CHAT_RECOVERY_INTACT_RECORD: join(out, 'baseline.json'),
      CHAT_RECOVERY_FIXTURE_SOURCE: owner.source
    }
    const path = join(out, 'env.sh')
    writeFileSync(path, recoveryFixtureEnvironment(env), {
      mode: 0o600,
      flag: 'wx'
    })
    return path
  }
  const reset = execFileSync('/bin/bash', ['scripts/chat-e2e-reset.sh', out], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024
  })
  writeFileSync(
    join(out, 'prepare.log'),
    '$ scripts/chat-e2e-reset.sh <owned fixture directory>\n' + reset,
    { mode: 0o600 }
  )
  const people = readSeedTable(readFileSync(join(out, 'seed.txt'), 'utf8'))
  if (values.runner === 'chat2') {
    assert.equal(values.scenario, 'prepare')
    const applicationSource = process.env.CHAT2_SOURCE
    assert(
      applicationSource != null && /^[a-f0-9]{40}$/.test(applicationSource),
      'CHAT2_SOURCE must name the built application commit'
    )
    const db = makeDatabase(settings.databaseUrl)
    try {
      return await prepareChat2Scene({
        ownershipId: 'chathistoryrecovery-chat2',
        out,
        apiUrl: owner.apiUrl,
        webUrl: process.env.CHAT2_WEB_URL ?? 'http://127.0.0.1:8312',
        mediaUrl: new URL(settings.space.endpoint).origin,
        databaseUrl: settings.databaseUrl,
        applicationSource,
        ffmpeg: settings.ffmpegPath,
        db,
        people,
        provider: async (person, key) =>
          await fixtureProvider(owner.apiUrl, person, out, key)
      })
    } finally {
      await db.destroy()
    }
  }
  const providers: Record<string, FixtureProvider> = {}
  try {
    for (const key of ['Ha', 'Hc', 'Hs', 'A', 'B'])
      providers[key] = await fixtureProvider(
        owner.apiUrl,
        people[key],
        out,
        key
      )
    const actor = providers.Hc
    let conversation = (await actor.client.chatConversations()).find(
      row => row.title === 'Hawks Members'
    )
    const deadline = Date.now() + 30000
    while (conversation == null && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 200))
      conversation = (await actor.client.chatConversations()).find(
        row => row.title === 'Hawks Members'
      )
    }
    assert(conversation != null, 'Seeded chat membership did not reconcile')
    const original = await actor.engine.sendText(
      conversation.id,
      'Original message for ' + values.scenario
    )
    assert(original != null)
    await providers.Hs.engine.open(conversation.id)
    const reply = await providers.Hs.engine.sendText(
      conversation.id,
      'Reply for ' + values.scenario,
      { quoteId: original.id }
    )
    assert(reply != null)
    const dm = await actor.client.createDm([people.A.userId])
    const other = await actor.engine.sendText(
      dm.id,
      'Independent chat for ' + values.scenario
    )
    assert(other != null)
    const scene = await prepareNativeScene({
      branch: values.scenario === 'default' ? 'core' : values.scenario,
      platform: values.surface === 'android' ? 'android' : 'ios',
      out,
      ffmpeg: settings.ffmpegPath,
      people,
      providers,
      admin: async () =>
        await fixtureProvider(owner.apiUrl, people.S, out, 'S'),
      chat117World: async () => {
        const db = makeDatabase(settings.databaseUrl)
        try {
          await db
            .updateTable('leagues')
            .set({ name: 'Harbor League' })
            .where('name', '=', 'QPLL')
            .execute()
          const hawks = (
            await db
              .selectFrom('teams')
              .select(['id'])
              .where('name', '=', 'Hawks')
              .executeTakeFirstOrThrow()
          ).id
          const ids: string[] = []
          const accounts: Array<{
            userId: string
            email: string
            password: string
            key: string
          }> = []
          for (const [first, last] of [
            ['Lou', 'Gehrig'],
            ['Willie', 'Mays']
          ]) {
            const id = mintUserId()
            const password = randomBytes(24).toString('base64url')
            const email = `chat117-${first.toLowerCase()}@chat.example.com`
            await db
              .insertInto('users')
              .values({
                id,
                display_name: first + ' ' + last,
                first_name: first,
                last_name: last,
                password_hash: await hashPassword(password),
                login_enabled: true,
                is_admin: false,
                onboarding_step: 'complete',
                onboarding_completed_at: new Date(),
                birth_year: null,
                birth_month: null
              })
              .execute()
            await db
              .insertInto('memberships')
              .values({
                id: makeId('membership'),
                user_id: id,
                team_id: hawks,
                role: 'member',
                is_player: false
              })
              .execute()
            const added = await addEmail(db, id, email, {
              isPrimary: true,
              source: 'manual',
              verifiedAt: new Date()
            })
            assert(added.heldBy == null, 'Synthetic address already taken')
            ids.push(id)
            accounts.push({ userId: id, email, password, key: first })
          }
          await drainDirty(db, new Date())
          // Each has a chat identity, as a person with safety words does.
          for (const account of accounts) {
            const provider = await fixtureProvider(
              owner.apiUrl,
              account,
              out,
              account.key
            )
            provider.engine.stop()
            await provider.engine.idle()
          }
          return { lou: ids[0], willie: ids[1] }
        } finally {
          await db.destroy()
        }
      },
      setLao: async () => {
        const league = /^QPLL (\S+)/m.exec(
          readFileSync(join(out, 'seed.txt'), 'utf8')
        )?.[1]
        assert(league != null, 'The disposable fixture must name its league')
        const admin = new TeamStationClient({
          baseUrl: owner.apiUrl,
          fetch: fixtureFetch,
          passwordKdf: async (password, parameters) =>
            await nativeArgon(passwordBytes(password), parameters)
        })
        await admin.signInWithPassword(people.L.email, people.L.password)
        assert(await admin.setSafesport(league, true))
      },
      group: {
        id: conversation.id,
        replyId: reply.id,
        replyBody: reply.body ?? ''
      },
      other: { id: dm.id },
      relay:
        process.env.CHAT_RECOVERY_RELAY == null ? undefined : ownedRelay(owner)
    })
    const fixture = {
      ...scene.fixture,
      synthetic: true,
      disposable: true,
      appId: 'app.teamstation.app',
      scheme: 'teamstation',
      apiUrl: owner.apiUrl,
      conversationId: conversation.id,
      conversationLabel: 'Hawks Members',
      scopeName: 'Hawks',
      scopePill: 'Team Members',
      targetText: original.body,
      replyText: reply.body,
      originalMessageIds: [original.id, reply.id],
      draft: 'Retained draft for ' + values.scenario,
      probePost: 'Acknowledged post for ' + values.scenario,
      orientationPolicy: 'portrait-only',
      actor: people.Hc,
      peers: [people.Hs, people.A].map(person => ({ userId: person.userId })),
      reader: {
        conversationId: dm.id,
        conversationLabel: dmTitle(
          people.Hc.userId,
          undefined,
          dm.people ?? []
        ),
        messageId: other.id,
        body: other.body
      },
      initialPreferences: { pinned: false, muted: false },
      initialMessagePinned: false
    }
    requireFixtureFields(fixture, [
      'actor.userId',
      'actor.email',
      'actor.password',
      'conversationId',
      'targetText',
      'replyText',
      'originalMessageIds',
      'reader.conversationId',
      'reader.messageId'
    ])
    const messages = await actor.client.chatMessages(conversation.id)
    assert(
      messages.some(message => message.id === original.id) &&
        messages.some(message => message.id === reply.id),
      'Prepared encrypted messages must exist through the actual authorized API'
    )
    privateJson(join(out, 'fixture.json'), fixture)
    privateJson(
      join(out, 'providers.json'),
      Object.fromEntries(
        Object.entries(providers).map(([key, provider]) => [
          key,
          {
            ...people[key],
            keyFile: provider.keyFile,
            sessionFile: provider.sessionFile
          }
        ])
      )
    )
    privateJson(join(out, 'scene.json'), {
      source: owner.source,
      runner: values.runner,
      scenario: values.scenario,
      surface: values.surface,
      conversationId: conversation.id,
      originalId: original.id,
      originalBody: original.body,
      replyId: reply.id,
      replyBody: reply.body,
      otherConversationId: dm.id
    })
    const env = {
      TS_CHAT_WEB_URL: owner.webUrl,
      TS_CHAT_API_URL: owner.apiUrl,
      CHAT_UI_SEED_FILE: join(out, 'seed.txt'),
      CHAT_UI_ARTIFACTS: out,
      CHAT_UI_NATIVE_FIXTURE_FILE: join(out, 'fixture.json'),
      CHAT_UI_NATIVE_ARTIFACTS: out,
      CHAT_UI_NATIVE_RESULTS: join(out, 'results'),
      CHAT_UI_NATIVE_LINK_REQUEST: join(out, 'link-request.json'),
      CHAT_UI_NATIVE_STAGE: 'M4',
      CHAT_UI_NATIVE_DISPOSABLE: '1',
      CHAT_PLATFORM: values.surface,
      CHAT_UI_PROFILE_DIR: join(out, 'profiles', 'Hc'),
      CHAT_UI_PEER_PROFILE_DIR: join(out, 'profiles', 'Hs'),
      CHAT_UI_CONVERSATION: conversation.id,
      CHAT_UI_MESSAGE: original.id,
      CHAT_UI_TARGET_TEXT: original.body ?? '',
      CHAT_RECOVERY_FIXTURE_SOURCE: owner.source,
      ...scene.env
    }
    const path = join(out, 'env.sh')
    writeFileSync(path, recoveryFixtureEnvironment(env), {
      mode: 0o600,
      flag: 'wx'
    })
    return path
  } finally {
    for (const provider of Object.values(providers)) provider.engine.stop()
    await Promise.all(
      Object.values(providers).map(async provider => {
        await provider.engine.idle()
      })
    )
  }
}

if (
  process.argv[1] != null &&
  resolve(process.argv[1]) === resolve(__filename)
) {
  prepareRecoveryFixture(process.argv.slice(2))
    .then(path => {
      console.log(path)
    })
    .catch((error: unknown) => {
      // Authentication and database exceptions may carry fixture credentials:
      // the cause goes to the private fixture directory, with the seed's
      // passwords withheld, and never to the console.
      const args = process.argv.slice(2)
      const out = args[args.indexOf('--out') + 1]
      if (out != null && existsSync(join(out, 'owner.json'))) {
        let text = String((error as Error).stack ?? error)
        const seed = join(out, 'seed.txt')
        if (existsSync(seed))
          for (const person of Object.values(
            readSeedTable(readFileSync(seed, 'utf8'))
          ))
            text = text.split(person.password).join('[withheld]')
        writeFileSync(join(out, 'prepare-error.txt'), text.slice(0, 4000), {
          mode: 0o600
        })
      }
      console.error(
        'Fixture preparation failed; no runner should start. Inspect the private preparation log.'
      )
      process.exitCode = 1
    })
}
