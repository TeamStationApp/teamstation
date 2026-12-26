import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { waitForCss } from '../../../core/webReads'
import {
  apiAs,
  atPath,
  bodyText,
  type Call,
  fill,
  guardiansWorld,
  scrollTap,
  settle,
  shown,
  signedIn,
  sqlRows,
  tap,
  visit,
  where
} from '../../../rigs/people/guardianPages'
import {
  askAgainOn,
  containing,
  literal
} from '../../../rigs/people/guardianPagesLogic'

/** Any sender: the invitation is told by its subject and body. */
const ANY_SENDER = '@'

/** The players a person's own guardian requests name, by status, oldest first. */
async function requestsBy(
  ctx: HarnessContext,
  sender: string,
  status: 'pending' | 'declined'
): Promise<Array<{ id: string; player: string }>> {
  return (
    await sqlRows(
      ctx,
      `SELECT id, terms->>'playerUserId' AS player FROM group_requests
       WHERE sender_id = $1 AND kind = 'guardian' AND status = $2 ORDER BY sent_at`,
      [sender, status]
    )
  ).map(row => ({ id: String(row.id), player: String(row.player) }))
}

/** A player's guardians, by user id, sorted. */
async function guardiansOf(
  ctx: HarnessContext,
  player: string
): Promise<string[]> {
  return (
    await sqlRows(
      ctx,
      "SELECT user_id FROM user_links WHERE related_user_id = $1 AND kind = 'guardian'",
      [player]
    )
  )
    .map(row => String(row.user_id))
    .sort()
}

/** Opens a player's Settings beside the Hawks, once its form is drawn. */
async function openSettings(
  ctx: HarnessContext,
  world: FixtureManifest,
  session: WebSession,
  player: string
): Promise<void> {
  await visit(
    ctx,
    session,
    `/players/${player}?tab=settings&onTeam=${world.ids.teamA}`
  )
  await waitForCss(session, 'input[aria-label="Jersey number"]', {
    timeout: 20000
  })
  await settle(session)
}

/** Opens a player of the Hawks from the team's roster. */
async function openFromRoster(
  ctx: HarnessContext,
  world: FixtureManifest,
  session: WebSession,
  rowLabel: string,
  player: string
): Promise<void> {
  await visit(ctx, session, `/teams/${world.ids.teamA}?tab=team`)
  await shown(session, 'PLAYERS')
  const css = `[aria-label^="${rowLabel}"]`
  await session.m.scrollUntilVisible({
    element: { css },
    centerElement: true,
    timeout: 15000
  })
  await session.m.tapOn({ css, timeout: 15000 })
  await atPath(session, `/players/${player}`)
  await settle(session)
}

/** Asks to be the open player's guardian through the sheet. */
async function ask(session: WebSession, name: string): Promise<void> {
  await shown(session, 'Request to be a guardian')
  await tap(session, 'Request to be a guardian')
  await shown(session, `Ask to be ${name}’s guardian?`)
  await tap(session, 'Send request')
}

/** The request button's label, or '' when there is none. */
async function requestLabel(session: WebSession): Promise<string> {
  return (
    (await session.web.evaluate(() => {
      const button = [...document.querySelectorAll('[role="button"]')].find(
        node =>
          node.textContent === 'Request to be a guardian' ||
          node.textContent === 'Guardian request sent'
      )
      return button === undefined ? null : button.textContent
    })) ?? ''
  )
}

/** `user` asks to be `player`'s guardian through the API. */
async function requestAs(
  call: Call,
  user: string,
  player: string,
  key: string
): Promise<{ status: number; body: any }> {
  return await call('POST', '/relationship-requests', {
    kind: 'guardian',
    playerUserId: player,
    guardian: { userId: user },
    idempotencyKey: key
  })
}

/**
 * The coach invites the first guardian of Cody, who has none, by address
 * from his Settings beside the Hawks; Jason accepts. Once Cody has one, the
 * coach's Settings offers no invitation, as for Alfonso, and the API refuses
 * the team's.
 */
