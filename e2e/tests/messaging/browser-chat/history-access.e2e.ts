import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  apiCall,
  apiGet,
  bodyText,
  BROWSER_CHAT_SPEC,
  chatIdOf,
  chatWorld,
  confirmChatAge,
  type Device,
  type Devices,
  dmWith,
  go,
  joinByInvitation,
  notNow,
  openChat,
  openChatTab,
  pause,
  press,
  pressText,
  send,
  sql,
  typeInto,
  until,
  untilInChat,
  waitForChatList,
  waitForGone,
  waitForText,
  withDevices
} from './browserChat'

/** Starts a DM from the Chat tab's New message with the person `pick` names. */
async function newDm(
  devices: Devices,
  device: Device,
  query: string,
  pick: string
): Promise<void> {
  await openChatTab(devices, device)
  await pressText(device, 'New message')
  await typeInto(device, 'Name', query)
  await press(device, `Pick ${pick}`)
  await pressText(device, 'Start conversation')
  await untilInChat(device)
  await notNow(device)
}

/** A new device of a person who cannot reach their others resets chat on it. */
async function resetOnNewDevice(
  devices: Devices,
  device: Device
): Promise<void> {
  await go(devices, device, '/chat')
  await waitForText(device, 'Link this device')
  await pressText(device, 'I can’t reach my other devices')
  await pressText(device, 'Reset chat on this device')
  await waitForChatList(device)
}

/**
 * Coach Hc posts in Hawks Members and keeps it open. Hawks admin Ha makes
 * an invite link; J, new, signs up with an e-mail code and opens Hawks
 * Members: History is locked first, then Hc's message within 5 s, with no
 * reload on either side.
 */
