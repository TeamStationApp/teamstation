import { expect } from 'chai'

import { isWaitTimeout } from '../../../core/masonPage'
import { eventually } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type StackControl,
  type WebSession
} from '../../../core/spec'
import { exists, waitForCss, type Web } from '../../../core/webReads'
import {
  type HeroWindow,
  originOf,
  shownText,
  waitForText,
  windowAs
} from '../../../rigs/app-shell/gameHero'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  installRequestWatch,
  openLines,
  requestsNow
} from '../../../rigs/requestWatch'
import { takesTap } from '../../../rigs/schedule/gameScene'

/** A phone-sized browser window. */
const WINDOW: HeroWindow = {
  name: 'phone',
  size: { width: 390, height: 844 },
  touch: false
}

function controlOf(ctx: HarnessContext, what: string): StackControl {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError(`this stack has no control routes to ${what}`)
  return control
}

/** The administrator's window, signed in, and a way to open a page in it. */
async function adminWindow(
  ctx: HarnessContext,
  emulation: { timeZone?: string } = {}
): Promise<{
  session: WebSession
  ids: Record<string, string>
  open: (path: string, expected: string) => Promise<void>
}> {
  const world = await ctx.fixture('ui-tweaks')
  const session = await windowAs(ctx, 'admin', WINDOW, emulation)
  return {
    session,
    ids: world.ids,
    open: async (path, expected) => {
      await session.m.openLink({ link: `${originOf(ctx)}${path}` })
      await contains(session, expected)
    }
  }
}

/** `selector` inside the scene on top, where a covered scene keeps a copy. */
async function topScene(
  session: WebSession,
  selector: string
): Promise<string> {
  const top = `[data-scene-role="top"] ${selector}`
  await waitForCss(session, `${top}, ${selector}`, { timeout: 10000 })
  return (await exists(session, top)) ? top : selector
}

/**
 * Waits up to the legacy check's 30 s for `text` on the page; on a miss the
 * error carries what the page did show, as the legacy `contains` logged it.
 */
async function contains(web: Web, text: string): Promise<void> {
  try {
    await waitForText(web, text, 30000)
  } catch (error) {
    // Only text that never came on a page that answers is a failed check.
    if (!isWaitTimeout(error) || error.lastError !== undefined) throw error
    const shown = await shownText(web).catch(() => '(unreadable)')
    expect.fail(
      `The page never showed ${JSON.stringify(text)}: ${String(error)}\n--- page text ---\n${shown.slice(0, 4000)}`
    )
  }
}

/**
 * Follows the open page's writes from now until its next load, and gives a
 * wait for none to be on its way for a moment. The coach's saves are queued
 * behind the screen, which asks before the page unloads while one is out,
 * so the coach is opened again only once they have all been answered.
 */
async function followWrites(session: WebSession): Promise<() => Promise<void>> {
  await session.web.evaluate(installRequestWatch)
  return async () => {
    let writes = -1
    let changed = Date.now()
    await eventually(async () => {
      const now = await requestsNow(session.web)
      const out = openLines(now, true)
      if (out.length > 0 || now.writes !== writes) changed = Date.now()
      writes = now.writes
      expect(now.unseen, 'requests the watch missed').deep.equals([])
      expect(out, 'writes still on their way').deep.equals([])
      expect(Date.now() - changed, 'ms since the last write').at.least(1000)
    }, 30000)
  }
}

/** Types `value` into the field labelled `label`, in the scene on top. */
async function fill(
  session: WebSession,
  label: string,
  value: string
): Promise<void> {
  const bare = `[aria-label="${label}"]:is(input, textarea)`
  const top = `[data-scene-role="top"] ${bare}`
  // A covered screen keeps its fields with pointer-events off; the top
  // scene's is the one a tap reaches.
  await waitForCss(session, `${top}, ${bare}`, { timeout: 10000 })
  const selector = (await exists(session, top)) ? top : bare
  await session.m.tapOn({ css: selector, timeout: 10000 })
  await session.m.inputText({ text: value, css: selector })
  await eventually(async () => {
    expect(
      await session.web.evaluate(
        (css: string) => document.querySelector<HTMLInputElement>(css)!.value,
        selector
      )
    ).equals(value)
  })
}

/** The Wolves' Add Game button's box in the window. */
async function addGameBox(
  web: Web
): Promise<{ top: number; bottom: number; width: number }> {
  return await web.web.evaluate(() => {
    const box = document
      .querySelector('[data-testid="add-game-button"]')!
      .getBoundingClientRect()
    return { top: box.top, bottom: box.bottom, width: box.width }
  })
}

/** Scrolls until the Wolves' Add Game button sits in the window. */
async function addGameInView(session: WebSession): Promise<void> {
  await session.m.scrollUntilVisible({
    element: { text: 'Add Game' },
    direction: 'DOWN'
  })
  for (let attempt = 0; attempt < 8; attempt++) {
    const { top } = await addGameBox(session)
    if (top > 100 && top < 700) return
    await session.m.scroll({ direction: 'DOWN' })
  }
}

