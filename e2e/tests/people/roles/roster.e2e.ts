import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  atPath,
  bodyText,
  cardColumn,
  guardiansWorld,
  heldRows,
  NARROW,
  PHONE,
  pressRole,
  scrollTap,
  scrollTo,
  settle,
  shown,
  signedIn,
  sqlRows,
  switchedOn,
  visit,
  where
} from '../../../rigs/people/guardianPages'
import { literal } from '../../../rigs/people/guardianPagesLogic'

/** A person's roles on a team, read back from the stack's database. */
async function teamRoles(
  ctx: HarnessContext,
  userId: string,
  teamId: string
): Promise<string[]> {
  return (
    await sqlRows(
      ctx,
      "SELECT role FROM scope_roles WHERE user_id = $1 AND scope_type = 'team' AND scope_id = $2",
      [userId, teamId]
    )
  )
    .map(row => String(row.role))
    .sort()
}

/**
 * The roster in six sections, as the team's admin reads it: every row
 * opens (a player's page, anybody else's profile), each name in full, and
 * Spectators holds the team's own members with no role, then a member of
 * its league and one of its division, each pilled with the level; Followers
 * holds the two who follow the team. The team card's place, kind pill and gear
 * share its right-hand column without touching, on this phone and a narrow one.
 */
async function rosterSections(ctx: HarnessContext): Promise<void> {
  const world = await guardiansWorld(ctx)
  const { ids } = world
  const admin = await signedIn(ctx, 'admin')
  await visit(ctx, admin, `/teams/${ids.teamA}?tab=team`)
  await shown(admin, 'FOLLOWERS')

  const page = await bodyText(admin)
  const headings = [
    'ADMINS',
    'STAFF',
    'PLAYERS',
    'FAMILY MEMBERS',
    'SPECTATORS',
    'FOLLOWERS'
  ].map(heading => ({ heading, at: page.indexOf(heading) }))
  for (const { heading, at } of headings) expect(at, heading).gte(0)
  expect(headings.map(({ at }) => at)).deep.equals(
    headings.map(({ at }) => at).sort((a, b) => a - b)
  )
  expect(page).not.includes('COACHES')
  expect(page).not.includes('OTHER MEMBERS')
  // Each row's text, by its name, and whether it is a button: the nearest box
  // around the name's own text that holds the person's picture too.
  const rows = (
    await admin.web.evaluate(() =>
      [...document.querySelectorAll('div, span')]
        .filter(node => node.children.length === 0)
        .map(node => {
          let row = node.parentElement
          while (
            row !== null &&
            row.querySelector('[data-testid="emblem"]') === null
          )
            row = row.parentElement
          return {
            name: node.textContent,
            text: row === null ? '' : row.textContent,
            button: row !== null && row.getAttribute('role') === 'button'
          }
        })
    )
  ).map(({ name, text, button }) => ({
    name: name ?? '',
    text: text ?? '',
    button
  }))
  const found = (name: string): { text: string; button: boolean } => {
    const match = rows.find(each => each.name === name)
    expect(match, name).not.equals(undefined)
    return match!
  }
  const row = (name: string): string => found(name).text
  // The admin manages the team's people, so reads everybody on its list in
  // full: the players, and the adults the list names beside them.
  expect(row('Mike Trout')).includes('Division coach')
  expect(row('Babe Ruth')).includes('League admin')
  expect(row('Owen Miller')).includes('Assistant')
  expect(row('Nick Punto')).includes('Scorekeeper')
  expect(row('Ichiro')).includes('Coach')
  expect(row('Ichiro')).not.includes('Division')
  expect(row('Alfonso Soriano')).includes('SS · 2B')
  expect(row('Alfonso Soriano')).includes('#7')
  expect(row('Tim Raines')).not.includes('#')
  expect(row('Gil Hodges')).not.includes('#')
  expect(row('Sandy Leon')).includes('Division spectator')
  expect(row('Leo Gomez')).includes('League spectator')
  // The team's own spectator and the followers carry no pill.
  for (const name of ['Gil Hodges', 'Grant Hartwig', 'Felipe Alou'])
    expect(row(name), name).not.match(/Division|League/)
  // For the team's admin every row opens, with a chevron: a player's page,
  // and staff, family, spectators and followers their profile.
  for (const name of [
    'Babe Ruth',
    'Mike Trout',
    'Owen Miller',
    'Nick Punto',
    'Ichiro',
    'Tim Raines',
    'Gil Hodges',
    'Leo Gomez',
    'Sandy Leon',
    'Felipe Alou',
    'Grant Hartwig',
    'Alfonso Soriano',
    'Ben Chapman',
    'Cody Decker',
    'Drew Ellis',
    'Elijah Dukes'
  ]) {
    expect(found(name).button, name).equals(true)
    expect(row(name), name).includes('chevron_right')
  }
  // In its section's order: the team's own staff, then the division's coach.
  expect(page.indexOf('Owen Miller')).lessThan(page.indexOf('Mike Trout'))
  expect(page.indexOf('Mike Trout')).lessThan(page.indexOf('PLAYERS'))
  // His own row, after the line under the player he guards names him.
  expect(page.lastIndexOf('Tim Raines')).greaterThan(
    page.indexOf('FAMILY MEMBERS')
  )
  // The team's own spectators, then the league's and the division's by name,
  // then the followers by name.
  expect(page.indexOf('Gil Hodges')).greaterThan(page.indexOf('SPECTATORS'))
  expect(page.indexOf('Gil Hodges')).lessThan(page.indexOf('Leo Gomez'))
  expect(page.indexOf('Leo Gomez')).lessThan(page.indexOf('Sandy Leon'))
  expect(page.indexOf('Sandy Leon')).lessThan(page.indexOf('FOLLOWERS'))
  expect(page.indexOf('FOLLOWERS')).lessThan(page.indexOf('Felipe Alou'))
  expect(page.indexOf('Felipe Alou')).lessThan(page.indexOf('Grant Hartwig'))
  await ctx.checkpoint(
    'roster-sections',
    {
      expect: [
        { text: literal('SPECTATORS') },
        { text: literal('FOLLOWERS') },
        { text: literal('COACHES'), absent: true }
      ]
    },
    admin.m
  )
  // The place, the Team pill and the gear share the card's right-hand column
  // without touching, and the team's name keeps its words whole, on this
  // phone and on a narrow one, in a browser opened that narrow.
  const narrow = await signedIn(ctx, 'admin', NARROW)
  await visit(ctx, narrow, `/teams/${ids.teamA}?tab=team`)
  await shown(narrow, 'FOLLOWERS')
  for (const [session, size] of [
    [admin, PHONE],
    [narrow, NARROW]
  ] as const)
    expect(
      await cardColumn(session, size, ids.teamAName),
      `${size.width} wide`
    ).deep.equals({
      parts: ['1st Place', 'Team', 'settings'],
      overlaps: [],
      brokenWords: []
    })
  await ctx.checkpoint(
    'roster-header-narrow',
    { expect: [{ text: literal('1st Place') }] },
    narrow.m
  )
}

