import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { WEB_HOST } from '../../../../src/common/primaryUrl'
import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { expression } from '../../../core/webReads'
import {
  answerNext,
  judged,
  motionPass,
  release,
  scriptRequests,
  textBox
} from '../../../rigs/app-shell/stateMotion'
import {
  answer,
  apiAs,
  CREATION_CLOCK,
  type CreationPage,
  openPage,
  rows,
  STAND_IN_CITY
} from '../../../rigs/people/creationWeb'
import { PHOTO_INPUT, solidPng } from '../../../rigs/schedule/schedulerSteps'

/**
 * Every state change of the creation and settings surfaces moves: each is
 * made inside a motion check, with motion and again with Reduce Motion.
 * Where a read or a save must wait or fail, a script in the page answers it.
 * The people are the `league-pair` world's.
 */

const WORLD = 'league-pair'

const PINNED = { clock: CREATION_CLOCK, timeZone: 'America/Los_Angeles' }

/** A division made in a league: its steps, dialog, lines and refused save. */
async function createFlow(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const league = world.ids.leagueA
  for (const reduced of [false, true]) {
    const name = `Demo Motion ${reduced ? 'Still' : 'Moving'} ${world.nonce}`
    const page = await openPage(ctx, 'leagueAdmin', {
      ...PINNED,
      reducedMotion: reduced
    })
    const { moves, done } = motionPass(ctx, page.web, reduced)
    try {
      // The league's details wait, then fail.
      await scriptRequests(page.web, [
        {
          method: 'GET',
          path: `/leagues/${league}$`,
          hold: true,
          status: 500
        }
      ])
      await page.go(`/create/division?parentKind=league&parentId=${league}`)
      await page.text('Loading parent details…')
      await moves('create-loading', async () => {
        await release(page.web)
      })
      await page.text('Retry parent details')
      await moves('create-retry', async () => {
        await page.press('Retry parent details')
      })
      await page.textGone('Retry parent details')
      await page.fill('Division name', name)
      await moves('create-steps', async () => {
        await page.press('Continue')
      })
      // The Dates row's name reads its new dates; its value cross-fades.
      await moves(
        'create-preset',
        async () => {
          await page.press('Fall 2026', 'radio')
        },
        [/^Dates: /]
      )
      await moves('create-dates-open', async () => {
        await page.press('Dates: Sep 1, 2026 – Nov 30, 2026')
      })
      await moves('create-dates-close', async () => {
        await page.press('Cancel')
      })
      await answerNext(page.web, {
        method: 'POST',
        path: '/divisions$',
        status: 500
      })
      // The button gives its words up to its own spinner while it saves.
      await moves(
        'create-error',
        async () => {
          await page.press('Create Division')
        },
        ['Create Division']
      )
      await page.present('[role="alert"]')
      await moves('create-previous', async () => {
        await page.press('Previous step')
      })
      expect(
        await page.web.web.evaluate(
          () => document.querySelectorAll('[role="alert"]').length
        ),
        'the refused save’s line went'
      ).equals(0)
      await page.press('Continue')
      await page.press('Create Division')
      await page.present('[aria-label="Division settings"]')
      const [made] = await rows(
        ctx,
        'SELECT starts_on::text AS first, ends_on::text AS last FROM divisions WHERE name = $1',
        [name]
      )
      expect(made).deep.equals({ first: '2026-09-01', last: '2026-11-30' })
      done()
    } finally {
      await page.close()
    }
  }
}

/**
 * A team made from Home by an administrator of two leagues: its location
 * sheet, its photo or initials, and the divisions a league rules out.
 */