/** The Wolves' members named `first` `last`, and whether each can sign in. */
async function rosterRows(
  control: StackControl,
  team: string,
  first: string,
  last: string
): Promise<Array<Record<string, unknown>>> {
  return (
    await control.sql(
      `SELECT u.login_enabled FROM users u
       JOIN memberships m ON m.user_id = u.id
       WHERE m.team_id = $1 AND u.first_name = $2 AND u.last_name = $3`,
      [team, first, last]
    )
  ).rows
}

export default defineHarness({
  id: 'app-shell/settings/cards',
  title:
    'Group settings and relationship cards read right, an event takes a city’s time zone, and a coach’s created players stay',
  kind: 'e2e',
  covers: [
    'src/app/components/ActionRow.tsx',
    'src/app/components/AddEventCard.tsx',
    'src/app/components/EventScheduleFields.tsx',
    'src/app/screens/GroupSettingsScreen.tsx',
    'src/app/screens/LeaguePage.tsx',
    'src/app/screens/DivisionScreen.tsx',
    'src/app/screens/CoachGameScreen.tsx',
    'src/server/teams/addPlayers.ts'
  ],
  stack: 'isolated',
  fixtures: ['ui-tweaks'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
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
  sendsNoMail: true,
  scenarios: {
    'member-cards': async ctx => {
      const { session, ids, open } = await adminWindow(ctx)
      try {
        for (const [name, path, expected] of [
          ['member-staff', `/teams/${ids.wolves}?tab=team`, 'ADMINS'],
          // A league's divisions, each a relationship row, have a tab of their own.
          [
            'relationship-cards',
            `/groups/league/${ids.league}?tab=divisions`,
            'Winter Weekends'
          ],
          [
            'division-teams-card',
            `/divisions/${ids.division}?tab=teams`,
            'Orchard Owls'
          ],
          [
            'manage-players-card',
            `/groups/team/${ids.wolves}/settings`,
            'MANAGE PLAYERS'
          ],
          [
            'division-label',
            `/groups/division/${ids.division}/settings`,
            'Winter Weekends'
          ],
          ['team-add-game', `/teams/${ids.wolves}?tab=schedule`, 'Add Game']
        ]) {
          await open(path, expected)
          if (name === 'manage-players-card')
            await session.m.scrollUntilVisible({
              element: { text: expected },
              direction: 'DOWN'
            })
          if (name === 'team-add-game') await addGameInView(session)
          await ctx.checkpoint(name, {
            readBack: async () => {
              if (name === 'team-add-game')
                expect((await addGameBox(session)).bottom).lessThan(760)
              if (name !== 'relationship-cards') return
              // Each divider is 80% of its action row's height.
              const ratios = await session.web.evaluate(() =>
                Array.from(
                  document.querySelectorAll(
                    '[data-testid="relationship-action-divider"]'
                  )
                ).map(node => {
                  const row = node.closest(
                    '[data-testid="relationship-action-row"]'
                  )!
                  return (
                    node.getBoundingClientRect().height /
                    row.getBoundingClientRect().height
                  )
                })
              )
              expect(ratios.length).greaterThan(0)
              for (const ratio of ratios) expect(ratio).closeTo(0.8, 0.02)
            }
          })
        }
        const { width } = await addGameBox(session)
        expect(width, 'Add Game is a button, not a card').lessThan(250)
      } finally {
        await session.close()
      }
    },
    'timezone-city': async ctx => {
      const control = controlOf(ctx, 'script a place')
      const { session, ids, open } = await adminWindow(ctx)
      try {
        // The stack's places stand-in finds Springfield, Illinois, for this
        // query, and its time zone answer is Chicago's.
        await control.call('PUT', 'places', {
          query: 'Springfield',
          answer: {
            id: 'e2e-springfield-il',
            displayName: { text: 'Springfield' },
            formattedAddress: 'Springfield, IL, USA',
            location: { latitude: 39.8, longitude: -89.6 },
            addressComponents: [
              { longText: 'Springfield', types: ['locality'] },
              {
                longText: 'Illinois',
                types: ['administrative_area_level_1']
              },
              { longText: 'United States', types: ['country'] }
            ]
          }
        })
        await open(`/teams/${ids.wolves}?tab=schedule`, 'Add Game')
        await addGameInView(session)
        await session.m.tapOn({ css: '[data-testid="add-game-button"]' })
        await waitForText(session, 'TIME ZONE')
        // On a phone-sized window the field can sit under the floating tab
        // bar (or the form can still be sliding in): bring it to the middle
        // and let it settle before the tap, as the game form's own check does.
        const zone = await topScene(
          session,
          '[data-testid="event-schedule-timezone"]'
        )
        await session.m.evalBrowserScript({
          script: `const field = document.querySelector(${scriptLiteral(zone)})
            if (field != null) field.scrollIntoView({ block: 'center' })
            return field != null`
        })
        await session.m.waitForAnimationToEnd()
        await session.m.tapOn({ css: zone })
        await fill(session, 'Find time zone', 'Springfield')
        await waitForText(session, 'Illinois, United States')
        await ctx.checkpoint('timezone-city', {
          expect: [{ text: 'Use city Springfield, Illinois, United States' }]
        })
        await takesTap(session, '[aria-label^="Use city Springfield, "]')
        await session.m.tapOn({
          text: 'Use city Springfield, Illinois, United States',
          role: 'button'
        })
        await waitForText(session, 'America/Chicago')
        await ctx.checkpoint('timezone-chosen', {
          expect: [{ text: 'America/Chicago' }]
        })
      } finally {
        await control.call('PUT', 'places', null).catch(() => undefined)
        await session.close()
      }
    },
    'coach-roster': async ctx => {
      const control = controlOf(ctx, 'read the roster back')
      // It reads no date.
      const { session, ids, open } = await adminWindow(ctx, {
        timeZone: undefined
      })
      const { m } = session
      const coach = `/games/${ids.scheduledGame}/coach/${ids.wolves}`
      const members = async (): Promise<number> =>
        Number(
          (
            await control.sql(
              'SELECT count(*) AS n FROM memberships WHERE team_id = $1',
              [ids.wolves]
            )
          ).rows[0].n
        )
      try {
        // The coach opens on the box score; Create Player is the Roster tab's.
        await open(coach, 'Roster')
        const settled = await followWrites(session)
        await m.tapOn({ text: 'Roster', role: 'tab' })
        await contains(session, 'Create Player')
        const before = await members()
        await m.tapOn({ text: 'Create Player', role: 'button' })
        await contains(session, 'Create Placeholder Player')
        await m.tapOn({ text: 'Create Placeholder Player', role: 'button' })
        await contains(session, 'Select number of players to create.')
        await m.tapOn({ text: 'Create', role: 'button' })
        await ctx.checkpoint('no-placeholders', {
          readBack: async () => {
            expect(await members(), 'no number chosen, nobody made').equals(
              before
            )
          }
        })
        // The first save takes an unseen lineup; the second extends a saved one.
        for (const [first, last] of [
          ['Mookie', 'Betts'],
          ['Mike', 'Trout']
        ]) {
          // Creating closes the sheet: the roster's row opens it again. After
          // a save the editor remounts as the saved game comes back, and a tap
          // in that moment opens nothing, so it is tapped again.
          for (let tries = 0; ; tries++) {
            await m.tapOn({
              css: '[data-testid="Edit roster players"] [aria-label="Create Player"]'
            })
            const opened = await waitForCss(
              session,
              '[aria-label="First Name"]',
              { timeout: 5000 }
            ).then(
              () => true,
              (error: unknown) => {
                if (!isWaitTimeout(error) || error.lastError !== undefined)
                  throw error
                return false
              }
            )
            if (opened) break
            if (tries === 1) throw new Error('Create Player opened no sheet')
          }
          await fill(session, 'First Name', first)
          await fill(session, 'Last Name', last)
          await m.tapOn({ css: '[role="dialog"] [aria-label="Create Player"]' })
          await session.web.waitFor(
            () => document.querySelector('[aria-label="First Name"]') === null
          )
          await eventually(async () => {
            const rows = await rosterRows(control, ids.wolves, first, last)
            expect(rows, `${first} ${last} on the roster`).length(1)
            expect(rows[0].login_enabled, 'a player who cannot sign in').equals(
              false
            )
          })
          await m.tapOn({ text: 'Save Rosters', role: 'button' })
          await session.web.waitFor(
            () => {
              const button = document.querySelector(
                '[aria-label="Save Rosters"]'
              )
              return (
                button !== null &&
                button.getAttribute('aria-disabled') === 'true'
              )
            },
            { timeout: 30000 }
          )
          await contains(session, first)
        }
        await settled()
        await open(coach, 'Roster')
        await m.tapOn({ text: 'Roster', role: 'tab' })
        await contains(session, 'Mookie')
        await contains(session, 'Mike')
        await open(`/teams/${ids.wolves}?tab=team`, 'Mookie')
        await ctx.checkpoint('roster-persistence', {
          expect: [{ text: 'Mookie.*' }],
          readBack: async () => {
            for (const [first, last] of [
              ['Mookie', 'Betts'],
              ['Mike', 'Trout']
            ])
              expect(await rosterRows(control, ids.wolves, first, last)).length(
                1
              )
          }
        })
      } finally {
        await session.close()
      }
    }
  }
})
