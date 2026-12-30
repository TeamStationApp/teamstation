import { expect } from 'chai'

import { makeId } from '../../../../src/common/ids'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordPage } from '../../../core/video'
import {
  api,
  contains,
  evaluate,
  fill,
  go,
  gone,
  labelled,
  literal,
  near,
  type Opened,
  openSettings,
  PHONE,
  sql,
  tap,
  type Web
} from './settingsScreens'

/**
 * A team's settings (`settingsCleanup.e2e.ts`'s E11–E25, and
 * `settingsCleanup2.e2e.ts`'s E1): the name saves on its own, Add People is
 * a route of its own that checks its addresses and sends invitations, every
 * player is managed there, spectator links count their uses, a parent is
 * left only after its review, and a league's or division's placeholder team
 * starts from the shared creation and Location screens. A league, team or
 * division name that is refused says why under its field.
 */

const TORONTO = {
  city: 'Toronto',
  region: 'Ontario',
  country: 'Canada',
  placeId: null,
  timezone: 'America/Toronto'
}

interface Harbor extends Opened {
  team: string
  league: string
  division: string
  invited: string
}

/**
 * Bluebirds of Harbor League, both in Toronto, playing its Spring 2026
 * division; Mike Trout (with no address) and Ichiro Suzuki play for it, Tim
 * Raines is a member, and an invitation is waiting.
 */
async function harbor(ctx: HarnessContext): Promise<Harbor> {
  const opened = await openSettings(ctx)
  const { ids, nonce, world, web } = opened
  const team = `Bluebirds ${nonce}`
  const league = `Harbor League ${nonce}`
  const division = `Spring 2026 ${nonce}`
  await sql(ctx, 'update teams set name = $2, locality = $3 where id = $1', [
    ids.teamA,
    team,
    JSON.stringify(TORONTO)
  ])
  await sql(ctx, 'update leagues set name = $2, locality = $3 where id = $1', [
    ids.leagueA,
    league,
    JSON.stringify(TORONTO)
  ])
  await sql(ctx, 'update divisions set name = $2 where id = $1', [
    ids.divisionA,
    division
  ])
  for (const [role, isPlayer] of [
    ['coach', true],
    ['member', false]
  ] as const)
    await sql(
      ctx,
      `insert into memberships (id, user_id, team_id, role, is_player)
       values ($1, $2, $3, 'member', $4)`,
      [makeId('membership'), world.accounts[role].userId, ids.teamA, isPlayer]
    )
  await sql(ctx, 'delete from user_emails where user_id = $1', [
    world.accounts.coach.userId
  ])
  const invited = ctx.address('settings-invite')
  await web.m.openLink({ link: `${opened.origin}/account` })
  await contains(web, 'EMAIL ADDRESSES')
  const sent = await api(web, 'POST', `/manage/team/${ids.teamA}/people`, {
    email: invited,
    admin: false,
    flags: [],
    idempotencyKey: `settings-invitation-${nonce}`
  })
  expect(sent.status, JSON.stringify(sent.body)).lessThan(300)
  return { ...opened, team, league, division, invited }
}

function settingsPath(opened: Opened): string {
  return `/groups/team/${opened.ids.teamA}/settings`
}

/** What the server says of a name it refuses. */
const TAKEN = 'That name is taken.'
const NAME_INPUT = '[data-scene-role="top"] input[aria-label="Name"]'

/** One frame of the Name field: how strongly its reason shows, and how far below the field what follows it stands. */
interface NameFrame {
  t: number
  opacity: number
  save: number
  next: number
}

/**
 * Has the page note, on every animation frame, the refused name's reason,
 * Save name and the row after it, until `nameFrames` reads them. The places
 * are taken from the field's own top, so nothing above it counts.
 */
async function watchName(web: Web): Promise<void> {
  await evaluate(
    web,
    (selector: string, said: string) => {
      const input = document.querySelector<HTMLElement>(selector)
      if (input === null) throw new Error('No Name field on screen')
      const scene = input.closest<HTMLElement>('[data-scene-role="top"]')!
      const buttons = [
        ...scene.querySelectorAll<HTMLElement>('[role="button"]')
      ]
      const at = buttons.findIndex(node => node.textContent === 'Save name')
      const [save, next] = [buttons[at], buttons[at + 1]]
      const frames: unknown[] = []
      const page = window as unknown as {
        nameWatch: { frames: unknown[]; on: boolean }
      }
      const watch = { frames, on: true }
      page.nameWatch = watch
      const note = (t: number): void => {
        if (!watch.on) return
        let opacity = 0
        for (const line of scene.querySelectorAll('[role="alert"]')) {
          if (line.textContent !== said) continue
          let shown = 1
          for (
            let node: Element | null = line;
            node !== null && node !== scene;
            node = node.parentElement
          )
            shown *= Number(getComputedStyle(node).opacity)
          opacity = Math.max(opacity, shown)
        }
        const top = input.getBoundingClientRect().top
        frames.push({
          t,
          opacity,
          save: save.getBoundingClientRect().top - top,
          next: next.getBoundingClientRect().top - top
        })
        requestAnimationFrame(note)
      }
      requestAnimationFrame(note)
    },
    NAME_INPUT,
    TAKEN
  )
  // A few frames at rest, to start from.
  await new Promise(resolve => setTimeout(resolve, 200))
}