async function createTeam(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const other = `Demo Other League ${world.nonce}`
  const api = await apiAs(ctx, world.accounts.leagueAdmin)
  await answer(
    await api('POST', '/leagues', {
      idempotencyKey: `other-${world.nonce}`,
      name: other,
      locality: {
        city: STAND_IN_CITY.city,
        region: 'Illinois',
        country: 'US',
        placeId: null,
        timezone: 'America/Chicago'
      }
    }),
    201,
    'Creating the other league'
  )
  const photos = [
    ctx.artifact('photo-blue.png'),
    ctx.artifact('photo-green.png'),
    ctx.artifact('notes.txt')
  ]
  writeFileSync(photos[0], solidPng(96, 96, [21, 101, 192]))
  writeFileSync(photos[1], solidPng(96, 96, [46, 125, 50]))
  writeFileSync(photos[2], 'Not a photo')
  for (const reduced of [false, true]) {
    const name = `Demo Motion ${reduced ? 'Owls' : 'Hawks'} ${world.nonce}`
    const page = await openPage(ctx, 'leagueAdmin', {
      ...PINNED,
      reducedMotion: reduced
    })
    const { m } = page
    const { moves, done } = motionPass(ctx, page.web, reduced)
    const pick = async (photo: string): Promise<void> => {
      await page.press('Add Photo')
      await m.uploadFile({ css: PHOTO_INPUT, path: photo, timeout: 15000 })
    }
    try {
      await page.go('/create/team')
      await page.fill('Team name', name)
      await moves('create-team-step', async () => {
        await page.press('Continue')
      })
      const openLocation = async (): Promise<void> => {
        await m.tapOn({ text: 'Location not set' })
      }
      await moves('create-location-open', openLocation)
      await moves('create-location-cancel', async () => {
        await page.press('Cancel')
      })
      await openLocation()
      await page.fill('City', STAND_IN_CITY.query)
      await page.press(`Choose ${STAND_IN_CITY.choice}`)
      // The row takes its city while the sheet still covers it.
      await moves(
        'create-location',
        async () => {
          await page.press('Save')
        },
        [
          /^Location not set/,
          'Add a city',
          /^Springfield, Illinois/,
          'United States',
          // Save's words give way to its spinner as it saves, and fade back.
          'Save'
        ]
      )
      await page.text(STAND_IN_CITY.city)
      await page.press('Continue')
      await page.text('Add Photo')

      await moves('create-photo-first', async () => {
        await pick(photos[0])
      })
      await page.present('[aria-label="Your selected photo"]')
      await moves('create-photo-second', async () => {
        await pick(photos[1])
      })
      await moves('create-photo-error', async () => {
        await pick(photos[2])
      })
      await page.present('[role="alert"]')
      await moves('create-photo', async () => {
        await page.press('Use initials')
      })
      await page.text('Initials selected.')
      await page.press('Continue')
      await page.text('Add Team to Division or League')
      await moves('create-parents', async () => {
        await page.press(other, 'radio')
      })
      await page.text('In a different league from your other choices')
      await moves('create-parents-back', async () => {
        await page.press(other, 'radio')
      })
      await page.textGone('In a different league from your other choices')
      await page.press('Create Team')
      await page.text(name)
      expect(
        await rows(ctx, 'SELECT 1 FROM teams WHERE name = $1', [name])
      ).length(1)
      done()
    } finally {
      await page.close()
    }
  }
}