/**
 * A person's roles from their profile. The admin opens Ichiro from the
 * roster and adds Scorekeeper at once; adds Grant Hartwig, who only follows
 * the Hawks, as their Coach and takes it away again. Ichiro opens Tim
 * Raines, with Alfonso under "Parent/Guardian of", and has no Admin
 * switch; the admin opens Tim from Demo Regular, where the division's roles
 * change and the league's are for reading. A player who can sign in has
 * Team roles at the bottom of Settings, where one who cannot has none; and
 * the admin takes the first off the team from below them, back to a roster
 * without him.
 */
async function profileRoles(ctx: HarnessContext): Promise<void> {
  const world = await guardiansWorld(ctx)
  const { accounts, ids } = world
  const ben = accounts.ben.userId

  // Ichiro's row opens his profile from the team, where his team roles
  // change at once.
  const admin = await signedIn(ctx, 'admin')
  await visit(ctx, admin, `/teams/${ids.teamA}?tab=team`)
  await shown(admin, 'Ichiro')
  await admin.m.scrollUntilVisible({
    element: { text: literal('Ichiro') },
    centerElement: true,
    timeout: 15000
  })
  await admin.m.tapOn({ text: literal('Ichiro'), timeout: 15000 })
  await shown(admin, `Team · ${ids.teamAName}`)
  expect((await where(admin)).pathname).equals(
    `/teams/${ids.teamA}/people/${accounts.teamCoach.userId}`
  )
  expect(await heldRows(admin, 'team')).deep.include({
    coach: 'On',
    scorekeeper: 'Off',
    songkeeper: 'Off',
    admin: 'Off',
    follower: 'Not following'
  })
  await pressRole(admin, 'team', 'scorekeeper')
  await switchedOn(admin, 'role-team-scorekeeper')
  // The rows that used to be the roles sheet, after Scorekeeper was added.
  // The switch was scrolled to, so the section's top is above the screen.
  await admin.m.scrollUntilVisible({
    element: { css: '[data-testid="roles-team"]' },
    direction: 'UP',
    timeout: 15000
  })
  await ctx.checkpoint(
    'coach-roles-after',
    { expect: [{ id: 'role-team-scorekeeper' }] },
    admin.m
  )
  await eventually(async () => {
    expect(
      await teamRoles(ctx, accounts.teamCoach.userId, ids.teamA)
    ).deep.equals(['coach', 'scorekeeper'])
  })

  // The admin adds Grant as Coach from his profile, and takes it away.
  await visit(
    ctx,
    admin,
    `/teams/${ids.teamA}/people/${accounts.follower.userId}`
  )
  await shown(admin, 'Grant Hartwig')
  await shown(admin, `Team · ${ids.teamAName}`)
  expect(await heldRows(admin, 'team')).deep.include({
    admin: 'Off',
    coach: 'Off',
    member: 'Off',
    follower: 'Following'
  })
  await pressRole(admin, 'team', 'coach')
  await eventually(async () => {
    expect(await teamRoles(ctx, accounts.follower.userId, ids.teamA)).includes(
      'coach'
    )
  })
  await switchedOn(admin, 'role-team-member')
  expect(await heldRows(admin, 'team')).deep.include({
    coach: 'On',
    member: 'On'
  })
  // Taking a role away asks first; the other memberships stay.
  await pressRole(admin, 'team', 'coach')
  await eventually(async () => {
    expect(
      await teamRoles(ctx, accounts.follower.userId, ids.teamA)
    ).deep.equals([])
  })

  // Ichiro, the team's coach, opens Tim Raines: Alfonso under Parent/Guardian
  // of, his roles here changeable, Admin not.
  const coach = await signedIn(ctx, 'teamCoach')
  await visit(
    ctx,
    coach,
    `/teams/${ids.teamA}/people/${accounts.guardian.userId}`
  )
  await shown(coach, 'Tim Raines')
  await shown(coach, 'PARENT/GUARDIAN OF')
  // The coach reads their player in full.
  await shown(coach, 'Alfonso Soriano')
  const coachView = await heldRows(coach, 'team')
  expect(coachView.admin).equals('—')
  expect(coachView.coach).equals('Off')
  for (const level of ['division', 'league'])
    expect(
      Object.values(await heldRows(coach, level)).some(
        value => value === 'On' || value === 'Off'
      ),
      level
    ).equals(false)
  await ctx.checkpoint(
    'person-profile-team',
    {
      expect: [
        { text: literal('Tim Raines') },
        { text: literal('Alfonso Soriano') }
      ]
    },
    coach.m
  )
  // Alfonso's row opens Alfonso, on the Hawks.
  await coach.m.tapOn({ text: literal('Alfonso Soriano'), timeout: 15000 })
  await coach.web.waitFor(() => location.pathname.startsWith('/players/'), {
    timeout: 15000
  })
  expect((await where(coach)).searchParams.get('onTeam')).equals(ids.teamA)

  // The same person from the division: its roles change, the league's don't.
  await visit(
    ctx,
    admin,
    `/divisions/${ids.divisionA}/people/${accounts.guardian.userId}`
  )
  await shown(admin, `Division · ${ids.divisionAName}`)
  await shown(admin, 'Alfonso Soriano')
  const division = await bodyText(admin)
  expect(division).includes('DIVISION ROLES')
  expect(division).includes('LEAGUE ROLES')
  expect(division).not.includes('TEAM ROLES')
  expect((await heldRows(admin, 'division')).admin).equals('Off')
  expect((await heldRows(admin, 'league')).admin).equals('—')
  await ctx.checkpoint(
    'person-profile-division',
    {
      expect: [
        { text: literal('DIVISION ROLES') },
        { text: literal('TEAM ROLES'), absent: true }
      ]
    },
    admin.m
  )

  // A player who can sign in has Team roles at the bottom of Settings.
  const benSettings = `/players/${ben}?tab=settings&onTeam=${ids.teamA}`
  await visit(ctx, admin, benSettings)
  await shown(admin, 'TEAM ROLES')
  await scrollTo(admin, '[data-testid="playerTeamRoles"]')
  await pressRole(admin, 'team', 'songkeeper')
  await eventually(async () => {
    expect(await teamRoles(ctx, ben, ids.teamA)).includes('songkeeper')
  })
  await switchedOn(admin, 'role-team-songkeeper')
  await ctx.checkpoint(
    'player-roles-settings',
    { expect: [{ id: 'role-team-songkeeper' }] },
    admin.m
  )
  // One who cannot sign in has none.
  await visit(
    ctx,
    admin,
    `/players/${ids.cody}?tab=settings&onTeam=${ids.teamA}`
  )
  await shown(admin, 'JERSEY NUMBER')
  await settle(admin)
  expect(await bodyText(admin)).not.includes('TEAM ROLES')

  // The admin takes Ben, who can sign in and is a songkeeper now, off the
  // Hawks from the very bottom of his Settings: after the sheet, the roster,
  // without him, and every team role gone with him.
  await visit(ctx, admin, benSettings)
  await shown(admin, 'TEAM ROLES')
  await scrollTap(admin, `Remove from ${ids.teamAName}`)
  await shown(
    admin,
    `Ben Chapman leaves ${ids.teamAName}: off the roster, and every role they hold on it.`
  )
  await admin.m.tapOn({
    css: '[aria-label="Remove Ben Chapman"]',
    timeout: 15000
  })
  await atPath(admin, `/teams/${ids.teamA}`)
  await eventually(async () => {
    expect(
      await sqlRows(
        ctx,
        'SELECT id FROM memberships WHERE team_id = $1 AND user_id = $2',
        [ids.teamA, ben]
      )
    ).deep.equals([])
  })
  expect(await teamRoles(ctx, ben, ids.teamA)).deep.equals([])
  await shown(admin, `Removed Ben Chapman from ${ids.teamAName}`)
  await shown(admin, 'Alfonso Soriano')
  const rosterNames = await admin.web.evaluate(() => {
    const roster = document.querySelector('[data-testid="teamTabContent"]')
    if (roster === null) throw new Error('No roster')
    return [...roster.querySelectorAll('div, span')]
      .filter(node => node.children.length === 0)
      .map(node => String(node.textContent))
  })
  // The admin reads the players left in full.
  expect(rosterNames).includes('Alfonso Soriano')
  expect(rosterNames).includes('Cody Decker')
  expect(rosterNames).not.includes('Ben C')
  expect(rosterNames).not.includes('Ben Chapman')
  await ctx.checkpoint(
    'player-remove-from-team',
    {
      expect: [
        { text: literal('Alfonso Soriano') },
        { text: literal('Ben Chapman'), absent: true }
      ]
    },
    admin.m
  )
}

export default defineHarness({
  id: 'people/roles/roster',
  title:
    'The roster’s six sections, and a person’s roles changed from their profile and a player’s Settings',
  kind: 'e2e',
  covers: [
    'src/app/screens/TeamPage.tsx',
    'src/app/screens/TeamScreen.tsx',
    'src/app/screens/GroupPeoplePage.tsx',
    'src/app/screens/PersonProfileScreen.tsx',
    'src/app/screens/PlayerSettingsTab.tsx',
    'src/app/screens/PlayerTeamRoles.tsx',
    'src/app/screens/PlayerRemoveFromTeam.tsx',
    'src/server/routes/teams.ts',
    'src/server/routes/people.ts',
    'src/server/routes/manage.ts'
  ],
  stack: 'isolated',
  fixtures: ['guardians'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 6,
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
  sendsNoMail: true,
  scenarios: {
    'roster-sections': rosterSections,
    'profile-roles': profileRoles
  }
})