/** Waits for the reason to be there, or gone, and at rest. */
async function nameSettled(web: Web, shown: boolean): Promise<void> {
  await web.web.waitFor(
    (said: string, wanted: boolean) =>
      [...document.querySelectorAll('[role="alert"]')].some(
        node => node.textContent === said
      ) === wanted,
    { timeout: 15000 },
    TAKEN,
    shown
  )
  await new Promise(resolve => setTimeout(resolve, 800))
}

/** Every frame `watchName` noted, once the reason has come, or gone. */
async function nameFrames(web: Web, shown: boolean): Promise<NameFrame[]> {
  await nameSettled(web, shown)
  return await evaluate(web, () => {
    const page = window as unknown as {
      nameWatch: { frames: NameFrame[]; on: boolean }
    }
    page.nameWatch.on = false
    return page.nameWatch.frames
  })
}

/**
 * The line eased: at least four frames lie between where it started and where
 * it ended, for its strength and for each thing below it, and none turns back.
 */
function expectNameEased(
  what: string,
  frames: NameFrame[],
  way: 'in' | 'out'
): void {
  const sign = way === 'in' ? 1 : -1
  for (const [key, least] of [
    ['opacity', 0.9],
    ['save', 10],
    ['next', 10]
  ] as const) {
    const values = frames.map(frame => frame[key])
    const [start, end] = [values[0], values[values.length - 1]]
    const slack = key === 'opacity' ? 0.01 : 0.5
    const shown = `${what} ${key}: ${values.map(value => value.toFixed(2)).join(' ')}`
    expect((end - start) * sign, shown).greaterThan(least)
    expect(
      values.filter(
        value => (value - start) * sign > slack && (end - value) * sign > slack
      ).length,
      shown
    ).at.least(4)
    for (let i = 1; i < values.length; i++)
      expect((values[i] - values[i - 1]) * sign, shown).at.least(-slack)
  }
}

/** Has the browser answer the group's next saves with a refusal, until its mocks are cleared. */
async function refuseName(web: Web, kind: string, id: string): Promise<void> {
  await web.m.mockNetwork({
    url: `*/api/v1/groups/${kind}/${id}`,
    method: 'PUT',
    response: {
      status: 409,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'conflict', message: TAKEN })
    }
  })
}

/** Types one more letter in the Name field. */
async function typeOneMore(web: Web): Promise<void> {
  await web.m.inputText({ text: 's' })
}

async function storedName(web: Web, kind: string, id: string): Promise<string> {
  const read = await api(web, 'GET', `/${kind}s/${id}`)
  return read.body.group.name as string
}

const nameTyped = async (web: Web): Promise<string> =>
  await evaluate(
    web,
    (selector: string) =>
      document.querySelector<HTMLInputElement>(selector)!.value,
    NAME_INPUT
  )

/** The reason stands under the field, before Save name, seen without a scroll. */
async function expectUnderField(web: Web, what: string): Promise<void> {
  const seen = await evaluate(
    web,
    (selector: string, said: string) => {
      const input = document.querySelector<HTMLElement>(selector)!
      const scene = input.closest<HTMLElement>('[data-scene-role="top"]')!
      const lines = [...scene.querySelectorAll('[role="alert"]')].filter(
        node => node.textContent === said
      )
      const save = [
        ...scene.querySelectorAll<HTMLElement>('[role="button"]')
      ].find(node => node.textContent === 'Save name')!
      const box = lines[0].getBoundingClientRect()
      const over = document.elementFromPoint(
        box.left + Math.min(20, box.width / 2),
        box.top + box.height / 2
      )
      return {
        lines: lines.length,
        top: box.top,
        bottom: box.bottom,
        input: input.getBoundingClientRect().bottom,
        save: save.getBoundingClientRect().top,
        window: window.innerHeight,
        uncovered: over !== null && lines[0].contains(over)
      }
    },
    NAME_INPUT,
    TAKEN
  )
  const shown = `${what}: ${JSON.stringify(seen)}`
  expect(seen.lines, shown).equals(1)
  expect(seen.top, shown).at.least(seen.input)
  expect(seen.bottom, shown).at.most(seen.save)
  expect(seen.top, shown).at.least(0)
  expect(seen.bottom, shown).at.most(seen.window)
  expect(seen.uncovered, shown).equals(true)
}