/** A season of the world's first league, which has none: its id. */
async function madeSeason(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<string> {
  const api = await apiAs(ctx, world.accounts.leagueAdmin)
  const { id } = await answer<{ id: string }>(
    await api('POST', '/seasons', {
      idempotencyKey: `season-${world.nonce}`,
      leagueId: world.ids.leagueA,
      name: `Demo Season ${world.nonce}`,
      startsOn: '2027-03-01',
      endsOn: '2027-05-31',
      timezone: 'UTC'
    }),
    201,
    'Creating the season'
  )
  return id
}

/**
 * Season settings: a refused read and its Retry, refused dates on a line
 * under their row, a refused name in the page's alert, and the saved line.
 */
async function seasonSettings(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const id = await madeSeason(ctx, world)
  const refused = 'Refused by the test'
  const note =
    'Its divisions take these dates, unless one overrides them. Editing them does not move scheduled games.'
  const seasons = ['Fall 2027', 'Summer 2027']
  for (const reduced of [false, true]) {
    const page = await openPage(ctx, 'leagueAdmin', {
      ...PINNED,
      reducedMotion: reduced
    })
    const { m, web } = page
    const { moves, done } = motionPass(ctx, web, reduced)
    const refuse = async (): Promise<void> => {
      await answerNext(web, {
        method: 'PUT',
        path: `/seasons/${id}$`,
        status: 500
      })
    }
    const pick = async (): Promise<void> => {
      await m.tapOn({ css: '[role="button"][aria-label^="Time frame: "]' })
      await page.present('[aria-label="Year 2027"]')
      await m.tapOn({ css: `[aria-label="${seasons[reduced ? 1 : 0]}"]` })
      await m.waitForAnimationToEnd()
    }
    try {
      await scriptRequests(web, [
        { method: 'GET', path: `/seasons/${id}$`, hold: true, status: 500 }
      ])
      await page.go(`/seasons/${id}/settings`)
      await page.text('Loading…')
      await moves('season-settings-refused', async () => {
        await release(web)
      })
      await page.text('Retry season')
      await moves('season-settings-retry', async () => {
        await page.press('Retry season')
      })
      await page.present('[role="button"][aria-label^="Time frame: "]')
      if (!reduced) await m.takeScreenshot(ctx.artifact('season-settings.png'))
      const title = await textBox(web, 'Time frame')
      const noted = await textBox(web, note)

      await pick()
      await refuse()
      await moves('season-settings-error', async () => {
        await page.press('Use this range')
      })
      await page.text(refused)
      await m.waitForAnimationToEnd()
      if (!reduced)
        await m.takeScreenshot(ctx.artifact('season-settings-error.png'))
      const line = await textBox(web, refused)
      const under = await textBox(web, note)
      await pick()
      // The row's name, which is only read out, changes with its dates. The
      // refusal collapses as the save starts and the saved line grows in once
      // it lands, so what is below goes up, then down.
      await moves(
        'season-settings-saved',
        async () => {
          await page.press('Use this range')
        },
        [/^Time frame: /, 'Delete season']
      )
      await page.text('Dates saved')
      await page.textGone(refused)

      const name = `Demo Renamed ${reduced ? 'Still' : 'Moving'} ${world.nonce}`
      await page.fill('Season name', name)
      await refuse()
      await moves('season-settings-alert', async () => {
        await page.press('Save name')
      })
      await page.text(refused)
      await moves('season-settings-alert-gone', async () => {
        await page.press('Save name')
      })
      await page.text('Name saved')
      await page.textGone(refused)

      expect(Math.abs(noted.left - title.left), 'the note').lessThan(1.5)
      expect(Math.abs(line.left - title.left), 'the line').lessThan(1.5)
      expect(line.top - under.bottom, 'under the row').within(12, 20)
      const [stored] = await rows(
        ctx,
        'SELECT name, starts_on::text AS first FROM seasons WHERE id = $1',
        [id]
      )
      expect(stored).deep.equals({
        name,
        first: reduced ? '2027-06-01' : '2027-09-01'
      })
      done()
    } finally {
      await page.close()
    }
  }
}

/** Brings what `css` names to the middle of its screen, clear of its bars. */
async function centre(page: CreationPage, css: string): Promise<void> {
  await page.present(css)
  await page.web.web.evaluate((wanted: string) => {
    const node = document.querySelector(wanted)
    if (node !== null) node.scrollIntoView({ block: 'center' })
  }, css)
  await page.m.waitForAnimationToEnd()
}

const REFUSED = 'Refused by the test'

/**
 * The Umpire Management card: its rows' words fade as management flips, both
 * ways, and a refused save's line comes and goes, moving what is below.
 */
async function umpireCard(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const league = world.ids.leagueA
  for (const reduced of [false, true]) {
    const page = await openPage(ctx, 'leagueAdmin', {
      ...PINNED,
      reducedMotion: reduced
    })
    const { moves, done } = motionPass(ctx, page.web, reduced)
    const saves = `/leagues/${league}/umpire-settings$`
    try {
      await scriptRequests(page.web)
      await page.go(`/leagues/${league}/manage`)
      await centre(page, '[aria-label="Enable umpire management"]')
      await moves('umpire-on', async () => {
        await page.press('Enable umpire management', 'switch')
      })
      await page.present(
        '[aria-label="Manage Umpire Types"]:not([aria-disabled="true"])'
      )
      await centre(page, '[aria-label="Enable Team Credits"]')
      await answerNext(page.web, { method: 'PUT', path: saves, status: 500 })
      await moves('umpire-error', async () => {
        await page.press('Enable Team Credits', 'switch')
      })
      await page.text(REFUSED)
      await moves('umpire-error-gone', async () => {
        await page.press('Enable Team Credits', 'switch')
      })
      await page.textGone(REFUSED)
      await centre(page, '[aria-label="Enable umpire management"]')
      await moves('umpire-off', async () => {
        await page.press('Enable umpire management', 'switch')
      })
      await page.present(
        '[aria-label="Manage Umpire Types"][aria-disabled="true"]'
      )
      done()
    } finally {
      await page.close()
    }
  }
}

/**
 * The Auto-Scheduler's constraint switch: a slow save takes no second press,
 * and its refusal puts the switch back and brings a line, gone by the next.
 */
async function schedulerConstraint(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  // Without a season the Auto-Scheduler shows none of its steps.
  await madeSeason(ctx, world)
  const league = world.ids.leagueA
  const label = 'Avoid manager/head coach double bookings'
  for (const reduced of [false, true]) {
    const page = await openPage(ctx, 'leagueAdmin', {
      ...PINNED,
      reducedMotion: reduced
    })
    const { web } = page
    const { moves, done } = motionPass(ctx, web, reduced)
    const checked = async (): Promise<string | null> =>
      await web.web.evaluate((named: string) => {
        const row = document.querySelector(`[aria-label="${named}"]`)
        return row === null ? null : row.getAttribute('aria-checked')
      }, label)
    try {
      await scriptRequests(web)
      await page.go(`/groups/league/${league}/scheduler`)
      await page.present(`[aria-label="${label}"]`)
      await page.m.waitForAnimationToEnd()
      const was = await checked()
      await answerNext(web, {
        method: 'PUT',
        path: `/leagues/${league}/schedule-setup$`,
        hold: true,
        status: 500
      })
      await page.press(label, 'switch')
      await page.present(`[aria-label="${label}"][aria-disabled="true"]`)
      expect(await checked(), 'the switch goes at once').not.equals(was)
      // A second press while that save is out sends nothing.
      await web.web.evaluate((named: string) => {
        const row = document.querySelector<HTMLElement>(
          `[aria-label="${named}"]`
        )
        if (row !== null) row.click()
      }, label)
      expect(await expression(web, 'window.__held.length')).equals(1)
      await web.web.evaluate(() => {
        window.scrollTo(0, 0)
      })
      await moves('scheduler-error', async () => {
        await release(web)
      })
      await page.text(REFUSED)
      expect(await checked(), 'the switch goes back').equals(was)
      // In sight before the check begins: the press would scroll it there.
      await web.web.evaluate((named: string) => {
        const row = document.querySelector(`[aria-label="${named}"]`)
        if (row !== null) row.scrollIntoView({ block: 'center' })
      }, label)
      await page.m.waitForAnimationToEnd()
      await moves('scheduler-error-gone', async () => {
        await page.press(label, 'switch')
      })
      await page.textGone(REFUSED)
      done()
    } finally {
      await page.close()
    }
  }
}

/** Node administration: account emails refused, and the Jev key's changes. */
async function nodeAdmin(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const field = 'input[aria-label="Jev API key"]'
  for (const reduced of [false, true]) {
    const page = await openPage(ctx, 'siteAdmin', {
      ...PINNED,
      reducedMotion: reduced
    })
    const { web } = page
    const { moves, done } = motionPass(ctx, web, reduced)
    try {
      await scriptRequests(web)
      await page.go('/node')
      await page.present('[aria-label="Find an account"]')
      await centre(page, '[aria-label="Find an account"]')
      await answerNext(web, { method: 'PUT', path: '/node/mail$', status: 500 })
      // The switch stands far above the line its refusal brings.
      const mail = async (): Promise<void> => {
        await web.web.evaluate(() => {
          const row = document.querySelector<HTMLElement>(
            '[aria-label="Account emails"]'
          )
          if (row !== null) row.click()
        })
      }
      await moves('node-mail-error', mail)
      await page.text(REFUSED)
      await moves('node-mail-error-gone', mail)
      await page.textGone(REFUSED)

      await centre(page, field)
      await page.fill('Jev API key', `e2e-jev-${world.nonce}`)
      await answerNext(web, {
        method: 'PUT',
        path: '/node/jev-key$',
        status: 500
      })
      // The button gives its words up to its own spinner while it saves.
      await moves(
        'node-jev-error',
        async () => {
          await page.press('Set')
        },
        ['Set']
      )
      await page.text(REFUSED)
      await moves(
        'node-jev-set',
        async () => {
          await page.press('Set')
        },
        ['Set', 'Jev API key']
      )
      await page.text('A key is set.')
      await moves('node-jev-remove', async () => {
        await page.press('Remove')
      })
      await page.text('No key is set.')
      done()
    } finally {
      await page.close()
    }
  }
}

/** SafeSport's question leaves by either answer; a refused save says so. */
async function safesport(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const league = world.ids.leagueA
  const label = 'SafeSport Local Affiliated Organization'
  const row = `[aria-label="${label}"]`
  const sheet = '[data-testid="safesport-confirm"]'
  for (const reduced of [false, true]) {
    const page = await openPage(ctx, 'leagueAdmin', {
      ...PINNED,
      reducedMotion: reduced
    })
    const { web } = page
    const { moves, done } = motionPass(ctx, web, reduced)
    const flip = async (): Promise<void> => {
      await page.m.tapOn({ css: row })
    }
    try {
      await scriptRequests(web)
      await page.go(`/leagues/${league}/manage`)
      await centre(page, row)
      await moves('safesport-open', flip)
      await page.present(sheet)
      await moves('safesport-cancel', async () => {
        await page.m.tapOn({ id: 'safesport-confirm-cancel' })
      })
      await page.gone(sheet)
      await flip()
      await page.present(sheet)
      await page.m.waitForAnimationToEnd()
      await moves('safesport-on', async () => {
        await page.m.tapOn({ id: 'safesport-confirm-ok' })
      })
      await page.gone(sheet)
      await page.present(`${row}[aria-checked="true"], ${row}:checked`)
      const saves = `/manage/league/${league}/safesport$`
      await answerNext(web, { method: 'PUT', path: saves, status: 500 })
      await moves('safesport-error', flip)
      await page.text('That didn’t save.')
      await moves('safesport-error-gone', flip)
      await page.textGone('That didn’t save.')
      done()
    } finally {
      await page.close()
    }
  }
}

/** The team page's Videos tab, which stands behind the sheet as it leaves. */
const BEHIND_THE_SHEET = [
  'pinnedSpacer',
  'teamTabContent',
  'GAME VIDEO LIBRARY',
  'settings-pill-count',
  '0 with video',
  'No game has a video attached yet.',
  'Loading'
]

/**
 * The age sheet: an answer that did not save, its steps, the line under the
 * fields, an answer under 13 that turns it into the notice, and its closing.
 * Each pass asks a parent of its own, since an answer is kept.
 */
async function ageSheet(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('age-gate')
  const year = Number(CREATION_CLOCK.slice(0, 4))
  const sheet = '[data-testid="chat-age-sheet"]'
  for (const reduced of [false, true]) {
    const page = await openPage(ctx, reduced ? 'secondParent' : 'parent', {
      ...PINNED,
      reducedMotion: reduced
    })
    const { m, web } = page
    const { moves: judge, done } = motionPass(ctx, web, reduced)
    // With Reduce Motion the sheet's own surface takes its new height at once
    // as what it holds fades. Close and OK also name the dimmed page behind.
    const moves = async (
      label: string,
      act: () => Promise<unknown>,
      ignore: string[] = []
    ): Promise<void> => {
      await judge(
        label,
        async () => {
          await act()
        },
        reduced ? ['chat-age-sheet', ...ignore] : ignore
      )
    }
    const type = async (id: string, value: string): Promise<void> => {
      await m.tapOn({ id })
      await m.eraseText({ characters: 6 })
      await m.inputText({ text: value })
    }
    try {
      await scriptRequests(web, [
        { method: 'PUT', path: '/me/account/age$', status: 500 }
      ])
      await page.go(`/teams/${world.ids.team}?tab=chats`)
      await page.present(sheet)
      await m.waitForAnimationToEnd()
      // A button gives its word up to its own spinner while it saves.
      await moves(
        'age-failed',
        async () => {
          await m.tapOn({ id: 'chat-age-adult' })
        },
        ['chat-age-adult', 'I’m 18 or Older']
      )
      await page.text('That didn’t save')
      await moves('age-birth', async () => {
        await m.tapOn({ id: 'chat-age-enter' })
      })
      await page.present('[data-testid="chat-age-year"]')
      await type('chat-age-year', String(year + 1))
      await m.tapOn({ id: 'chat-age-month' })
      await moves('age-invalid', async () => {
        await m.inputText({ text: '1' })
      })
      await page.present(`${sheet} [role="alert"]`)
      await moves('age-back', async () => {
        await m.tapOn({ id: 'chat-age-back' })
      })
      await page.gone('[data-testid="chat-age-year"]')
      await m.tapOn({ id: 'chat-age-enter' })
      await page.present('[data-testid="chat-age-year"]')
      await type('chat-age-year', String(year - 10))
      await type('chat-age-month', '1')
      await moves(
        'age-notice',
        async () => {
          await m.tapOn({ id: 'chat-age-save' })
        },
        ['chat-age-save', 'Save', 'Close', 'OK']
      )
      await page.present('[data-testid="chat-age-ok"]')
      // The page behind goes back to the tab before Chats as the sheet leaves.
      await moves(
        'age-close',
        async () => {
          await m.tapOn({ id: 'chat-age-ok' })
        },
        BEHIND_THE_SHEET
      )
      await page.gone(sheet)
      done()
    } finally {
      await page.close()
    }
  }
}

/**
 * The bell in the menu, whose dot comes and goes with what is pending, and
 * the button pressed, which gives its word up to its own spinner: neither is
 * the list's.
 */
const NOT_THE_LIST = [
  'Notifications',
  'Notifications waiting',
  'notification-pending-dot',
  'notification-reject',
  'Reject'
]

/**
 * Pending's cards: one refused, its line; the middle of three decided, the
 * one below moving up; the last gone, the empty line; and one that arrives.
 */
async function requestCard(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids } = world
  const invite = async (key: string): Promise<string> =>
    await participation(ctx, world, 'hostAdmin', `${key}-invited`, {
      sender: { kind: 'division', id: ids.divisionB },
      teamId: ids.teamA,
      divisionId: ids.divisionB
    })
  const ask = async (
    key: string,
    by: string,
    teamId: string
  ): Promise<string> =>
    await participation(ctx, world, by, `${key}-${teamId}`, {
      sender: { kind: 'team', id: teamId },
      teamId,
      divisionId: ids.divisionA
    })
  for (const reduced of [false, true]) {
    const pass = reduced ? 'still' : 'moving'
    const first = await invite(`${pass}-first`)
    const middle = await ask(pass, 'standaloneAdmin', ids.standaloneTeam)
    const last = await ask(pass, 'teamOnly', ids.onlyTeam)
    const page = await openPage(ctx, 'leagueAdmin', { reducedMotion: reduced })
    const { web } = page
    const { moves, done } = motionPass(ctx, web, reduced)
    const card = (id: string): string =>
      `[data-testid="notification-row-${id}"]`
    const reject = async (id: string): Promise<void> => {
      const label = await web.web.evaluate(
        (at: string) => document.querySelector(at)!.getAttribute('aria-label')!,
        `${card(id)} [data-testid="notification-reject"]`
      )
      await page.press(label)
    }
    try {
      await scriptRequests(web, [
        {
          method: 'POST',
          path: '/relationship-requests/[^/]+/decline$',
          status: 500
        }
      ])
      await page.go('/notifications')
      await page.present(card(last))
      await page.m.waitForAnimationToEnd()
      await moves(
        'card-error',
        async () => {
          await reject(middle)
        },
        NOT_THE_LIST
      )
      await page.text(REFUSED)
      await moves(
        'card-gone',
        async () => {
          await reject(middle)
        },
        NOT_THE_LIST
      )
      await page.gone(card(middle))
      await reject(first)
      await page.gone(card(first))
      await moves(
        'card-last',
        async () => {
          await reject(last)
        },
        NOT_THE_LIST
      )
      await page.gone(card(last))
      await page.text('No approvals are waiting for you.')
      const next: { id?: string } = {}
      await moves(
        'card-arrives',
        async () => {
          next.id = await invite(`${pass}-second`)
          // The page hears of it a while after it is sent.
          await page.present(card(next.id))
        },
        NOT_THE_LIST
      )
      await page.present(card(next.id!))
      await reject(next.id!)
      await page.gone(card(next.id!))
      done()
    } finally {
      await page.close()
    }
  }
}