async function inviteFirst(ctx: HarnessContext): Promise<void> {
  const world = await guardiansWorld(ctx)
  const { accounts, ids } = world
  const coachId = accounts.teamCoach.userId
  const address = accounts.first.email

  const coach = await signedIn(ctx, 'teamCoach')
  await openSettings(ctx, world, coach, ids.cody)
  await shown(coach, 'Invite a guardian')
  await fill(coach, 'E-mail address', address)
  await scrollTap(coach, 'Send invitation')
  await shown(coach, `An invitation is on its way to ${address}.`)
  await ctx.checkpoint(
    'invitation-sent',
    { expect: [{ text: containing('An invitation is on its way') }] },
    coach.m
  )
  const invited = await requestsBy(ctx, coachId, 'pending')
  expect(invited.map(row => row.player)).deep.equals([ids.cody])
  // The mail names Cody short, and the team that sent it.
  const mail = await ctx.mail(address, ANY_SENDER)
  expect(mail.subject).equals("Be Cody D's guardian on TeamStation")
  expect(mail.body()).includes(`from ${ids.teamAName}`)
  // The coach, who may read him in full, reads his own sent request so.
  const asCoach = await apiAs(ctx, accounts.teamCoach)
  const sent = await asCoach('GET', '/me/notifications?sent=1')
  expect(
    (sent.body.items as Array<{ title: string }>).map(item => item.title)
  ).deep.equals(['Be a guardian of Cody Decker'])
  const asFirst = await apiAs(ctx, accounts.first)
  const accepted = await asFirst(
    'POST',
    `/relationship-requests/${invited[0].id}/accept`,
    { idempotencyKey: `guardian-first-accept-${world.nonce}` }
  )
  expect(accepted.body.status).equals('accepted')
  expect(await guardiansOf(ctx, ids.cody)).deep.equals([accounts.first.userId])

  // Cody has a guardian now: the coach's Settings for him, as for Alfonso,
  // offers no invitation, and the team's is refused.
  for (const [name, player] of [
    ['Cody', ids.cody],
    ['Alfonso', ids.alfonso]
  ]) {
    await openSettings(ctx, world, coach, player)
    expect(await bodyText(coach), name).not.includes('Invite a guardian')
  }
  await ctx.checkpoint(
    'no-second-invitation',
    { expect: [{ text: literal('Invite a guardian'), absent: true }] },
    coach.m
  )
  const refused = await asCoach('POST', '/relationship-requests', {
    kind: 'guardian',
    playerUserId: ids.cody,
    guardian: { email: ctx.address(`second-parent-${world.nonce}`) },
    sender: { kind: 'team', id: ids.teamA },
    idempotencyKey: `guardian-coach-again-${world.nonce}`
  })
  expect(refused.status).equals(403)
  expect(refused.body.message).equals(
    'Cody D has a guardian already. Ask them to invite another guardian.'
  )
}

/**
 * Tim, Alfonso's guardian, invites Freddie from Alfonso's Settings beside
 * the Hawks, in his own name. Freddie accepts in his notifications, opens
 * Alfonso from the team and saves the jersey and positions, and finds the
 * walk-up song he set. Alfonso leaves the Comets, and Freddie, there only
 * through him, loses the team.
 */