/**
 * Refuses the name of one group and follows its reason in, out as a letter is
 * typed, in again, and out as the next save starts, which goes through. It
 * eases each time.
 */
async function refusedName(
  ctx: HarnessContext,
  opened: Opened,
  kind: 'league' | 'team' | 'division',
  pass: string
): Promise<void> {
  const { web, ids } = opened
  const id = { league: ids.leagueA, team: ids.teamA, division: ids.divisionA }[
    kind
  ]
  const at = `${kind} ${pass}`
  await go(
    opened,
    web,
    `/groups/${kind}/${id}/settings`,
    `${kind.toUpperCase()} DETAILS`
  )
  const before = await storedName(web, kind, id)
  const typed = `${kind[0].toUpperCase()}${kind.slice(1)} ${pass.replace(/\W+/g, ' ')}`
  await fill(web, 'Name', typed)
  await refuseName(web, kind, id)
  await watchName(web)
  await tap(web, 'Save name')
  expectNameEased(`${at} refused`, await nameFrames(web, true), 'in')
  await expectUnderField(web, at)
  await ctx.checkpoint(
    `refused-name-${at.replace(/\W+/g, '-')}`,
    {
      expect: [
        { text: literal(TAKEN) },
        { text: 'Retry settings', absent: true }
      ],
      readBack: async () => {
        expect(await nameTyped(web)).equals(typed)
        expect(await storedName(web, kind, id)).equals(before)
      }
    },
    web.m
  )
  if (kind === 'league' && pass === '402')
    await web.m.takeScreenshot(ctx.artifact('refused-name.png'))

  await web.m.tapOn({ css: NAME_INPUT, timeout: 10000 })
  await watchName(web)
  await typeOneMore(web)
  expectNameEased(`${at} typed`, await nameFrames(web, false), 'out')
  const longer = await nameTyped(web)
  expect(longer.length, 'one letter more').equals(typed.length + 1)

  await watchName(web)
  await tap(web, 'Save name')
  expectNameEased(`${at} refused again`, await nameFrames(web, true), 'in')
  await web.m.clearNetworkMocks()
  await watchName(web)
  await tap(web, 'Save name')
  await contains(web, 'Name saved')
  expectNameEased(`${at} saved`, await nameFrames(web, false), 'out')
  expect(await storedName(web, kind, id)).equals(longer)
}

/** Films the team's reason coming and going; nothing is judged from it. */
async function filmRefusedName(
  ctx: HarnessContext,
  opened: Opened
): Promise<void> {
  const { web, ids } = opened
  await go(opened, web, settingsPath(opened), 'TEAM DETAILS')
  await refuseName(web, 'team', ids.teamA)
  await fill(web, 'Name', 'Team on film')
  const film = await recordPage(web, ctx.artifact('refused-name-motion.mp4'))
  try {
    await tap(web, 'Save name')
    await nameSettled(web, true)
    await web.m.tapOn({ css: NAME_INPUT, timeout: 10000 })
    await typeOneMore(web)
    await nameSettled(web, false)
  } catch (error) {
    await film.stopAfterFailure()
    throw error
  }
  await film.stop()
  await web.m.clearNetworkMocks()
}

