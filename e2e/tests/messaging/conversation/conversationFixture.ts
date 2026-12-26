/**
 * The conversation scenarios' fixture on a pool stack: the `conversation`
 * world's people and chats, and the history its chat engines write as
 * providers. Each person's chat keys are this run's own, under its run
 * directory. `ConversationAccess` answers the scenarios' fixture actions
 * with what the stack has: setup statements, providers, the fault server's
 * request rules and recording (`fault`, `clear-fault` and `snapshot`, through
 * `fixtureProxy`) and, in the browser, the page's own media requests. Asked
 * for `historyStress`, it also writes E11's cold multi-page history and its
 * empty room.
 */
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

import { PNG } from 'pngjs'

import type { MessageView } from '../../../../src/app/chat/engine/apply'
import { ChatEngine } from '../../../../src/app/chat/engine/engine'
import { approveLink, rotatePuk } from '../../../../src/app/chat/engine/links'
import {
  type ChatKeyStore,
  recordFromJson,
  recordToJson
} from '../../../../src/app/chat/keyRecord'
import { personInitialsOf } from '../../../../src/app/components/initials'
import { TeamStationClient } from '../../../../src/common/api'
import { asUserId } from '../../../../src/common/userId'
import {
  type IdentityFullWidthManifest,
  TARGET_BODY as I2_TARGET_BODY,
  WORLD as IDENTITY_WORLD
} from '../../../../src/server/dev/fixtures/identityFullWidthData'
import { testPasswordKdf } from '../../../../src/test/passwordFixtures'
import { BlockedError } from '../../../core/result'
import type { HarnessContext } from '../../../core/spec'
import type { HTTPRequest, Page } from '../../../core/web'
import type {
  Chat2ControlAction,
  Chat2Fixture,
  Chat2Message,
  Chat2Surface
} from '../../../fixtures/chat2Fixture'
import { PHONE_SCHEME } from '../../../rigs/app/pointAtStack'
import { fixtureProxy } from '../../../rigs/chat/fixtureProxy'
import {
  chatKeyFile,
  I2_ACTORS,
  i2Actor,
  i2Fixture,
  type I2Provider
} from '../../../rigs/chat/identityFullWidth'
import { postOwnNoteWithReply } from '../../../rigs/chat/ownNoteReply'
import { stackFetch } from '../../../rigs/chat/stackFetch'
import type {
  ConversationAccess,
  ConversationPeer
} from './conversationScenarios'

/** The conversation world's name, whose people the scenarios run as. */
const CONVERSATION_WORLD = 'conversation'

/** The fixture's people by the keys the scenarios name them with. */
const ACTORS: Record<string, string> = {
  viewer: 'viewer',
  // A second session of the viewer, as another of the person's devices.
  viewerAgain: 'viewer',
  peer: 'peer',
  jordanAvery: 'jordanAvery',
  jordanAbbott: 'jordanAbbott',
  switcher: 'switcher',
  // The holder of the locked chat's keys, as E8 names it.
  Ec: 'holder',
  locked: 'locked',
  // E8's authorization probe: a former DM member, and the youth's coach.
  former: 'former',
  coach: 'coach',
  // E1's avatar probe: a viewer whose list holds the three pictures' DMs.
  avatarViewer: 'avatarViewer'
}

type Conversation = Chat2Fixture['conversations']['group']

interface Message extends Chat2Message {
  view: MessageView
}

export interface ConversationRun {
  f: Chat2Fixture
  access: ConversationAccess
  /** Why the stack's Space refused the world's pictures, when it did. */
  picturesFailure?: string
  /** Lets the browser's own media requests answer `snapshot` `media`. */
  observe: (page: Page) => void
  close: () => void
}

/** A 160×120 PNG, its left half magenta and its right half green: the photo marker. */
function markerPhoto(path: string): string {
  const png = new PNG({ width: 160, height: 120 })
  for (let y = 0; y < 120; y++)
    for (let x = 0; x < 160; x++) {
      const at = (y * 160 + x) * 4
      const left = x < 80
      png.data[at] = left ? 230 : 30
      png.data[at + 1] = left ? 40 : 210
      png.data[at + 2] = left ? 200 : 70
      png.data[at + 3] = 255
    }
  const bytes = PNG.sync.write(png)
  writeFileSync(path, bytes, { mode: 0o600 })
  return createHash('sha256').update(bytes).digest('hex')
}