async function secondGuardian(ctx: HarnessContext): Promise<void> {
  const world = await guardiansWorld(ctx)
  const { accounts, ids } = world
  const invitee = accounts.invitee
  const address = invitee.email

  const tim = await signedIn(ctx, 'guardian')
  await openSettings(ctx, world, tim, ids.alfonso)
  await shown(tim, 'Invite a guardian')
  await fill(tim, 'E-mail address', address)
  await scrollTap(tim, 'Send invitation')
  await shown(tim, `An invitation is on its way to ${address}.`)
  const byTim = await requestsBy(ctx, accounts.guardian.userId, 'pending')
  expect(byTim.map(row => row.player)).deep.equals([ids.alfonso])
  // The mail names Alfonso short and Tim, and no team: a guardian sent it.
  const mail = await ctx.mail(address, ANY_SENDER)
  expect(mail.subject).equals("Be Alfonso S's guardian on TeamStation")
  expect(mail.body()).includes('Tim Raines invited you')
  expect(mail.body()).not.includes('Tim Raines from ')
  const asTim = await apiAs(ctx, accounts.guardian)
  const timSent = await asTim('GET', '/me/notifications?sent=1')
  expect(
    (timSent.body.items as Array<{ title: string }>).map(item => item.title)
  ).deep.equals(['Be a guardian of Alfonso Soriano'])
  const asInvitee = await apiAs(ctx, invitee)
  expect((await asInvitee('GET', '/teams')).body).deep.equals([])

  // Freddie accepts in his notifications, on the card, where the list stays.
  const freddie = await signedIn(ctx, 'invitee')
  await visit(ctx, freddie, '/notifications')
  await shown(freddie, 'Be a guardian of Alfonso S')
  await shown(freddie, 'Tim Raines invited you')
  const accept = '[aria-label="Accept Be a guardian of Alfonso S"]'
  await freddie.m.tapOn({ css: accept, timeout: 15000 })
  await freddie.m.assertNotVisible({ css: accept, timeout: 15000 })
  await tap(freddie, 'History')
  await shown(freddie, 'Accepted')
  expect(await guardiansOf(ctx, ids.alfonso)).deep.equals(
    [accounts.guardian.userId, invitee.userId].sort()
  )
  // A guardian now, he reads Alfonso in full.
  const inbox = await asInvitee('GET', '/me/notifications?history=1')
  expect(inbox.body.items[0]).deep.include({
    title: 'Be a guardian of Alfonso Soriano',
    status: 'accepted'
  })
  const roles = await asInvitee('GET', '/me/roles')
  expect(roles.body.guardianOf).deep.equals([ids.alfonso])
  const teams = await asInvitee('GET', '/teams')
  expect(
    (teams.body as Array<{ id: string }>).map(team => team.id).sort()
  ).deep.equals([ids.teamA, ids.secondTeam].sort())

  // He opens Alfonso from the Hawks and saves his number and positions.
  await openFromRoster(ctx, world, freddie, 'Alfonso S', ids.alfonso)
  await tap(freddie, 'Player settings')
  await waitForCss(freddie, 'input[aria-label="Jersey number"]', {
    timeout: 20000
  })
  // A guardian manages the child, and may invite another guardian.
  expect(await bodyText(freddie)).includes('Invite a guardian')
  await fill(freddie, 'Jersey number', '17')
  for (const position of ['2B', 'CF'])
    await freddie.m.tapOn({
      css: `[role="button"][aria-label="Player position ${position}"]`,
      timeout: 15000
    })
  await scrollTap(freddie, 'Save')
  await shown(freddie, 'Saved.')
  await ctx.checkpoint(
    'guardian-settings-team',
    {
      expect: [{ text: literal('Saved.') }],
      readBack: async () => {
        const [saved] = await sqlRows(
          ctx,
          'SELECT jersey, positions FROM memberships WHERE user_id = $1 AND team_id = $2',
          [ids.alfonso, ids.teamA]
        )
        expect(saved).deep.equals({ jersey: '17', positions: ['SS', 'CF'] })
      }
    },
    freddie.m
  )
  const roster = await asInvitee('GET', `/teams/${ids.teamA}/roster`)
  expect(
    (roster.body as Array<{ userId: string }>).find(
      row => row.userId === ids.alfonso
    )
  ).deep.include({ jersey: '17', positions: ['SS', 'CF'] })

  // The web app has no song picker, so the song goes in through the API as
  // Freddie; the Walk-up tab then shows it.
  const song = await asInvitee(
    'PUT',
    `/teams/${ids.teamA}/players/${ids.alfonso}/walk-up-song`,
    {
      provider: 'appleMusic',
      providerId: '1000000002',
      isrc: null,
      title: 'Demo Walk-up',
      artist: 'Demo Band',
      album: null,
      artworkUrl: null,
      durationMs: 180000,
      startMs: 30000,
      endMs: 45000
    }
  )
  expect(song.status).equals(200)
  await tap(freddie, 'Walk-up', 'tab')
  await shown(freddie, 'Demo Walk-up')
  await shown(freddie, 'Demo Band')
  expect((await where(freddie)).searchParams.get('tab')).equals('walkup')
  await ctx.checkpoint(
    'guardian-walkup',
    {
      expect: [
        { text: containing('Demo Walk-up') },
        { text: containing('Demo Band') }
      ]
    },
    freddie.m
  )

  // Alfonso leaves the Comets, and Freddie, who is there only through him,
  // loses the team.
  const comets = await asInvitee('GET', `/teams/${ids.secondTeam}`)
  expect(comets.body.canViewPrivate).equals(true)
  const asAdmin = await apiAs(ctx, accounts.admin)
  const removed = await asAdmin(
    'DELETE',
    `/manage/team/${ids.secondTeam}/people/${ids.alfonso}`
  )
  expect(removed.status).equals(200)
  expect(removed.body).deep.equals({ removed: true })
  const after = await asInvitee('GET', '/teams')
  expect(
    (after.body as Array<{ id: string }>).map(team => team.id)
  ).deep.equals([ids.teamA])
  const gone = await asInvitee('GET', `/teams/${ids.secondTeam}`)
  expect(gone.body.canViewPrivate).equals(false)
}

