import assert from 'node:assert/strict'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { pageQuestionAtRest } from '../../../rigs/chat/deleteQuestion'
import {
  apiGet,
  bodyText,
  BROWSER_CHAT_SPEC,
  chatIdOf,
  chatProvider,
  type ChatWorld,
  chatWorld,
  type Devices,
  enrolment,
  go,
  linkToProvider,
  messageAction,
  messageIdOf,
  openChat,
  press,
  pressInRow,
  pressText,
  send,
  sql,
  typeInto,
  until,
  waitForChatList,
  waitForGone,
  waitForText,
  withDevices
} from './browserChat'

/**
 * B's chat as a provider engine holds B's identity before any browser of
 * B's opens, so B's browser links to it: the engine stands in for the
 * retained browser whose edit and report the message menu no longer
 * offers, and acts through the same encrypted API.
 */
async function parentBWithEngine(
  ctx: HarnessContext,
  devices: Devices,
  world: ChatWorld
): Promise<{
  device: Awaited<ReturnType<Devices['device']>>
  engine: Awaited<ReturnType<typeof chatProvider>>
}> {
  const members = (
    await sql(
      ctx,
      `select id from chat_conversations
       where kind = 'teamMembers' and scope_id = $1`,
      [world.ids.hawks]
    )
  )[0]?.id as string | undefined
  assert(members != null, 'the world brought Hawks Members to its roster')
  const engine = await chatProvider(ctx, world.people.B, members)
  const device = await devices.device('B')
  await go(devices, device, '/chat')
  await linkToProvider(device, engine.provider)
  await waitForChatList(device)
  return { device, engine }
}

/** Stops a provider engine, whatever the scenario did. */
async function stop(
  engine: Awaited<ReturnType<typeof chatProvider>>
): Promise<void> {
  engine.provider.engine.stop()
  await engine.provider.engine.idle()
}

/**
 * Hc writes with 🎉 in Hawks Members, B replies, C reacts 👍: the quote,
 * the count, and Hc's ticks naming B and C as each reads.
 */
async function replyReactionTicks(ctx: HarnessContext): Promise<void> {
  const world = await chatWorld(ctx)
  await withDevices(ctx, world, 'reply', async devices => {
    const post = `Game day 🎉 ${Date.now()}`
    const coach = await devices.device('Hc')
    await openChat(devices, coach, world.hawksMembers)
    await send(coach, post)

    const parentB = await devices.device('B')
    await openChat(devices, parentB, world.hawksMembers)
    await waitForText(parentB, post)
    await until('Hc’s ticks to name B', async () =>
      /Read by [^\n]*Blair B/.test(await bodyText(coach))
    )
    await devices.shot(coach, 'e10-1-read-by-b')
    await messageAction(parentB, post, 'Reply')
    await waitForText(parentB, 'Replying to Hank C')
    await send(parentB, 'Can’t wait')
    await waitForText(coach, 'Can’t wait')
    await devices.shot(parentB, 'e10-2-b-reply')

    const parentC = await devices.device('C')
    await openChat(devices, parentC, world.hawksMembers)
    await waitForText(parentC, post)
    await until(
      'C’s composer to open',
      async () =>
        (await parentC.page.$(
          'textarea[aria-label="Message"]:not([readonly])'
        )) != null
    )
    await messageAction(parentC, post, 'Send an emoji')
    await typeInto(parentC, 'More emoji', 'thumbs up')
    await press(parentC, 'thumbs up')
    await until('the acknowledged reaction count', async () =>
      (await bodyText(coach)).replaceAll('️', '').includes('👍 1')
    )
    await until('Hc’s ticks to name B and C', async () => {
      const text = await bodyText(coach)
      // Each of Game day's readers by name, in the order they read it.
      const line = text
        .split(post)[1]
        ?.split('\n')
        .find(row => row.includes('Read by'))
      return line?.includes('Blair B') === true && line.includes('Casey C')
    })
    await until(
      'the coach’s own original is quoted as You',
      async () =>
        (await coach.page.$(
          `[aria-label=${JSON.stringify(`Jump to message from You: ${post}`)}]`
        )) != null
    )
    await devices.shot(coach, 'e10-3-hc-ticks-reaction')
    await devices.shot(parentC, 'e10-4-c-reacted')
    await ctx.checkpoint(
      'reacted',
      { expect: [{ text: 'Can’t wait' }] },
      coach.m
    )
  })
}