/** Sends a request between a team and a division; answers its id. */
async function participation(
  ctx: HarnessContext,
  { accounts, nonce }: Awaited<ReturnType<HarnessContext['fixture']>>,
  by: string,
  key: string,
  request: object
): Promise<string> {
  const api = await apiAs(ctx, accounts[by])
  const { id } = await answer<{ id: string }>(
    await api('POST', '/relationship-requests', {
      kind: 'participation',
      ...request,
      idempotencyKey: `motion-${key}-${nonce}`
    }),
    201,
    'The request'
  )
  return id
}

/** TV login: another server's link, then a code approved in the page. */
async function tvLogin(ctx: HarnessContext): Promise<void> {
  await ctx.fixture(WORLD)
  // The app offers the browser only for a server of its own.
  const server = encodeURIComponent(`https://${WEB_HOST}`)
  for (const reduced of [false, true]) {
    const page = await openPage(ctx, 'leagueAdmin', { reducedMotion: reduced })
    const { m, web } = page
    const { moves, done } = motionPass(ctx, web, reduced)
    try {
      await scriptRequests(web, [
        {
          method: 'POST',
          path: '/auth/tv/approve$',
          hold: true,
          status: 200,
          body: { ok: true }
        }
      ])
      await page.go(`/account/tv?token=${'a'.repeat(43)}&server=${server}`)
      await page.text('Open in browser')
      await m.waitForAnimationToEnd()
      await m.tapOn({ id: 'tv-code' })
      await m.inputText({ text: 'ABCDEFG' })
      await page.textGone('This TV uses a different TeamStation server.')
      await m.waitForAnimationToEnd()
      // The eighth letter sends the code.
      await moves(
        'tv-connecting',
        async () => {
          await m.inputText({ text: 'H' })
        },
        ['H', 'tv-code', 'Eight-letter TV login code']
      )
      await page.text('Connecting…')
      await moves('tv-signed-in', async () => {
        await release(web)
      })
      await page.text('Your TV is signed in')
      await moves('tv-another', async () => {
        await page.press('Connect another TV')
      })
      await page.present('[data-testid="tv-code"]')
      done()
    } finally {
      await page.close()
    }
  }
}

