import assert from 'node:assert/strict'

import { navTabId } from '../../../../src/app/components/tabBarModel'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  addressOf,
  apiCall,
  apiGet,
  bodyText,
  BROWSER_CHAT_SPEC,
  chatIdOf,
  chatWorld,
  type Device,
  type Devices,
  dmWith,
  go,
  hasComposer,
  isClosed,
  messageAction,
  notNow,
  openChat,
  openChatTab,
  press,
  pressText,
  send,
  tapChatRow,
  typeInto,
  until,
  untilInChat,
  waitForGone,
  waitForText,
  withDevices
} from './browserChat'

/** Opens New message on the Chat tab and picks the person `pick` names. */
async function startDm(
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
}

/** The team page's own sections, not the app's navigation. */
async function tabs(device: Device): Promise<string[]> {
  // No `??` or `?.` in here: this runs in the page.
  return await device.page.evaluate(() =>
    Array.from(
      document.querySelectorAll('[aria-label="Team sections"] [role="tab"]')
    )
      .map(node => node.getAttribute('aria-label'))
      .filter((label): label is string => label !== null && label !== '')
  )
}

/**
 * Parent A reads Announcements and may react but not write; division admin
 * S posts and A, Eagles player E and the Eagles coach see it; fan F has no
 * Announcements at all.
 */
async function announcements(ctx: HarnessContext): Promise<void> {
  const world = await chatWorld(ctx)
  await withDevices(ctx, world, 'announcements', async devices => {
    const admin = await devices.device('S')
    const chats = (await apiGet(admin, '/chat/conversations')).body as Array<{
      kind: string
      title: string
      scope?: { id: string }
    }>
    const found = chats.find(
      chat =>
        chat.kind === 'divisionAnnouncements' &&
        chat.scope?.id === world.ids.division
    )
    assert(found != null, 'S has the division’s Announcements')
    const title = found.title
    assert.match(title, /^Spring 2027 - .+ Announcements$/)
    await openChat(devices, admin, title)
    await send(admin, 'Opening day is Saturday')

    const parentA = await devices.device('A')
    await openChat(devices, parentA, title)
    await waitForText(parentA, 'Opening day is Saturday')
    assert.equal(await hasComposer(parentA), false)
    await waitForText(parentA, 'Only division staff post here')
    await messageAction(parentA, 'Opening day is Saturday', 'Send an emoji')
    await typeInto(parentA, 'More emoji', 'thumbs up')
    await press(parentA, 'thumbs up')
    await until('the announcement reaction count', async () =>
      (await bodyText(admin)).replaceAll('️', '').includes('👍 1')
    )
    await devices.shot(parentA, 'e13-1-a-reacted')

    const player = await devices.device('E')
    await openChat(devices, player, title)
    await waitForText(player, 'Opening day is Saturday')
    await devices.shot(player, 'e13-2-e-sees')
    const coach = await devices.device('Ec')
    await openChat(devices, coach, title)
    await waitForText(coach, 'Opening day is Saturday')
    await devices.shot(coach, 'e13-3-ec-sees')

    const fan = await devices.device('F')
    await openChatTab(devices, fan)
    const fansId = await chatIdOf(fan, world.hawksFans)
    await until(
      'the authorized fans row',
      async () =>
        (await fan.page.$(`[data-testid="chat-conversation-${fansId}"]`)) !=
        null
    )
    const fanChats = (await apiGet(fan, '/chat/conversations')).body as Array<{
      kind: string
    }>
    assert.equal(
      fanChats.some(chat => chat.kind === 'divisionAnnouncements'),
      false
    )
    assert(!(await bodyText(fan)).includes('Announcements'))
    await devices.shot(fan, 'e13-4-f-list')
    await ctx.checkpoint(
      'fan-list',
      { expect: [{ id: `chat-conversation-${fansId}` }] },
      fan.m
    )
  })
}

/**
 * The SafeSport switch. Hawks admin Ha's DM with Pat, made while it is
 * off, closes when L turns it on; Ha's next DM with Pat needs another adult
 * and Ha picks Hc; G2's DM with Pat needs nobody, and closes when Hc
 * unlinks Pat's remaining guardians; Hc's leave closes Ha's DM; L turns it
 * off again. Pat's family is as the guardians scenario leaves it.
 */