/**
 * Gil, a member of the Hawks with no say over Ben, asks to be his guardian,
 * and Ben, whose account signs in, approves in his notifications.
 */
async function strangerRequest(ctx: HarnessContext): Promise<void> {
  const world = await guardiansWorld(ctx)
  const { accounts } = world
  const ben = accounts.ben.userId
  const gil = await signedIn(ctx, 'asker')
  await openFromRoster(ctx, world, gil, 'Ben C', ben)
  await shown(gil, 'Request to be a guardian')
  await tap(gil, 'Request to be a guardian')
  await shown(gil, 'Ask to be Ben C’s guardian?')
  await shown(
    gil,
    'Ben C or a guardian of theirs decides, or a coach of one of their teams if they have no guardian.'
  )
  await ctx.checkpoint(
    'guardian-request-sheet',
    { expect: [{ text: literal('Ask to be Ben C’s guardian?') }] },
    gil.m
  )
  await tap(gil, 'Send request')
  await shown(gil, 'Guardian request sent')
  expect(await requestLabel(gil)).equals('Guardian request sent')
  expect(
    await gil.web.evaluate(() => {
      const button = [...document.querySelectorAll('[role="button"]')].find(
        node => node.textContent === 'Guardian request sent'
      )
      return button === undefined ? null : button.getAttribute('aria-disabled')
    })
  ).equals('true')
  await ctx.checkpoint(
    'guardian-request',
    {
      expect: [{ text: literal('Guardian request sent') }],
      readBack: async () => {
        const asked = await requestsBy(ctx, accounts.asker.userId, 'pending')
        expect(asked.map(row => row.player)).deep.equals([ben])
      }
    },
    gil.m
  )

  // Ben signs in and approves.
  const player = await signedIn(ctx, 'ben')
  await visit(ctx, player, '/notifications')
  const asked = "Gil Hodges asks to be Ben Chapman's guardian"
  await shown(player, asked)
  const accept = `[aria-label="Accept ${asked}"]`
  await player.m.tapOn({ css: accept, timeout: 15000 })
  await player.m.assertNotVisible({ css: accept, timeout: 15000 })
  await tap(player, 'History')
  await shown(player, 'Accepted')
  await eventually(async () => {
    expect(await guardiansOf(ctx, ben)).deep.equals([accounts.asker.userId])
  })
  const gilRoles = await (await apiAs(ctx, accounts.asker))('GET', '/me/roles')
  expect(gilRoles.body.guardianOf).deep.equals([ben])
}

/**
 * Gil has five requests waiting; the sixth, in the app and the API, is
 * refused. Ivan has three declined, by those with a say: Tim for Alfonso,
 * and the coach for Drew and Frank, who have no guardian; the fourth is
 * refused until a week after the third decline. Jorge's three were declined
 * more than a week ago, so his next request is taken, and asking again in
 * the app answers with the request already waiting.
 */