async function newcomerSeesHistory(ctx: HarnessContext): Promise<void> {
  const world = await chatWorld(ctx)
  const { ids, people } = world
  await withDevices(ctx, world, 'newcomer', async devices => {
    const coach = await devices.device('Hc')
    await openChat(devices, coach, world.hawksMembers)
    await send(coach, `Welcome to ${world.hawksMembers}`)
    await waitForText(coach, `Welcome to ${world.hawksMembers}`)
    await devices.shot(coach, 'e6-1-hc-posted')

    const admin = await devices.device('Ha')
    await go(devices, admin, `/teams/${ids.hawks}/manage`)
    const codes = async (): Promise<string[]> =>
      [...(await bodyText(admin)).matchAll(/\/i\/([A-Za-z0-9_-]+)/g)].map(
        found => found[1]
      )
    await waitForText(admin, 'Create Invite Link')
    await press(admin, 'Create Invite Link')
    await waitForText(admin, 'Create invite link')
    const before = new Set(await codes())
    await pressText(admin, 'Create invite link')
    await pressText(admin, 'Create')
    const code = await until('the new invite link', async () =>
      (await codes()).find(found => !before.has(found))
    )
    await devices.shot(admin, 'e6-2-invite')

    const newcomer = await devices.device('J', 1, { signedIn: false })
    const address = ctx.address('newcomer')
    await go(devices, newcomer, `/i/${code}`)
    await waitForText(newcomer, `You are invited to watch ${ids.hawksName}`)
    await joinByInvitation(ctx, devices, newcomer, 'Jules Jay', address)
    // Before any chat address, so the timings below start after it.
    await confirmChatAge(newcomer)
    await waitForText(newcomer, ids.hawksName)

    // Every appearance on J's screen, timed, from before the page loads.
    const welcome = `Welcome to ${world.hawksMembers}`
    await newcomer.page.evaluateOnNewDocument(
      (words: string[]) => {
        const seen: Record<string, number> = {}
        ;(window as unknown as { seen: Record<string, number> }).seen = seen
        const look = (): void => {
          const text = document.body === null ? '' : document.body.innerText
          for (const word of words) {
            if (seen[word] === undefined && text.includes(word)) {
              seen[word] = Date.now()
            }
          }
        }
        new MutationObserver(look).observe(document, {
          subtree: true,
          childList: true,
          characterData: true
        })
      },
      ['History is locked', welcome]
    )
    // Straight to the chat, as a link to it opens: J's device enrols on the
    // way in, and Hc's open page grants it the history.
    const members = await chatIdOf(coach, world.hawksMembers)
    await newcomer.m.openLink({ link: `${devices.origin}/chat/${members}` })
    await waitForText(newcomer, welcome)
    const seen = await newcomer.page.evaluate(
      () => (window as unknown as { seen: Record<string, number> }).seen
    )
    // J's device joined the chat without its key, and Hc's open page
    // granted it: J's box for the epoch was made by Hc, after J's identity.
    const rows = await sql(
      ctx,
      `select b.granted_by_user_id::text as granter,
         (extract(epoch from r.opened_at) * 1000)::bigint::text as opened,
         (extract(epoch from r.filled_at) * 1000)::bigint::text as filled,
         (extract(epoch from i.created_at) * 1000)::bigint::text as enrolled
       from chat_epoch_boxes b
       join chat_identities i on i.id = b.identity_id
       join chat_grant_requests r
         on r.conversation_id = b.conversation_id and r.user_id = b.user_id
       join users u on u.id = b.user_id
       where b.conversation_id = $1 and u.display_name = 'Jules Jay'`,
      [members]
    )
    assert.equal(rows.length, 1)
    assert.equal(rows[0].granter, people.Hc.userId)
    const opened = Number(rows[0].opened)
    const filled = Number(rows[0].filled)
    assert(opened >= Number(rows[0].enrolled))
    writeFileSync(
      ctx.artifact('newcomer.txt'),
      `seen ${scriptLiteral(seen)}\n` +
        `J locked from ${opened} until Hc's grant ${filled} (${filled - opened} ms)\n`
    )
    // The history reached J's screen within 5 s of J joining the chat, with
    // no reload; the lock showed on the screen when it lasted long enough
    // to be drawn.
    assert(seen[welcome] - opened < 5000)
    if (seen['History is locked'] !== undefined) {
      assert(seen[welcome] > seen['History is locked'])
    }
    await devices.shot(newcomer, 'e6-3-j-history')
    await devices.shot(coach, 'e6-4-hc-still-open')
    await ctx.checkpoint('history', { expect: [{ text: welcome }] }, newcomer.m)
  })
}

/**
 * Hawks admin Ha adds and removes parent D through the authenticated
 * membership API, and Hc posts again: D is out, the post starts epoch n+1,
 * and D has no box for it.
 */