async function safeSport(ctx: HarnessContext): Promise<void> {
  const world = await chatWorld(ctx, 'browser-chat-family')
  const { people, ids } = world
  const steps = async (devices: Devices): Promise<void> => {
    const keeper = await devices.device('Ha')
    // Pat's team admin may read Pat in full, and is Pat's staff.
    await startDm(devices, keeper, 'Pat', 'Pat Player')
    await untilInChat(keeper)
    await notNow(keeper)
    const first = await dmWith(keeper, [people.Ha.userId, people.P.userId])
    await send(keeper, 'Ha to P: bring your glove')
    await devices.shot(keeper, 'e14-1-ha-p')

    const league = await devices.device('L')
    const toggle = async (on: boolean): Promise<void> => {
      // This policy's settings control was retired from the base app. Set
      // the league through its authorized API, then exercise the real chat
      // UI and reconciler under both policy states.
      const changed = await apiCall(
        league,
        'PUT',
        `/manage/league/${ids.league}/safesport`,
        { lao: on }
      )
      assert.equal(changed.status, 200)
      assert.equal(changed.body.safesportLao, on)
      await until(
        'the switch to hold',
        async () =>
          (await apiGet(league, `/manage/league/${ids.league}`)).body?.scope
            ?.safesportLao === on
      )
    }
    await toggle(true)
    try {
      await devices.shot(league, 'e14-2-l-switch-on')
      await until(
        'Ha’s first DM to close',
        async () => await isClosed(keeper, first)
      )

      await startDm(devices, keeper, 'Pat', 'Pat Player')
      await waitForText(keeper, 'Include another adult')
      for (const name of ['Glen G', 'Ava A', 'Blair B', 'Hank C']) {
        await waitForText(keeper, name)
      }
      await devices.shot(keeper, 'e14-3-ha-suggestions')
      await typeInto(keeper, 'Search for an adult', 'Eddie')
      await waitForText(keeper, 'Nobody matches that name.')
      await devices.shot(keeper, 'e14-4-ha-no-ec')
      await typeInto(keeper, 'Search for an adult', 'Hank')
      await press(keeper, 'Include Hank Coach')
      await pressText(keeper, 'Start with them')
      await untilInChat(keeper, 'the DM with Hc')
      await notNow(keeper)
      const second = await dmWith(keeper, [
        people.Ha.userId,
        people.P.userId,
        people.Hc.userId
      ])
      await devices.shot(keeper, 'e14-5-ha-p-hc')

      const guardian = await devices.device('G2')
      // Pat's guardian reads Pat in full.
      await startDm(devices, guardian, 'Pat', 'Pat Player')
      await untilInChat(guardian, 'G2’s DM')
      await notNow(guardian)
      const g2dm = await dmWith(guardian, [people.G2.userId, people.P.userId])
      await devices.shot(guardian, 'e14-6-g2-p')

      const coach = await devices.device('Hc')
      await go(
        devices,
        coach,
        `/players/${people.P.userId}?onTeam=${ids.hawks}&tab=settings`
      )
      await press(coach, 'Player settings')
      await press(coach, 'Change guardians and family')
      for (const name of ['Glen Guardian', 'Ava Aunt']) {
        await press(coach, `Remove ${name}`)
        await waitForGone(coach, name)
      }
      await pressText(coach, 'Done')
      await devices.shot(coach, 'e14-7-hc-unlinked')
      await until(
        'G2’s DM to close',
        async () => await isClosed(guardian, g2dm)
      )

      await go(devices, coach, `/chat/${second}/members`)
      await pressText(coach, 'Leave this conversation')
      await until(
        'Ha’s DM to close',
        async () => await isClosed(keeper, second)
      )
      await go(devices, keeper, `/chat/${second}`)
      await waitForText(keeper, 'This chat is closed')
      await devices.shot(keeper, 'e14-8-ha-closed')
    } finally {
      await toggle(false)
    }
    await devices.shot(league, 'e14-9-l-switch-off')
    await ctx.checkpoint(
      'closed',
      { expect: [{ text: 'This chat is closed' }] },
      keeper.m
    )
  }
  await withDevices(ctx, world, 'safesport', steps, { hovers: false })
}