export default defineHarness({
  id: 'app-shell/settings/state-motion',
  title:
    'Every state change of the creation and settings surfaces moves, and only fades with Reduce Motion on',
  kind: 'e2e',
  covers: [
    'src/app/chat/AgeEntry.tsx',
    'src/app/chat/AgeGate.tsx',
    'src/app/chat/AgeSheet.tsx',
    'src/app/components/CrossFade.tsx',
    'src/app/components/GroupPictureChooser.tsx',
    'src/app/components/ListRow.tsx',
    'src/app/components/MovingCardList.tsx',
    'src/app/components/MutedText.tsx',
    'src/app/components/RadioMark.tsx',
    'src/app/components/RadioRows.tsx',
    'src/app/components/Reveal.tsx',
    'src/app/components/RowError.tsx',
    'src/app/screens/AutoSchedulerScreen.tsx',
    'src/app/screens/CreateGroupScreen.tsx',
    'src/app/screens/NodeAdministrationScreen.tsx',
    'src/app/screens/NodeSettingsCard.tsx',
    'src/app/screens/NotificationsScreen.tsx',
    'src/app/screens/ParentChooser.tsx',
    'src/app/screens/SafesportRow.tsx',
    'src/app/screens/SeasonSettingsScreen.tsx',
    'src/app/screens/TeamStationTvScreen.tsx',
    'src/app/umpires/UmpireSettingsCard.tsx'
  ],
  stack: 'isolated',
  fixtures: [WORLD, 'age-gate'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'age-sheet': judged(ageSheet),
    'create-flow': judged(createFlow),
    'create-team': judged(createTeam),
    'node-admin': judged(nodeAdmin),
    'request-card': judged(requestCard),
    safesport: judged(safesport),
    'scheduler-constraint': judged(schedulerConstraint),
    'season-settings': judged(seasonSettings),
    'tv-login': judged(tvLogin),
    'umpire-card': judged(umpireCard)
  }
})