/** What a run writes beyond the history every scenario shares. */
export interface ConversationRunOptions {
  /** E11's cold multi-page history and its empty room, about 640 encrypted operations. */
  historyStress?: boolean
  /** The check's method: I2 also seeds and lays over the identity-full-width world. */
  method?: string
}

/**
 * Seeds the world and writes its history, then answers the scenarios'
 * fixture for `surface`. Each scenario has its own run, so nothing here is
 * shared with another. For `options.method` I2 it also seeds the
 * `identity-full-width` world and lays its viewer and legacy peer over the
 * fixture (`i2Fixture`); every other method sees the conversation world's.
 */
export async function conversationRun(
  ctx: HarnessContext,
  surface: Chat2Surface,
  appId: string,
  physical: boolean,
  options: ConversationRunOptions = {}
): Promise<ConversationRun> {
  const world = await ctx.fixture(CONVERSATION_WORLD)
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('this stack has no control routes for its database')
  const origin = ctx.stack.origin.replace(/\/$/, '')
  const keysDir = join(ctx.runDir, 'chat-keys')
  mkdirSync(keysDir, { recursive: true, mode: 0o700 })
  type Person = (typeof world.accounts)[string]
  const account = (key: string): Person => {
    const found = world.accounts[ACTORS[key] ?? key]
    assert(found != null, `the conversation world has no ${key}`)
    return found
  }
  const signIn = async (
    person: Person,
    signal?: AbortSignal
  ): Promise<TeamStationClient> => {
    const client = new TeamStationClient({
      baseUrl: origin + '/api/v1',
      // A busy stack can answer later than the app's 10 s offline deadline.
      requestDeadlineMs: 60_000,
      fetch: stackFetch,
      passwordKdf: testPasswordKdf,
      ...(signal == null
        ? {}
        : {
            fetch: async (
              input: Parameters<typeof fetch>[0] | URL,
              init?: Parameters<typeof fetch>[1]
            ) => {
              signal.throwIfAborted()
              return await stackFetch(input, {
                ...init,
                signal:
                  init?.signal == null
                    ? signal
                    : AbortSignal.any([signal, init.signal])
              })
            }
          })
    })
    await client.signInWithPassword(person.email, person.password)
    assert(
      (await client.whoAmI())?.id === person.userId,
      'API session belongs to another person'
    )
    return client
  }
  const signedIn = async (
    key: string,
    signal?: AbortSignal
  ): Promise<TeamStationClient> => await signIn(account(key), signal)
  const open: ConversationPeer[] = []
  const enrol = async (
    person: Person,
    keyFile: string,
    signal?: AbortSignal
  ): Promise<ConversationPeer> => {
    const client = await signIn(person, signal)
    const kept: { identity?: string } = {}
    const store: ChatKeyStore = {
      exists: async () => existsSync(keyFile),
      load: async () =>
        existsSync(keyFile)
          ? recordFromJson(readFileSync(keyFile, 'utf8'))
          : undefined,
      save: async record => {
        assert(
          record.userId === person.userId &&
            (kept.identity == null || record.identity?.id === kept.identity),
          'Refuse provider identity replacement'
        )
        const file = keyFile + '.' + randomUUID()
        writeFileSync(file, recordToJson(record), { mode: 0o600, flag: 'wx' })
        renameSync(file, keyFile)
      },
      wipe: async () => {
        throw new Error('A provider keeps its own keys')
      }
    }
    const setup = {
      client,
      store,
      userId: asUserId(person.userId),
      device: { name: 'Conversation test provider', platform: 'web' as const }
    }
    let engine = new ChatEngine(setup)
    assert.equal(await engine.start(), 'ready', 'Provider must be ready')
    signal?.throwIfAborted()
    kept.identity = (await store.load(person.userId))?.identity?.id
    const handle: ConversationPeer = {
      client,
      get engine() {
        return engine
      },
      rotateUserKey: async () => {
        engine.stop()
        const current = await store.load(person.userId)
        assert(current != null, 'Existing provider record required')
        const rotated = await rotatePuk(setup, current)
        engine = new ChatEngine(setup)
        assert.equal(await engine.start(), 'ready')
        const last = rotated.puks.at(-1)
        assert(last != null, 'Rotated generation required')
        return last.generation
      },
      approvePending: async () => {
        const record = await store.load(person.userId)
        assert(record != null, 'Provider record required')
        for (const link of await client.chatLinks()) {
          signal?.throwIfAborted()
          await approveLink(setup, record, link)
        }
      },
      close: () => {
        engine.stop()
      }
    }
    open.push(handle)
    return handle
  }
  const peer = async (
    key: string,
    signal?: AbortSignal
  ): Promise<ConversationPeer> =>
    await enrol(
      account(key),
      chatKeyFile(keysDir, CONVERSATION_WORLD, ACTORS[key] ?? key),
      signal
    )
  // I2's own pair, over the identity-full-width world once it is seeded.
  let i2:
    | {
        account: (key: string) => Person
        peer: (key: string, signal?: AbortSignal) => Promise<ConversationPeer>
      }
    | undefined

  // A failure while the history is written stops the engines already open.
  let built = false
  try {
    // The history, written by the people's own engines.
    const ids = world.ids
    const viewer = await peer('viewer')
    const sender = await peer('peer')
    const holder = await peer('Ec')
    const post = async (
      who: ConversationPeer,
      conversation: string,
      body: string,
      options: Parameters<ChatEngine['sendText']>[2] = {}
    ): Promise<Message> => {
      await who.engine.open(conversation)
      const sent = await who.engine.sendText(conversation, body, options)
      assert(sent?.seq != null, 'The history post must be sent')
      return {
        id: sent.id,
        seq: sent.seq,
        body,
        authorId: sent.senderUserId,
        view: sent
      }
    }
    const message = ({ view: _view, ...rest }: Message): Chat2Message => rest
    const group = ids.group
    const oldest = await post(
      sender,
      group,
      'Division opener notes are posted.'
    )
    // Enough earlier posts that the oldest is pages back: more than the
    // engine's first page of 100, so opening at the latest leaves it unloaded.
    for (let index = 1; index <= 110; index++)
      await post(
        index % 3 === 0 ? viewer : sender,
        group,
        `Practice note ${index}: bring water and a glove.`
      )
    // Taller than a phone's reader and the wide page's cut to 600 px (about
    // 990 px at 390 wide, 620 px on the wide page), so a source can extend past
    // the reader; shorter than the full wide reader (about 770 px), where its
    // actions must show beside it.
    const long = await post(
      sender,
      group,
      [
        'Tournament weekend plan.',
        'Saturday: warmups at eight on field two, first pitch at nine.',
        'Sunday: bracket games from ten; check the board for the time.',
        'Carpools leave the north lot half an hour before each start.',
        'Bring both jerseys, sunscreen, a chair and a full water bottle.',
        'Parents: the snack sign-up closes on Thursday evening.',
        'Pitchers: no more than forty pitches on Saturday, rest on Sunday.',
        'Catchers bring their own gear bag; the team set stays at the shed.',
        'Batting helmets are checked at the gate, so label yours tonight.',
        'The dugout is ours from thirty minutes before each first pitch.',
        'Lunch on Saturday is in the pavilion between the second and third games.',
        'If it rains, the indoor cage opens at eight and the schedule moves back.',
        'Scorebooks go to the table after each game for the bracket sheet.',
        'Siblings are welcome in the stands, not in the dugout or bullpen.',
        'Thank you all for driving, cooking and cheering this season.'
      ].join('\n')
    )
    const photo = join(ctx.runDir, 'synthetic-practice-tiles.png')
    const photoSha = markerPhoto(photo)
    await sender.engine.open(group)
    const attached = await sender.engine.attach(
      group,
      [
        {
          bytes: readFileSync(photo),
          contentType: 'image/png',
          fileName: 'Synthetic practice tiles.png'
        }
      ],
      'Field layout for Saturday'
    )
    assert(attached?.seq != null, 'The photo post must be sent')
    const file: Chat2Message = {
      id: attached.id,
      seq: attached.seq,
      body: 'Field layout for Saturday',
      authorId: attached.senderUserId
    }
    const incoming = await post(
      sender,
      group,
      'Who can bring the pitching net?'
    )
    // One peer reply quoting the viewer's own note, right after it: a native
    // run reaches the note through that reply.
    const { outgoing } = await postOwnNoteWithReply(
      async (who, body, options) => await post(who, group, body, options),
      { viewer, peer: sender, body: 'I can bring the pitching net.' }
    )
    const target = await post(sender, group, 'Batting order is up.')
    for (const body of [
      'Thanks, see everyone Saturday.',
      'Rain plan is the indoor cage.',
      'Gate code is on the team page.'
    ])
      await post(sender, group, body)
    // Room below the reader rows: a wheel or swipe step down from them must
    // not reach the end of the history, or coming back up cannot match it.
    for (let index = 1; index <= 6; index++)
      await post(
        sender,
        group,
        `Weekend reminder ${index}.\nCheck the schedule before you leave.`
      )
    // The attention loop's room: the viewer's own original and a reader anchor,
    // with earlier posts above them, so a reader at the anchor can still
    // scroll toward older posts.
    for (let index = 1; index <= 12; index++)
      await post(sender, ids.attention, `Loop prelude ${index}.`)
    const ownOriginal = await post(
      viewer,
      ids.attention,
      'Loop note: who has the field keys?'
    )
    const readerAnchor = await post(
      sender,
      ids.attention,
      'Reading loop anchor message.'
    )
    for (let index = 1; index <= 8; index++)
      await post(sender, ids.attention, `Loop spacer ${index}.`)
    // The locked chat's history, written before its other member has a key.
    const lockedMessage = await post(
      holder,
      ids.locked,
      'Locked history note for the new member.'
    )
    // One personal pin, on the oldest post pages back, so the conversation
    // shows its pinned band from the start, as the legacy suite's earlier
    // checks left it; the pin checks toggle relative to it.
    await viewer.client.pinChatMessage(group, oldest.id, true)
    const view = await viewer.engine.open(group)
    const listed = async (
      who: ConversationPeer,
      id: string
    ): Promise<Conversation & { identityLabel: string }> => {
      const row = (await who.client.chatConversations()).find(c => c.id === id)
      assert(row != null, 'The person must list the conversation')
      const title =
        row.kind === 'dm'
          ? (row.title ?? '')
          : (row.scopeName ?? row.title ?? '')
      return { id, title, identityLabel: title }
    }
    const memberOf = (
      member: (typeof view.members)[number]
    ): NonNullable<Chat2Fixture['members']>[number] => ({
      userId: asUserId(member.userId),
      name: member.shortName,
      role: member.label,
      search: member.shortName
    })
    const members = [...view.members]
      .sort(
        (a, b) =>
          Number(b.shortName.startsWith('Jordan')) -
          Number(a.shortName.startsWith('Jordan'))
      )
      .map(memberOf)
    const viewerName =
      view.members.find(member => member.userId === account('viewer').userId)
        ?.shortName ?? account('viewer').displayName
    // The recorded read cursors `restore-attention` sets back.
    const cursors = new Map<string, number>()
    for (const id of [group, ids.attention]) {
      const reads = await viewer.client.chatReads(id)
      cursors.set(
        id,
        reads.find(read => read.userId === account('viewer').userId)?.seq ?? 0
      )
    }
    const stress =
      options.historyStress === true
        ? await writeHistoryStress(viewer, holder, account, post, photo)
        : undefined
    if (stress != null) cursors.set(stress.room, stress.history.readCursor)
    const actors: Chat2Fixture['actors'] = {}
    for (const key of Object.keys(ACTORS)) {
      const person = account(key)
      actors[key] = {
        userId: asUserId(person.userId),
        email: person.email,
        password: person.password,
        accountLabel: 'Account, ' + person.displayName,
        provider: undefined
      }
    }
    // E1's avatar probe, where the world kept its pictures in the stack's
    // Space: each DM as the avatar viewer lists it, by the name its tile
    // shows, whose initials a missing or broken picture falls back to.
    let avatarProbe: Chat2Fixture['avatarProbe']
    if (ids.pictures === 'stored') {
      const listing = await (await signedIn('avatarViewer')).chatConversations()
      const dm = (
        role: string
      ): { conversation: Conversation; initials: string } => {
        const row = listing.find(c => c.id === ids[role])
        assert(row != null, `The avatar viewer must list the ${role} DM`)
        const name =
          row.people.find(person => !person.left)?.shortName ??
          account(role).displayName
        return {
          conversation: { id: row.id, title: name, identityLabel: name },
          initials: personInitialsOf(name)
        }
      }
      const broken = dm('avatarBroken')
      const none = dm('avatarNone')
      avatarProbe = {
        viewer: 'avatarViewer',
        photoConversation: dm('avatarPhoto').conversation,
        initialsConversation: none.conversation,
        brokenConversation: broken.conversation,
        initials: none.initials,
        brokenInitials: broken.initials
      }
    }
    const device = {
      id: 'hub-phone',
      name: 'hub phone',
      owned: true as const,
      driver: 'devicelab',
      physical
    }
    let f = {
      schema: 1,
      synthetic: true,
      disposable: true,
      localOnly: true,
      ownershipId: 'conversation-' + world.nonce,
      appId,
      scheme: PHONE_SCHEME,
      apiUrl: origin + '/api/v1',
      webUrl: origin,
      allowedOrigins: [origin],
      actors,
      viewers: { [surface]: 'viewer' },
      scenarioViewers: {},
      switchActor: 'switcher',
      peer: 'peer',
      sameUserPeer: 'viewerAgain',
      scenarioPeers: {},
      readOnlyViewer: 'viewer',
      formerActor: 'former',
      ...(avatarProbe == null ? {} : { avatarProbe }),
      authorization: {
        playerIds: [asUserId(account('youth').userId)],
        acceptedAdult: asUserId(account('guardian').userId),
        asker: 'coach'
      },
      lockedCases: {
        [surface]: {
          viewer: 'locked',
          conversation: await listed(holder, ids.locked),
          message: message(lockedMessage),
          generation: '1'
        }
      },
      controls: {
        attentionLoading: 'chat-attention-loading',
        attentionRetry: 'chat-attention-retry',
        jumpRetry: 'chat-history-jump-retry'
      },
      conversations: {
        group: await listed(viewer, group),
        dm: await listed(viewer, ids.dm),
        empty: await listed(viewer, ids.empty),
        readOnly: await listed(viewer, ids.readOnly),
        attention: await listed(viewer, ids.attention),
        switch: await listed(sender, ids.switch),
        ...(stress == null
          ? {}
          : {
              attentionStress: await listed(viewer, stress.room),
              // The title is a placeholder no surface shows: an empty DM may
              // not be listed yet, so it is not read from the list. Find
              // this room by its id, never by its title.
              attentionEmpty: {
                id: stress.empty,
                title: 'Empty attention',
                identityLabel: 'Empty attention'
              }
            }),
        // The former member lists it no longer; it is titled with their name.
        former: {
          id: ids.former,
          title: account('former').displayName,
          identityLabel: account('former').displayName
        }
      },
      messages: {
        target: message(target),
        long: message(long),
        incoming: message(incoming),
        outgoing: message(outgoing),
        file,
        oldest: message(oldest)
      },
      members,
      ...(stress == null ? {} : { historyStress: stress.history }),
      files: {
        synthetic: true,
        photo,
        label: 'Synthetic practice tiles.png',
        sha256: photoSha,
        nativePicker: {
          ios: [{ text: '^Photo, .*', index: 0 }],
          android: [{ text: '^Photo taken.*', index: 0 }]
        }
      },
      devices: { ios: device, android: device },
      bindings: {},
      cleanupServices: false,
      matrix: []
    } as unknown as Chat2Fixture

    // I2: the identity-full-width world's viewer, enrolled as its own
    // provider before the browser links, and its legacy peer, who writes
    // the target. Each keeps its keys under the world's own directory, so
    // no file is a conversation person's.
    if (options.method === 'I2') {
      const identity = (await ctx.fixture(
        IDENTITY_WORLD
      )) as IdentityFullWidthManifest
      mkdirSync(join(keysDir, IDENTITY_WORLD), { recursive: true, mode: 0o700 })
      const i2Account = (key: string): Person => {
        const name = i2Actor('I2', key)
        const found = name == null ? undefined : identity.accounts[name]
        assert(found != null, `the ${IDENTITY_WORLD} world has no ${key}`)
        return found
      }
      const i2KeyFile = (key: string): string =>
        chatKeyFile(keysDir, IDENTITY_WORLD, I2_ACTORS[key])
      i2 = {
        account: i2Account,
        peer: async (key, signal) =>
          await enrol(i2Account(key), i2KeyFile(key), signal)
      }
      const providers: Record<string, I2Provider> = {}
      const enrolled: Record<string, ConversationPeer> = {}
      // The viewer first, so the peer's target is granted to it.
      for (const key of ['viewer', 'legacyPeer']) {
        const handle = await i2.peer(key)
        const keyFile = i2KeyFile(key)
        const sessionFile = keyFile.replace(/\.json$/, '.session.json')
        writeFileSync(
          sessionFile,
          JSON.stringify({ token: handle.client.token }),
          { mode: 0o600 }
        )
        providers[key] = { keyFile, sessionFile }
        enrolled[key] = handle
      }
      const i2Group = identity.ids.group
      const i2Target = await post(enrolled.legacyPeer, i2Group, I2_TARGET_BODY)
      const i2View = await enrolled.viewer.engine.open(i2Group)
      f = i2Fixture(f, identity, {
        viewer: providers.viewer,
        peer: providers.legacyPeer,
        target: message(i2Target),
        members: i2View.members.map(memberOf),
        group: await listed(enrolled.viewer, i2Group)
      })
      // The scenario opens its own engines on these keys.
      for (const handle of Object.values(enrolled)) handle.close()
    }

    // The fault server's rules and recording, with the page's own media
    // requests in the browser, for `fault`, `clear-fault` and `snapshot`.
    const proxy = fixtureProxy(
      control,
      Date.now,
      f.actors[f.viewers[surface]].userId
    )
    const claims = new Set<string>()
    const answer = async (
      _f: Chat2Fixture,
      action: Chat2ControlAction,
      detail: Record<string, unknown> = {}
    ): Promise<Record<string, unknown>> => {
      switch (action) {
        case 'fault':
        case 'clear-fault':
        case 'snapshot':
          return await proxy.answer(action, detail)
        case 'restore-attention': {
          const conversation = String(detail.conversationId)
          const cursor = cursors.get(conversation)
          assert(cursor != null, 'No recorded cursor for that chat')
          await control.sql(
            `insert into chat_read_cursors (conversation_id, user_id, seq)
           values ($1, $2, $3)
           on conflict (conversation_id, user_id)
           do update set seq = excluded.seq, at = now()`,
            [conversation, String(detail.viewerId), cursor]
          )
          return { ok: true, cursor }
        }
        case 'set-lao': {
          // The leagues of the divisions the player's teams play in.
          const { rows } = await control.sql(
            `update leagues set safesport_lao = $2
           where id in (
             select s.league_id from divisions s
             join division_teams st on st.division_id = s.id
             join memberships m on m.team_id = st.team_id
             where m.user_id = $1 and m.is_player and s.league_id is not null)
           returning id`,
            [String(detail.playerId), detail.on === true]
          )
          assert(rows.length > 0, 'The player is on no division')
          return { ok: true, leagues: rows.map(row => String(row.id)) }
        }
        case 'claim-locked': {
          const key = String(detail.surface) + ':' + String(detail.generation)
          assert(!claims.has(key), 'This locked probe was already used')
          claims.add(key)
          return { ok: true }
        }
        case 'prepare-loop':
          return {
            ok: true,
            conversationId: ids.attention,
            readerAnchor: message(readerAnchor),
            ownOriginal: message(ownOriginal)
          }
        case 'post-loop': {
          const loopPeer = await peer('peer')
          try {
            await loopPeer.engine.open(ids.attention)
            const spacer = 'Spacing row for the reading loop.\n'
              .repeat(6)
              .trim()
            const targets: Chat2Message[] = []
            const shapes = [
              {
                body: `@${viewerName} the loop plan needs you.`,
                mention: true
              },
              { body: 'Replying to your loop note.', quote: true },
              {
                body: `@${viewerName} replying to your loop note.`,
                mention: true,
                quote: true
              }
            ]
            for (const shape of shapes) {
              const sent = await loopPeer.engine.sendText(
                ids.attention,
                shape.body,
                {
                  ...(shape.mention === true
                    ? { mentions: [String(detail.viewerId)] }
                    : {}),
                  ...(shape.quote === true ? { quoteId: ownOriginal.id } : {})
                }
              )
              assert(sent?.seq != null)
              targets.push({
                id: sent.id,
                seq: sent.seq,
                body: shape.body,
                authorId: sent.senderUserId
              })
              // Taller than the widest reading band, so one view never holds
              // two targets: each jump uncovers exactly one.
              for (let index = 0; index < 6; index++)
                assert(
                  (await loopPeer.engine.sendText(ids.attention, spacer)) !=
                    null
                )
            }
            return { ok: true, targets, expectedCount: 3 }
          } finally {
            loopPeer.close()
          }
        }
        default:
          throw new BlockedError(
            `the chat2 fixture action ${action} has no stack equivalent`
          )
      }
    }
    // I2's actors are the identity world's; every other key, and every key
    // of another method, the conversation world's.
    const i2Of = (key: string): typeof i2 =>
      options.method != null && i2Actor(options.method, key) != null
        ? i2
        : undefined
    const access: ConversationAccess = {
      peer: async (_f, key, signal) => {
        const pair = i2Of(key)
        return pair == null
          ? await peer(key, signal)
          : await pair.peer(key, signal)
      },
      client: async (_f, key, signal) => {
        const pair = i2Of(key)
        return pair == null
          ? await signedIn(key, signal)
          : await signIn(pair.account(key), signal)
      },
      control: answer,
      // The legacy guard kept captures from being lost before an account
      // switch; the harness keeps each run's own pictures.
      afterArchive: () => undefined,
      // No private setting reaches a harness scenario.
      setting: () => undefined
    }
    built = true
    return {
      f,
      access,
      ...(ids.picturesFailure == null
        ? {}
        : { picturesFailure: ids.picturesFailure }),
      observe: page => {
        const app = new URL(origin).host
        page.on('request', (request: HTTPRequest) => {
          const url = new URL(request.url())
          if (!url.protocol.startsWith('http') || url.host === app) return
          proxy.pageRequest({ method: request.method(), path: url.pathname })
        })
      },
      close: () => {
        for (const handle of open) handle.close()
      }
    }
  } finally {
    if (!built) for (const handle of open) handle.close()
  }
}