/**
 * Eagles parent D2 finds Hawks on the Search tab, follows it, and opens
 * its public sections while individual player data stays private. Chat's
 * list no longer offers "Follow a team"; following is the Search tab's,
 * which gives a signed-in person a Follow button on each result.
 */
async function fanFollows(ctx: HarnessContext): Promise<void> {
  const world = await chatWorld(ctx)
  const { ids } = world
  const hawks = ids.hawksName
  await withDevices(ctx, world, 'follow', async devices => {
    const page = await devices.device('D2')
    await until(
      'the Search tab',
      async () =>
        (await page.page.$(`[data-testid="${navTabId('search')}"]`)) != null
    )
    await page.m.tapOn({ css: `[data-testid="${navTabId('search')}"]` })
    // The whole name: other copies of the fixture share the stack.
    await typeInto(page, 'Search leagues, divisions, teams and people', hawks)
    await until(
      'the Hawks follow control',
      async () =>
        (await page.page.$(
          `[aria-label=${JSON.stringify(`Follow ${hawks}`)}], [aria-label=${JSON.stringify(`Unfollow ${hawks}`)}]`
        )) != null
    )
    await devices.shot(page, 'e17-1-search')
    if (
      (await page.page.$(
        `[aria-label=${JSON.stringify(`Unfollow ${hawks}`)}]`
      )) != null
    )
      await press(page, `Unfollow ${hawks}`)
    await press(page, `Follow ${hawks}`)
    await until(
      'Following',
      async () =>
        (await page.page.$(
          `[aria-label=${JSON.stringify(`Unfollow ${hawks}`)}]`
        )) != null
    )
    await devices.shot(page, 'e17-2-following')

    await press(page, `Open ${hawks}`)
    await until('the Hawks page', async () =>
      (await addressOf(page)).includes(`/groups/team/${ids.hawks}`)
    )
    const scheduleTab =
      '[aria-label="Team sections"] [role="tab"][aria-label="Schedule"]'
    await until(
      'the team Schedule tab',
      async () => (await page.page.$(scheduleTab)) != null
    )
    await page.m.tapOn({ css: scheduleTab })
    await waitForText(page, `@ ${ids.eaglesName}`)
    assert.deepEqual(await tabs(page), [
      'Videos',
      'Schedule',
      'Team',
      'Stats',
      'Chats'
    ])
    const schedule = await bodyText(page)
    assert(schedule.includes(`vs ${ids.owlsName}`))
    assert(schedule.includes(`@ ${ids.owlsName}`))
    assert(schedule.includes(`@ ${ids.eaglesName}`))
    // Published games are public; participation controls remain private.
    assert.equal(await page.page.$('[aria-label="RSVP"]'), null)
    await devices.shot(page, 'e17-3-schedule')

    await press(page, 'Team')
    await waitForText(page, 'Hank C')
    const team = await bodyText(page)
    for (const words of [
      'ADMINS',
      'Harper H',
      'Coach',
      'Scorekeeper',
      'Songkeeper',
      'PLAYERS',
      'Pat P'
    ]) {
      assert(team.includes(words), words)
    }
    await devices.shot(page, 'e17-4-team')

    assert.equal(await page.page.$('[aria-label="Pat P"]'), null)
    await press(page, 'Stats')
    await waitForText(
      page,
      'You need to be a member of this team to see individual player stats.'
    )
    await devices.shot(page, 'e17-5-private-stats')
    await ctx.checkpoint(
      'private-stats',
      {
        expect: [
          {
            text: 'You need to be a member of this team to see individual player stats.'
          }
        ]
      },
      page.m
    )
  })
}