/**
 * B edits, then deletes, a message; C posts "first from C" and Hc deletes
 * it for everyone. The edit and the deletions reach everyone, and B's post
 * and its edit are cleared on the server.
 */
async function editAndDelete(ctx: HarnessContext): Promise<void> {
  const world = await chatWorld(ctx)
  await withDevices(ctx, world, 'edit', async devices => {
    const { device: parentB, engine } = await parentBWithEngine(
      ctx,
      devices,
      world
    )
    try {
      const run = Date.now()
      const original = `Snack shedule is up ${run}`
      const edited = `Snack schedule is up ${run}`
      const moderated = `first from C ${run}`
      const parentC = await devices.device('C')
      const coach = await devices.device('Hc')
      await openChat(devices, parentB, world.hawksMembers)
      await openChat(devices, parentC, world.hawksMembers)
      await openChat(devices, coach, world.hawksMembers)
      await send(parentB, original)
      await waitForText(parentC, original)

      // Editing remains an encrypted API contract; the base app no longer
      // exposes Edit in its message menu. B's own engine makes it.
      const members = await chatIdOf(parentB, world.hawksMembers)
      const before = enrolment(engine.keyFile)
      await engine.provider.engine.open(members)
      await engine.provider.engine.edit(
        members,
        await messageIdOf(parentB, original),
        edited
      )
      assert.deepEqual(
        enrolment(engine.keyFile),
        before,
        'the edit changed the retained enrolment'
      )
      for (const page of [parentC, coach]) {
        await waitForText(page, edited)
        await waitForText(page, 'edited')
      }
      await devices.shot(parentC, 'e12-1-c-sees-edit')
      const ids = (
        (await apiGet(parentB, `/chat/conversations/${members}/messages`))
          .body as Array<{ id: string; kind: string; senderUserId: string }>
      )
        .filter(
          message =>
            message.senderUserId === world.people.B.userId &&
            (message.kind === 'post' || message.kind === 'edit')
        )
        .slice(-2)
        .map(message => message.id)

      await messageAction(parentB, edited)
      await pressText(parentB, 'Delete')
      await waitForText(parentB, 'This message will be removed for everyone.')
      await pageQuestionAtRest(parentB.m)
      await pressText(parentB, 'Delete')
      for (const page of [parentC, coach]) {
        await waitForGone(page, edited)
        await waitForText(page, 'Message deleted')
      }
      await devices.shot(coach, 'e12-2-hc-sees-delete')

      await send(parentC, moderated)
      await waitForText(coach, moderated)
      await messageAction(coach, moderated)
      await pressText(coach, 'Delete')
      await waitForText(coach, 'This message will be removed for everyone.')
      await pageQuestionAtRest(coach.m)
      await pressText(coach, 'Delete')
      for (const page of [parentB, parentC, coach]) {
        await waitForGone(page, moderated)
        await waitForText(page, 'Removed by a moderator')
      }
      assert(!(await bodyText(parentB)).includes(moderated))
      await devices.shot(parentC, 'e12-3-c-removed-by-moderator')

      const rows = await sql(
        ctx,
        `select id, kind, cleared_at, octet_length(ciphertext) as length
         from chat_messages where id = any($1::text[])`,
        [ids]
      )
      assert.deepEqual(
        rows.map(row => String(row.kind)).sort((a, b) => a.localeCompare(b)),
        ['edit', 'post']
      )
      for (const row of rows) {
        assert.notEqual(row.cleared_at, null)
        assert.equal(Number(row.length), 0)
      }
      await ctx.checkpoint(
        'removed-by-moderator',
        { expect: [{ text: 'Removed by a moderator' }] },
        parentC.m
      )
    } finally {
      await stop(engine)
    }
  })
}

/**
 * C posts "second from C" in Hawks Members and parent B reports it through
 * the retained encrypted engine API. Site admin Z opens /admin/chat/reports
 * and sees C's text, verified; B, who is no administrator, finds nothing
 * there. Z resolves it.
 */