async function requestLimits(ctx: HarnessContext): Promise<void> {
  const world = await guardiansWorld(ctx)
  const { accounts, ids, nonce } = world
  let retry = 0
  const key = (): string => `guardian-limits-${nonce}-${++retry}`

  // Gil asks about five players through the API; the sixth, in the app.
  const gilId = accounts.asker.userId
  const asGil = await apiAs(ctx, accounts.asker)
  const limit =
    'You have 5 guardian requests waiting. Wait for an answer before asking again.'
  for (const [name, player] of [
    ['Alfonso', ids.alfonso],
    ['Ben', accounts.ben.userId],
    ['Cody', ids.cody],
    ['Drew', ids.drew],
    ['Elijah', ids.elijah]
  ]) {
    const answer = await requestAs(asGil, gilId, player, key())
    expect(answer.status, `Gil asks about ${name}`).equals(201)
  }
  const gil = await signedIn(ctx, 'asker')
  await openFromRoster(ctx, world, gil, 'Frank T', ids.frank)
  await ask(gil, 'Frank T')
  await shown(gil, limit)
  expect(await requestLabel(gil)).equals('Request to be a guardian')
  await ctx.checkpoint(
    'guardian-limit',
    { expect: [{ text: containing('guardian requests waiting') }] },
    gil.m
  )
  const sixth = await requestAs(asGil, gilId, ids.frank, key())
  expect(sixth.status).equals(429)
  expect(sixth.body).deep.include({ code: 'rateLimited', message: limit })
  expect(await requestsBy(ctx, gilId, 'pending')).has.length(5)

  // Ivan is declined three times by those with a say.
  const ivanId = accounts.declined.userId
  const asIvan = await apiAs(ctx, accounts.declined)
  const asTim = await apiAs(ctx, accounts.guardian)
  const asCoach = await apiAs(ctx, accounts.teamCoach)
  for (const [name, player, decider] of [
    ['Alfonso', ids.alfonso, asTim],
    ['Drew', ids.drew, asCoach],
    ['Frank', ids.frank, asCoach]
  ] as const) {
    const answer = await requestAs(asIvan, ivanId, player, key())
    expect(answer.status, `Ivan asks about ${name}`).equals(201)
    const decided = await decider(
      'POST',
      `/relationship-requests/${answer.body.id}/decline`,
      { idempotencyKey: key() }
    )
    expect(decided.status).equals(200)
    expect(decided.body.status).equals('declined')
  }
  const [third] = await sqlRows(
    ctx,
    `SELECT max(resolved_at) AS at FROM group_requests
     WHERE sender_id = $1 AND kind = 'guardian' AND status = 'declined'`,
    [ivanId]
  )
  const blocked = `Three guardian requests were declined. You can ask again on ${askAgainOn(new Date(String(third.at)))}.`
  const ivan = await signedIn(ctx, 'declined')
  await openFromRoster(ctx, world, ivan, 'Elijah D', ids.elijah)
  await ask(ivan, 'Elijah D')
  await shown(ivan, blocked)
  expect(await requestLabel(ivan)).equals('Request to be a guardian')
  await ctx.checkpoint(
    'guardian-blocked',
    { expect: [{ text: containing('Three guardian requests were declined') }] },
    ivan.m
  )
  const fourth = await requestAs(asIvan, ivanId, ids.elijah, key())
  expect(fourth.status).equals(429)
  expect(fourth.body).deep.include({ code: 'rateLimited', message: blocked })

  // Jorge's block ended a day ago: his request is taken.
  const jorgeId = accounts.lapsed.userId
  const asJorge = await apiAs(ctx, accounts.lapsed)
  const taken = await requestAs(asJorge, jorgeId, ids.elijah, key())
  expect(taken.status).equals(201)
  expect(taken.body.status).equals('pending')
  // In the app, asking again answers with the request already waiting: no
  // block, and no second request.
  const jorge = await signedIn(ctx, 'lapsed')
  await openFromRoster(ctx, world, jorge, 'Elijah D', ids.elijah)
  expect(await requestLabel(jorge)).equals('Request to be a guardian')
  await ask(jorge, 'Elijah D')
  await shown(jorge, 'Guardian request sent')
  expect(await bodyText(jorge)).not.includes(
    'Three guardian requests were declined'
  )
  await ctx.checkpoint(
    'guardian-asked-again',
    {
      expect: [
        { text: literal('Guardian request sent') },
        {
          text: containing('Three guardian requests were declined'),
          absent: true
        }
      ]
    },
    jorge.m
  )
  expect(
    (await requestsBy(ctx, jorgeId, 'pending')).map(row => row.player)
  ).deep.equals([ids.elijah])
  const jorgeSent = await asJorge('GET', '/me/notifications?sent=1')
  expect(jorgeSent.body.items).deep.equals([
    {
      ...jorgeSent.body.items[0],
      title: "Jorge Posada asks to be Elijah D's guardian",
      status: 'pending'
    }
  ])
}

export default defineHarness({
  id: 'people/guardians/requests',
  title:
    'Guardians invited by a coach or a guardian, asked for by a stranger, and the limits on asking',
  kind: 'e2e',
  covers: [
    'src/app/screens/PlayerGuardians.tsx',
    'src/app/screens/PlayerSettingsTab.tsx',
    'src/app/screens/PlayerScreen.tsx',
    'src/app/screens/NotificationsScreen.tsx',
    'src/server/routes/guardians.ts',
    'src/server/routes/groups.ts',
    'src/server/groups/guardianLimits.ts',
    'src/server/groups/requests.ts',
    'src/server/email/sendMail.ts'
  ],
  stack: 'isolated',
  fixtures: ['guardians'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: ['mail-capture'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [
    'api-500',
    'api-hang',
    'api-garbage',
    'wrong-data',
    'not-saved',
    'hidden-element',
    'blank-screen'
  ],
  manual: false,
  scenarios: {
    'invite-first': inviteFirst,
    'second-guardian': secondGuardian,
    'stranger-request': strangerRequest,
    'request-limits': requestLimits
  }
})
