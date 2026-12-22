import assert from 'node:assert/strict'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  bodyText,
  BROWSER_CHAT_SPEC,
  chatWorld,
  confirmChatAge,
  type Devices,
  go,
  joinByInvitation,
  mailedInvitation,
  press,
  pressText,
  sql,
  typeInto,
  until,
  waitForGone,
  waitForText,
  withDevices
} from './browserChat'

/**
 * Coach Hc keeps Pat's guardians and family from Pat's Settings tab. The
 * aunt, who has no account, joins through her invitation; parent D cannot
 * use the uncle's; parent B is linked as family; G1 is unlinked.
 */
async function guardiansAndFamily(ctx: HarnessContext): Promise<void> {
  const world = await chatWorld(ctx)
  const { people, ids } = world
  const pat = people.P
  const steps = async (devices: Devices): Promise<void> => {
    const coach = await devices.device('Hc')
    await go(devices, coach, `/players/${pat.userId}?onTeam=${ids.hawks}`)
    await press(coach, 'Player settings')
    await waitForText(coach, 'GUARDIANS AND FAMILY')
    await waitForText(coach, 'Glen Guardian')
    const listed = await bodyText(coach)
    assert(listed.includes('Gale Guardian'))
    assert(listed.includes(`Guardian · ${people.G1.email}`))
    assert(listed.includes(`Guardian · ${people.G2.email}`))
    await devices.shot(coach, 'e2-1-settings-guardians')

    // The aunt has no account: an invitation is mailed.
    await press(coach, 'Change guardians and family')
    // The player page names Pat in full to his coach.
    await waitForText(coach, 'Guardians and family of Pat Player')
    const auntAddress = ctx.address('aunt')
    const before = Date.now()
    await typeInto(coach, 'E-mail address or name', auntAddress)
    await press(coach, 'Add by e-mail')
    await waitForText(coach, `An invitation is on its way to ${auntAddress}`)
    await devices.shot(coach, 'e2-2-aunt-invited')
    const auntCode = await mailedInvitation(ctx, auntAddress, before)

    const aunt = await devices.device('Aunt', 1, { signedIn: false })
    await go(devices, aunt, `/i/${auntCode}`)
    await waitForText(aunt, `You are invited to watch ${ids.hawksName}`)
    await joinByInvitation(ctx, devices, aunt, 'Ava Aunt', auntAddress)
    await confirmChatAge(aunt)
    await waitForText(aunt, ids.hawksName)
    await devices.shot(aunt, 'e2-3-aunt-joined')

    // The uncle's invitation, opened by parent D signed in as D.
    const uncleAddress = ctx.address('uncle')
    const beforeUncle = Date.now()
    await typeInto(coach, 'E-mail address or name', uncleAddress)
    await press(coach, 'Add by e-mail')
    await waitForText(coach, `An invitation is on its way to ${uncleAddress}`)
    const uncleCode = await mailedInvitation(ctx, uncleAddress, beforeUncle)
    const parentD = await devices.device('D')
    await go(devices, parentD, `/i/${uncleCode}`)
    await pressText(parentD, 'Accept the invitation')
    await waitForText(
      parentD,
      'This invitation was sent to another e-mail address.'
    )
    await devices.shot(parentD, 'e2-4-d-refused')

    // Parent B, picked from the team, as an adult family member.
    await press(coach, 'Adult family member')
    await typeInto(coach, 'E-mail address or name', 'Bla')
    await press(coach, 'Add Blair Brooks')
    await waitForText(coach, 'Blair Brooks is linked.')
    await waitForText(coach, `Family · ${people.B.email}`)
    await devices.shot(coach, 'e2-5-b-family')

    // G1 removed.
    await press(coach, 'Remove Gale Guardian')
    await waitForGone(coach, 'Gale Guardian')
    await devices.shot(coach, 'e2-6-g1-removed')
    await pressText(coach, 'Done')
    await until('the Settings tab list to drop G1', async () => {
      const text = await bodyText(coach)
      return !text.includes('Gale Guardian') && text.includes('Ava Aunt')
    })
    await devices.shot(coach, 'e2-7-settings-after')

    // What the screens cannot show, read from the database.
    const b = await sql(
      ctx,
      `select l.kind,
         (select count(*) from memberships m where m.user_id = $1)::text as links
       from user_links l where l.user_id = $1 and l.related_user_id = $2`,
      [people.B.userId, pat.userId]
    )
    assert.deepEqual(b, [{ kind: 'family', links: '1' }])
    const bMembership = await sql(
      ctx,
      `select granted_by_link_id as granted from memberships
       where user_id = $1 and team_id = $2`,
      [people.B.userId, ids.hawks]
    )
    assert.deepEqual(bMembership, [{ granted: null }])

    const auntRows = await sql(
      ctx,
      `select l.kind, m.granted_by_link_id = l.id as same
       from user_emails e
       join user_links l on l.user_id = e.user_id and l.related_user_id = $2
       join memberships m on m.user_id = e.user_id and m.team_id = $3
       where lower(e.email) = $1`,
      [auntAddress.toLowerCase(), pat.userId, ids.hawks]
    )
    assert.deepEqual(auntRows, [{ kind: 'guardian', same: true }])

    const dLinks = await sql(
      ctx,
      'select id from user_links where user_id = $1',
      [people.D.userId]
    )
    assert.deepEqual(dLinks, [])
    const uncleUses = await sql(
      ctx,
      'select uses::int as uses from invites where lower(code) = lower($1)',
      [uncleCode]
    )
    assert.deepEqual(
      uncleUses.map(row => Number(row.uses)),
      [0]
    )

    const g1 = await sql(
      ctx,
      `select id from user_links where user_id = $1 and related_user_id = $2
       union all
       select id from memberships where user_id = $1 and team_id = $3`,
      [people.G1.userId, pat.userId, ids.hawks]
    )
    assert.deepEqual(g1, [])
    await ctx.checkpoint(
      'settings-after',
      { expect: [{ text: 'Ava Aunt' }] },
      coach.m
    )
  }
  await withDevices(ctx, world, 'guardians', steps, { hovers: false })
}

export default defineHarness({
  ...BROWSER_CHAT_SPEC,
  id: 'messaging/browser-chat/guardians-and-family',
  title:
    'A coach keeps a player’s guardians and family from the Settings tab, and an invitation works only for its own address',
  covers: [
    'src/app/components/GuardiansModal.tsx',
    'src/app/screens/JoinScreen.tsx',
    'src/server/people/guardians.ts',
    'src/server/invites/**'
  ],
  services: ['mail-capture'],
  sendsNoMail: false,
  minutes: 6,
  scenarios: {
    'guardians-and-family-from-player-settings': guardiansAndFamily
  }
})