async function reportReachesAdmins(ctx: HarnessContext): Promise<void> {
  const world = await chatWorld(ctx)
  const { people } = world
  await withDevices(ctx, world, 'report', async devices => {
    const { device: parentB, engine } = await parentBWithEngine(
      ctx,
      devices,
      world
    )
    try {
      const parentC = await devices.device('C')
      await openChat(devices, parentC, world.hawksMembers)
      await send(parentC, 'second from C')

      await openChat(devices, parentB, world.hawksMembers)
      await waitForText(parentB, 'second from C')
      // Report is likewise retained by the API but absent from the base menu.
      const members = await chatIdOf(parentB, world.hawksMembers)
      const before = enrolment(engine.keyFile)
      await engine.provider.engine.open(members)
      const report = await engine.provider.engine.report(
        members,
        await messageIdOf(parentB, 'second from C')
      )
      assert(report.verified, 'Report signature was not verified')
      assert.deepEqual(
        enrolment(engine.keyFile),
        before,
        'the report changed the retained enrolment'
      )
      await devices.shot(parentB, 'e15-2-b-reported')

      const rows = await sql(
        ctx,
        `select r.verified, r.plaintext, m.sender_user_id::text as sender,
           r.reporter_user_id::text as reporter,
           octet_length(r.message_key) as key_length
         from chat_reports r join chat_messages m on m.id = r.message_id
         where m.conversation_id = $1
         order by r.created_at desc limit 1`,
        [members]
      )
      assert.equal(rows.length, 1)
      assert.equal(rows[0].verified, true)
      assert.equal(rows[0].sender, people.C.userId)
      assert.equal(rows[0].reporter, people.B.userId)
      assert.equal(Number(rows[0].key_length), 32)
      const plaintext =
        typeof rows[0].plaintext === 'string'
          ? (JSON.parse(rows[0].plaintext) as { body: string })
          : (rows[0].plaintext as { body: string })
      assert.equal(plaintext.body, 'second from C')

      await go(devices, parentB, '/admin/chat/reports')
      await waitForText(parentB, 'There is nothing here.')
      assert(!(await bodyText(parentB)).includes('second from C'))
      await devices.shot(parentB, 'e15-3-b-not-found')

      const admin = await devices.device('Z')
      await go(devices, admin, '/admin/chat/reports')
      await waitForText(admin, 'second from C')
      const card = await until(
        'the report',
        async () =>
          await admin.page.evaluate(() => {
            const found = Array.from(
              document.querySelectorAll<HTMLElement>('[aria-label^="From "]')
            ).find(node => node.innerText.includes('second from C'))
            return found === undefined ? undefined : found.innerText
          })
      )
      assert(card.includes(world.hawksMembers))
      assert(card.includes('Casey'))
      assert.match(card, /(^|\n)verified(\n|$)/)
      assert(!card.includes('not verified'))
      assert(card.includes('Reported by Blair'))
      await devices.shot(admin, 'e15-4-z-report')

      await pressInRow(admin, 'second from C', 'Resolve')
      await waitForGone(admin, 'second from C')
      await devices.shot(admin, 'e15-5-z-resolved')
      await ctx.checkpoint(
        'resolved',
        { expect: [{ text: 'second from C', absent: true }] },
        admin.m
      )
    } finally {
      await stop(engine)
    }
  })
}

export default defineHarness({
  ...BROWSER_CHAT_SPEC,
  id: 'messaging/browser-chat/message-actions',
  title:
    'Replies, reactions, read ticks, edits, deletions and reports reach every member’s browser',
  covers: [
    'src/app/chat/ConversationScreen.tsx',
    'src/app/chat/MessageBubble.tsx',
    'src/app/chat/chatWebInteractions.ts',
    'src/app/chat/engine/**',
    'src/app/screens/ChatReportsScreen.tsx',
    'src/server/chat/messages.ts'
  ],
  minutes: 12,
  scenarios: {
    'reply-reaction-and-read-ticks': replyReactionTicks,
    'edit-delete-and-moderator-delete': editAndDelete,
    'reported-message-reaches-site-admins': reportReachesAdmins
  }
})