async function removedMember(ctx: HarnessContext): Promise<void> {
  const world = await chatWorld(ctx)
  const { ids, people } = world
  await withDevices(ctx, world, 'removed', async devices => {
    const coach = await devices.device('Hc')
    await openChat(devices, coach, world.hawksMembers)
    const welcome = `Welcome to ${world.hawksMembers}`
    await send(coach, welcome)
    const members = await chatIdOf(coach, world.hawksMembers)
    const admin = await devices.device('Ha')
    const membershipPath = `/manage/team/${ids.hawks}/people`
    // By account: an address D never verified would only invite D.
    const added = await apiCall(admin, 'POST', membershipPath, {
      userId: people.D.userId
    })
    assert.equal(added.status, 201)
    assert.equal((added.body as { added?: boolean }).added, true)
    const parentD = await devices.device('D')
    await until(
      'D to join the chat audience',
      async () =>
        (await apiGet(parentD, `/chat/conversations/${members}/messages`))
          .status === 200
    )
    await openChat(devices, parentD, world.hawksMembers)
    await waitForText(parentD, welcome)
    const epochBefore = Number(
      (
        await sql(
          ctx,
          'select max(epoch)::int as e from chat_epochs where conversation_id = $1',
          [members]
        )
      )[0].e
    )

    assert.deepEqual(
      (await apiCall(admin, 'DELETE', `${membershipPath}/${people.D.userId}`))
        .body,
      { removed: true }
    )
    await devices.shot(admin, 'e7-1-d-removed')

    await until(
      'D to be refused Hawks Members',
      async () =>
        (await apiGet(parentD, `/chat/conversations/${members}/messages`))
          .status === 404
    )
    await openChat(devices, coach, world.hawksMembers)
    await send(coach, 'After D left')
    await waitForText(coach, 'After D left')
    await devices.shot(coach, 'e7-2-hc-posted')
    const posted = (
      await sql(
        ctx,
        `select epoch::int as epoch from chat_messages where conversation_id = $1
         order by seq desc limit 1`,
        [members]
      )
    )[0]
    assert.equal(Number(posted.epoch), epochBefore + 1)
    const boxes = await sql(
      ctx,
      `select 1 from chat_epoch_boxes
       where conversation_id = $1 and epoch = $2 and user_id = $3`,
      [members, epochBefore + 1, people.D.userId]
    )
    assert.equal(boxes.length, 0)
    writeFileSync(
      ctx.artifact('removed.txt'),
      `epoch ${epochBefore} → ${epochBefore + 1}, no box for D\n`
    )
    await ctx.checkpoint(
      'posted-after',
      { expect: [{ text: 'After D left' }] },
      coach.m
    )
  })
}

/**
 * Eagles coach Ec and parent D2 are alone in a DM with history. D2 resets
 * on a new device while Ec's browser is away; D2 sends a new message while
 * old rows stay locked. Ec retains both histories and explicitly approves
 * sharing the old history with the reset identity.
 */
async function resetIdentityWaits(ctx: HarnessContext): Promise<void> {
  const world = await chatWorld(ctx)
  const { people } = world
  await withDevices(ctx, world, 'reset', async devices => {
    const coach = await devices.device('Ec')
    await newDm(devices, coach, 'Drew', 'Drew Dalton')
    await send(coach, 'Ec to D2: practice moved')

    const old = await devices.device('D2')
    await openChat(devices, old, 'Eddie C')
    await waitForText(old, 'Ec to D2: practice moved')
    await send(old, 'D2: thanks')
    await waitForText(coach, 'D2: thanks')
    await devices.shot(coach, 'e8-1-dm-history')
    const dm = await dmWith(coach, [people.Ec.userId, people.D2.userId])
    // Ec's browser goes, as closing it would: its page grants nothing.
    await devices.away(coach)

    const fresh = await devices.device('D2', 2)
    await resetOnNewDevice(devices, fresh)
    await go(devices, fresh, `/chat/${dm}`)
    await waitForText(fresh, 'Locked message')
    await send(fresh, 'D2: new device can send before history recovery')
    await waitForText(fresh, 'Locked message')
    await pause(3000)
    assert(!(await bodyText(fresh)).includes('practice moved'))
    await devices.shot(fresh, 'e8-2-d2-locked')

    // Ec opens the app again in the same browser, with its keys.
    const back = coach
    await openChat(devices, back, 'Drew Dalton')
    await waitForText(back, 'D2: new device can send before history recovery')
    await waitForText(back, 'safety words changed')
    await waitForText(back, 'reset their chat keys')
    await devices.shot(back, 'e8-3-ec-sees-change')
    await pressText(back, 'Review')
    await waitForText(back, 'OLD SAFETY WORDS')
    await waitForText(back, 'NEW SAFETY WORDS')
    await devices.shot(back, 'e8-4-ec-approval')
    await press(back, 'Approve Drew Dalton')
    await waitForGone(back, 'OLD SAFETY WORDS')
    await waitForText(fresh, 'Ec to D2: practice moved')
    await devices.shot(fresh, 'e8-5-d2-history')
    await ctx.checkpoint(
      'history-shared',
      { expect: [{ text: 'Ec to D2: practice moved' }] },
      fresh.m
    )
  })
}