type Post = (
  who: ConversationPeer,
  conversation: string,
  body: string,
  options?: Parameters<ChatEngine['sendText']>[2]
) => Promise<Message>

/**
 * Loads `messageId` into the actor's view of the room, which a reaction,
 * quote, edit or delete needs: a first open reads only the newest page.
 */
async function ensureLoaded(
  who: ConversationPeer,
  room: string,
  messageId: string
): Promise<void> {
  const has = (view: { messages: ReadonlyArray<{ id: string }> }): boolean =>
    view.messages.some(row => row.id === messageId)
  let view = await who.engine.open(room)
  if (!has(view)) {
    await who.engine.refresh()
    view = await who.engine.open(room)
  }
  while (!has(view) && view.hasEarlier)
    view = await who.engine.loadEarlier(room)
  assert(has(view), 'A message must be loaded before its actor acts on it')
}

/**
 * E11's cold multi-page history, written by the people's own engines. The
 * viewer's DM with the holder (`Ec`) and the peer holds the viewer's own
 * original; 199 neutral posts, the 19th a photo, the last the pinned reader
 * anchor; 20 unread spacers; the holder's 200 reactions to the original (a
 * page of operations only), 220 mentions of the viewer and a reply to the
 * original; then a long neutral tail. The viewer has read up to the anchor.
 * The holder's empty DM with the viewer and the switcher is E11's empty
 * room. The holder names the viewer and the switcher through the Beacon
 * Bitterns, and the viewer names the holder there and the peer through the
 * Harbor Herons.
 */