/** Hc starts a DM with fan F, who replies; F has no New message and the server refuses F's own DM. */
async function staffMessageFan(ctx: HarnessContext): Promise<void> {
  const world = await chatWorld(ctx)
  const { people } = world
  await withDevices(ctx, world, 'fan', async devices => {
    const coach = await devices.device('Hc')
    await openChatTab(devices, coach)
    await pressText(coach, 'New message')
    await typeInto(coach, 'Name', 'Frank')
    await press(coach, 'Pick Frankie Fan')
    await devices.shot(coach, 'e18-1-hc-picks-f')
    await pressText(coach, 'Start conversation')
    await untilInChat(coach)
    await notNow(coach)
    await send(coach, 'Thanks for cheering, Frankie')

    const fan = await devices.device('F')
    await openChatTab(devices, fan)
    const fanDm = await dmWith(fan, [people.Hc.userId, people.F.userId])
    await tapChatRow(fan, fanDm)
    await notNow(fan)
    await waitForText(fan, 'Thanks for cheering, Frankie')
    await send(fan, 'Go Hawks!')
    await waitForText(coach, 'Go Hawks!')
    await devices.shot(coach, 'e18-2-hc-gets-reply')

    await openChatTab(devices, fan)
    assert(
      !(
        await fan.page.evaluate(() => String(document.body.textContent))
      ).includes('New message')
    )
    await devices.shot(fan, 'e18-3-f-no-new-message')
    const refused = await apiCall(fan, 'POST', '/chat/dms', {
      userIds: [people.Hc.userId]
    })
    assert.equal(refused.status, 403)
    assert.equal(refused.body.details.reason, 'notCandidate')
    await ctx.checkpoint(
      'no-new-message',
      { expect: [{ text: 'New message', absent: true }] },
      fan.m
    )
  })
}

/**
 * Pat (15) and Eli (16) need nobody else; neither parent A nor Eagles coach
 * Ec is offered Pat; Hc's DM with Pat has no guardian (the league is not an
 * LAO); Riley (12) has no chats.
 */
async function whoMayMessageAPlayer(ctx: HarnessContext): Promise<void> {
  const world = await chatWorld(ctx)
  const { people } = world
  await withDevices(ctx, world, 'players', async devices => {
    const player = await devices.device('P')
    await startDm(devices, player, 'Eli', 'Eli E')
    await untilInChat(player)
    await notNow(player)
    await dmWith(player, [people.P.userId, people.E.userId])
    await devices.shot(player, 'e19-1-p-e')

    for (const who of ['A', 'Ec']) {
      const page = await devices.device(who)
      await openChatTab(devices, page)
      await pressText(page, 'New message')
      await typeInto(page, 'Name', 'Pat')
      await waitForText(page, 'Nobody matches.')
      await devices.shot(page, `e19-2-${who.toLowerCase()}-no-p`)
    }

    const coach = await devices.device('Hc')
    // Pat's coach reads Pat in full.
    await startDm(devices, coach, 'Pat', 'Pat Player')
    await untilInChat(coach)
    await notNow(coach)
    await dmWith(coach, [people.Hc.userId, people.P.userId])
    await devices.shot(coach, 'e19-3-hc-p')

    const rookie = await devices.device('R')
    // Riley is 12: chat is closed to them, the notice in place of any list.
    await go(devices, rookie, '/chat')
    await waitForText(rookie, 'Chat Is for Ages 13 and Up')
    await devices.shot(rookie, 'e19-4-r-under13')
    await ctx.checkpoint(
      'under-13',
      { expect: [{ text: 'Chat Is for Ages 13 and Up' }] },
      rookie.m
    )
  })
}

export default defineHarness({
  ...BROWSER_CHAT_SPEC,
  id: 'messaging/browser-chat/chat-audiences',
  title:
    'Who is in which chat and who may message whom: Announcements, SafeSport, fans and players by age',
  covers: [
    'src/app/chat/ChatListScreen.tsx',
    'src/app/chat/IncludeAdultSheet.tsx',
    'src/app/chat/ConversationScreen.tsx',
    'src/app/chat/ChatGate.tsx',
    'src/app/screens/SearchScreen.tsx',
    'src/server/chat/audiences.ts',
    'src/server/chat/dms.ts',
    'src/server/chat/reconciler.ts'
  ],
  fixtures: ['browser-chat', 'browser-chat-family'],
  minutes: 14,
  scenarios: {
    'announcements-written-by-division-staff': announcements,
    'safesport-includes-another-adult': safeSport,
    'fan-follows-team-public-sections': fanFollows,
    'staff-message-a-fan-who-may-only-reply': staffMessageFan,
    'who-may-message-a-player': whoMayMessageAPlayer
  }
})