export default defineHarness({
  id: 'account/settings/team-settings',
  title:
    'A team’s settings save its name, add and manage its people and links, and leave a parent after review',
  kind: 'e2e',
  covers: [
    'src/app/screens/GroupSettingsScreen.tsx',
    'src/app/components/TextField.tsx',
    'src/app/screens/AddPeopleScreen.tsx',
    'src/app/screens/GroupPeoplePage.tsx',
    'src/app/screens/ManagePlayers.tsx',
    'src/app/screens/InviteSpectatorsScreen.tsx',
    'src/app/screens/ParentOrganizations.tsx',
    'src/app/screens/PlaceholderTeamForm.tsx',
    'src/server/routes/manage.ts',
    'src/server/routes/invites.ts',
    'src/server/routes/groups.ts',
    'src/app/screens/GroupScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['settings-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: ['mail-capture'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 12,
  guards: [],
  faults: ['api-garbage', 'wrong-data'],
  manual: false,
  scenarios: {
    'name-and-add-people': async ctx => {
      const opened = await harbor(ctx)
      const { web, world, nonce } = opened
      await go(opened, web, settingsPath(opened), 'TEAM DETAILS')
      await ctx.checkpoint('team-settings-top', {
        expect: [{ text: 'TEAM DETAILS' }]
      })
      await fill(web, 'Name', `Bluebirds Updated ${nonce}`)
      await tap(web, 'Save name')
      await contains(web, 'Name saved')
      // The name saves on its own: the page stays on settings.
      expect(await web.web.url()).includes('/settings')
      await fill(web, 'Name', opened.team)
      await tap(web, 'Save name')
      await near(web, 'Add Person to Team')
      await ctx.checkpoint('team-settings-management', {
        expect: [{ text: 'Add Person to Team' }]
      })
      await tap(web, 'Add Person to Team')
      await contains(web, 'Add People')
      // Add People is a route of its own: a reload stays there.
      await web.m.openLink({ link: await web.web.url() })
      await contains(web, 'Add People')
      await fill(
        web,
        'E-mail addresses',
        `${world.accounts.player.email}, invalid-address`
      )
      await contains(web, 'Invalid addresses: invalid-address')
      await ctx.checkpoint('add-people-invalid', {
        expect: [{ text: '.*Invalid addresses: invalid-address.*' }]
      })
      const parent = ctx.address('settings-new-parent')
      await fill(
        web,
        'E-mail addresses',
        `${world.accounts.player.email}, ${parent}`
      )
      await web.m.scrollUntilVisible({ element: { id: 'add-people-submit' } })
      await web.m.tapOn({ css: '[data-testid="add-people-submit"]' })
      await contains(web, 'TEAM DETAILS')
      await near(web, 'Withdraw invitation')
      await ctx.checkpoint('invitations-waiting', {
        expect: [{ text: `.*${literal(parent)}.*` }],
        readBack: async () => {
          const rows = await sql(
            ctx,
            `select for_email from invites where scope_id = $1 and for_email is not null`,
            [opened.ids.teamA]
          )
          expect(rows.map(row => row.for_email)).includes(parent)
        }
      })
      await tap(web, `Resend invitation to ${parent}`)
      await contains(web, 'Sent again')
    },
    'refused-name': async ctx => {
      const world = await ctx.fixture('settings-league')
      for (const size of [PHONE, { width: 1280, height: 900 }]) {
        const opened = await openSettings(ctx, { size, world })
        const { web } = opened
        const width = String(size.width)
        for (const kind of ['league', 'team', 'division'] as const)
          await refusedName(ctx, opened, kind, width)
        if (size === PHONE) await filmRefusedName(ctx, opened)
        // One browser at a time: they are shared.
        await web.close()
      }
    },
    'manage-players': async ctx => {
      const opened = await harbor(ctx)
      const { web, world, ids } = opened
      await go(opened, web, settingsPath(opened), 'TEAM DETAILS')
      await near(web, 'MANAGE PLAYERS')
      await contains(web, 'Mike Trout')
      await contains(web, 'Ichiro Suzuki')
      await ctx.checkpoint('manage-players', {
        expect: [{ text: 'MANAGE PLAYERS' }],
        readBack: async () => {
          const managed = await api(web, 'GET', `/manage/team/${ids.teamA}`)
          const people = managed.body.people as Array<{
            userId: string
            emails: string[]
            teams: Array<{ id: string; isPlayer: boolean }>
          }>
          const person = (role: string): (typeof people)[number] => {
            const found = people.find(
              row => row.userId === world.accounts[role].userId
            )
            if (found == null) throw new Error(`${role} not managed`)
            return found
          }
          // Every player, the one with no address among them.
          expect(person('coach').emails).lengthOf(0)
          expect(person('player').emails).not.lengthOf(0)
          for (const [role, playing] of [
            ['coach', true],
            ['player', true],
            ['member', false]
          ] as const)
            expect(
              person(role).teams.find(team => team.id === ids.teamA)?.isPlayer,
              role
            ).equals(playing)
        }
      })
      await tap(web, 'Remove Mike Trout')
      await contains(web, `Remove Mike Trout from ${opened.team}?`)
      await ctx.checkpoint('remove-player-modal', {
        expect: [
          { text: `.*${literal(`Remove Mike Trout from ${opened.team}?`)}.*` }
        ]
      })
      await tap(web, 'Cancel')
      await tap(web, 'Remove Mike Trout')
      await web.m.tapOn({
        css: '[aria-modal="true"] [data-testid="settings-pill-button"]',
        timeout: 10000
      })
      await contains(web, `Mike Trout was removed from ${opened.team}`)
    },
    'spectator-invite-links': async ctx => {
      const opened = await harbor(ctx)
      const { web, ids } = opened
      const invites = `/groups/team/${ids.teamA}/settings/invites`
      await go(opened, web, invites, 'Invite Spectators')
      await tap(web, 'Create invite link')
      await fill(web, 'Label', 'Families')
      await tap(web, 'Create')
      await contains(web, 'Families')
      await sql(
        ctx,
        `update invites set uses = 13 where scope_id = $1 and label = 'Families'`,
        [ids.teamA]
      )
      await go(opened, web, settingsPath(opened), 'TEAM DETAILS')
      await go(opened, web, invites, 'Used 13 times')
      await ctx.checkpoint('invite-spectators', {
        expect: [{ text: '.*Used 13 times.*' }]
      })
      await tap(web, 'Disable invite link Families')
      await tap(web, 'Confirm disable')
      await gone(web, 'Used 13 times')
    },
    'leave-parent-league': async ctx => {
      const opened = await harbor(ctx)
      const { web, ids } = opened
      await go(opened, web, settingsPath(opened), 'TEAM DETAILS')
      expect(
        await evaluate(web, () => {
          const copy = document.body.textContent
          return copy === null
            ? false
            : copy.indexOf('DIVISION PARTICIPATION') <
                copy.indexOf('PARENT ORGANIZATIONS')
        })
      ).equals(true)
      await near(web, `Leave ${opened.league}`)
      await ctx.checkpoint('team-settings-bottom', {
        expect: [{ text: literal(`Leave ${opened.league}`) }]
      })
      await tap(web, `Leave ${opened.league}`)
      await contains(web, `will no longer manage ${opened.team}`)
      await ctx.checkpoint('leave-parent-modal', {
        expect: [
          { text: `.*${literal(`will no longer manage ${opened.team}`)}.*` }
        ]
      })
      await tap(web, 'Cancel')
      await tap(web, `Leave ${opened.league}`)
      await web.m.tapOn({
        css: '[aria-label="Review relationship changes"] [data-testid="settings-pill-button"]',
        timeout: 10000
      })
      await web.web.waitFor(
        (label: string) =>
          document.querySelector(`[aria-label="${label}"]`) == null,
        { timeout: 15000 },
        `Leave ${opened.league}`
      )
      await go(
        opened,
        web,
        `/groups/division/${ids.divisionA}/settings`,
        'DIVISION DETAILS'
      )
      expect(await labelled(web, 'Toronto, Ontario, Canada')).equals(false)
      await ctx.checkpoint('division-settings-details', {
        expect: [{ text: 'DIVISION DETAILS' }]
      })
      await go(
        opened,
        web,
        `/groups/league/${ids.leagueA}/settings`,
        'LEAGUE DETAILS'
      )
      await ctx.checkpoint('league-settings-top', {
        expect: [{ text: 'LEAGUE DETAILS' }]
      })
    },
    'placeholder-teams': async ctx => {
      const opened = await harbor(ctx)
      const { web, ids } = opened
      for (const [kind, id, title] of [
        ['division', ids.divisionA, opened.division],
        ['league', ids.leagueA, opened.league]
      ] as const) {
        await go(opened, web, `/groups/${kind}/${id}?tab=teams`, title)
        await near(web, 'Create team')
        await tap(web, 'Create team')
        await tap(web, 'Placeholder team')
        await contains(web, 'Create Placeholder Team')
        await fill(
          web,
          'Team name',
          `${kind === 'division' ? 'Division' : 'League'} Placeholder ${opened.nonce}`
        )
        await tap(web, 'Continue')
        await contains(web, 'Choose this team')
        // The placeholder starts from its group's city.
        expect(await labelled(web, 'Toronto, Ontario, Canada')).equals(true)
        await ctx.checkpoint(`placeholder-${kind}-location`, {
          expect: [{ text: '.*Choose this team.*' }]
        })
        await tap(web, 'Previous step')
        await tap(web, 'Cancel')
      }
    },
    'unknown-invite-link': async ctx => {
      const opened = await openSettings(ctx)
      await go(
        opened,
        opened.web,
        '/i/unknown-placeholder',
        'Invalid invite link'
      )
      await ctx.checkpoint('unknown-invitation', {
        expect: [{ text: '.*Invalid invite link.*' }]
      })
    }
  }
})