async function writeHistoryStress(
  viewer: ConversationPeer,
  holder: ConversationPeer,
  account: (key: string) => { userId: string },
  post: Post,
  photo: string
): Promise<{
  room: string
  empty: string
  history: NonNullable<Chat2Fixture['historyStress']>
}> {
  const message = ({ view: _view, ...rest }: Message): Chat2Message => rest
  const viewerId = account('viewer').userId
  const room = (
    await viewer.client.createDm([account('Ec').userId, account('peer').userId])
  ).id
  const ownOriginal = await post(
    viewer,
    room,
    'An own original outside the cold page.'
  )
  let hidden: Message | undefined
  let anchor: Message | undefined
  for (let index = 2; index <= 200; index++) {
    if (index === 20) {
      const body = 'A hidden historical image'
      await viewer.engine.open(room)
      const view = await viewer.engine.attach(
        room,
        [
          {
            bytes: readFileSync(photo),
            contentType: 'image/png',
            fileName: 'Synthetic hidden tiles.png'
          }
        ],
        body
      )
      assert(view?.seq != null, 'The hidden photo post must be sent')
      hidden = {
        id: view.id,
        seq: view.seq,
        body,
        authorId: view.senderUserId,
        view
      }
      anchor = hidden
    } else anchor = await post(viewer, room, `Own neutral history ${index}.`)
  }
  assert(hidden != null && anchor != null)
  const attachmentId = hidden.view.attachments[0]?.id
  assert(attachmentId != null, 'The hidden photo post must hold its file')
  await viewer.client.pinChatMessage(room, anchor.id, true)
  for (let index = 0; index < 20; index++)
    await post(viewer, room, `Own unread spacer ${index}.`)
  // Added and taken back in turn: a full page of operations only.
  await ensureLoaded(holder, room, ownOriginal.id)
  for (let index = 0; index < 200; index++)
    await holder.engine.react(room, ownOriginal.id, '👍', index % 2 === 1)
  const targets: string[] = []
  for (let index = 0; index < 220; index++)
    targets.push(
      (
        await post(holder, room, `Unread mention ${index + 1}.`, {
          mentions: [viewerId]
        })
      ).id
    )
  await ensureLoaded(holder, room, ownOriginal.id)
  const firstUnreadReply = await post(
    holder,
    room,
    'An unread reply to the old own original.',
    { quoteId: ownOriginal.id }
  )
  const neutralTail = await post(
    viewer,
    room,
    'Keep the reader here while earlier attention is verified. '.repeat(60)
  )
  await viewer.client.markChatRead(room, anchor.seq)
  const empty = (
    await holder.client.createDm([viewerId, account('switcher').userId])
  ).id
  return {
    room,
    empty,
    history: {
      viewer: 'viewer',
      sender: 'Ec',
      readCursor: anchor.seq,
      ownOriginal: message(ownOriginal),
      firstUnreadReply: message(firstUnreadReply),
      readerAnchor: message(anchor),
      neutralTail: message(neutralTail),
      expectedCount: 221,
      hiddenFile: {
        message: message(hidden),
        attachmentId,
        objectPath: `/api/v1/chat/attachments/${attachmentId}`
      },
      targetIds: [...targets, firstUnreadReply.id],
      operationsOnlyBefore: 0,
      emptyBefore: 0
    }
  }
}