/**
 * Ec and parent D share a DM with history; Ec leaves. D resets on a new
 * device, opens the DM and writes: nobody can grant the history, so the
 * post starts a new chain and the earlier messages stay unopenable.
 */
async function chainBreaks(ctx: HarnessContext): Promise<void> {
  const world = await chatWorld(ctx)
  const { people } = world
  await withDevices(ctx, world, 'chain', async devices => {
    const coach = await devices.device('Ec')
    await newDm(devices, coach, 'Dana', 'Dana Dunn')
    await send(coach, 'Ec to D: carpool list')
    const parent = await devices.device('D')
    await openChat(devices, parent, 'Eddie C')
    await waitForText(parent, 'Ec to D: carpool list')
    const dm = await dmWith(parent, [people.Ec.userId, people.D.userId])
    await devices.shot(parent, 'e9-1-d-history')

    await go(devices, coach, `/chat/${dm}/members`)
    await pressText(coach, 'Leave this conversation')
    await until(
      'Ec out of the DM',
      async () =>
        (await apiGet(coach, `/chat/conversations/${dm}/messages`)).status ===
        404
    )

    const fresh = await devices.device('D', 2)
    await resetOnNewDevice(devices, fresh)
    await go(devices, fresh, `/chat/${dm}`)
    await send(fresh, 'still here')
    await waitForText(fresh, 'still here')
    await waitForText(fresh, 'Locked message')
    assert(!(await bodyText(fresh)).includes('Ec to D: carpool list'))
    await devices.shot(fresh, 'e9-2-d-chain-break')

    const epoch = (
      await sql(
        ctx,
        `select e.chain_break from chat_messages m
         join chat_epochs e
           on e.conversation_id = m.conversation_id and e.epoch = m.epoch
         where m.conversation_id = $1 order by m.seq desc limit 1`,
        [dm]
      )
    )[0]
    assert.equal(epoch.chain_break, true)
    // The requests of D's identity since the reset (the one before it had
    // its request filled by Ec, back when Ec held the key).
    const requests = await sql(
      ctx,
      `select r.filled_at, r.superseded_at from chat_grant_requests r
       join chat_identities i on i.id = r.identity_id
       where r.conversation_id = $1 and r.user_id = $2
         and i.replaced_at is null`,
      [dm, people.D.userId]
    )
    assert(requests.length > 0)
    for (const request of requests) {
      assert.equal(request.filled_at, null)
      assert.notEqual(request.superseded_at, null)
    }
    writeFileSync(
      ctx.artifact('chain.txt'),
      `${requests.length} request(s), all superseded\n`
    )
    await ctx.checkpoint(
      'chain-break',
      { expect: [{ text: 'still here' }] },
      fresh.m
    )
  })
}

export default defineHarness({
  ...BROWSER_CHAT_SPEC,
  id: 'messaging/browser-chat/history-access',
  title:
    'Who may open a chat’s history: a newcomer granted it, a removed member cut off, a reset identity approved, a chain broken',
  covers: [
    'src/app/chat/ConversationScreen.tsx',
    'src/app/chat/LinkDeviceScreen.tsx',
    'src/app/chat/engine/**',
    'src/server/chat/historyAccess.ts',
    'src/server/chat/historyRequests.ts',
    'src/server/chat/epochs.ts',
    'src/server/chat/reconciler.ts'
  ],
  services: ['mail-capture'],
  sendsNoMail: false,
  minutes: 14,
  scenarios: {
    'newcomer-sees-locked-then-history': newcomerSeesHistory,
    'removed-member-gets-nothing-new': removedMember,
    'reset-identity-waits-for-approval': resetIdentityWaits,
    'no-holder-left-breaks-the-chain': chainBreaks
  }
})
