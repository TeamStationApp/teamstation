import { expect } from 'chai'

import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { selectorLoaded, takesTap } from '../../../rigs/schedule/gameScene'
import {
  api,
  contains,
  control,
  evaluate,
  expectCancel,
  fill,
  go,
  literal,
  near,
  type Opened,
  openSettings,
  PHONE,
  tap,
  waitForCss
} from './settingsScreens'

/**
 * Every secondary dialog's Cancel (`settingsCleanup3.e2e.ts`'s cancel
 * audit, and `settingsCleanup2.e2e.ts`'s E3): beside its primary action,
 * centred in its row, a full touch target, in the secondary red. The legacy
 * run drew each component alone on a generated page (`cancel-visual.html`);
 * here each is opened on the real screen of the stack that shows it, and a
 * load failure is the stack refusing the screen's group read.
 *
 * A refused read is the whole stack's, so the spec runs alone on it.
 */

/** Opens a phone-wide window of `height` on the world, signed in as its admin. */
async function phone(
  ctx: HarnessContext,
  height = PHONE.height
): Promise<Opened> {
  return await openSettings(ctx, { size: { width: PHONE.width, height } })
}

/** The primary action and Cancel both in frame, and Cancel as it should be. */
async function audit(
  ctx: HarnessContext,
  opened: Opened,
  scene: string,
  primary: string,
  checkpoint = true
): Promise<void> {
  await contains(opened.web, primary)
  await near(opened.web, primary)
  await near(opened.web, 'Cancel')
  await expectCancel(opened.web, false)
  // A screen showing a load failure fails the error-text invariant, which
  // is what it shows: those are read without a checkpoint.
  if (checkpoint)
    await ctx.checkpoint(`cancel-audit-${scene}`, {
      expect: [{ text: `.*${literal(primary)}.*` }, { text: 'Cancel' }]
    })
}

/** Answers the team's group read with a refusal while `run` runs. */
async function refusingTeam(
  ctx: HarnessContext,
  team: string,
  run: () => Promise<void>
): Promise<void> {
  const routes = control(ctx)
  await routes.call('PUT', 'refuse', {
    method: 'GET',
    pattern: `^/api/v1/teams/${team}$`,
    status: 424,
    body: { code: 'unavailable', message: 'Fixture offline. Retry.' }
  })
  try {
    await run()
  } finally {
    await routes.call('PUT', 'refuse', null)
  }
}

export default defineHarness({
  id: 'account/settings/cancel-audit',
  title:
    'Every secondary dialog shows its Cancel centred, full size and red beside its primary action',
  kind: 'e2e',
  covers: [
    'src/app/components/DateRangePicker.tsx',
    'src/app/components/StatFilterModal.tsx',
    'src/app/components/EventScheduleFields.tsx',
    'src/app/screens/PromoteExternalScreen.tsx',
    'src/app/screens/GroupLinkScreen.tsx',
    'src/app/screens/GameFormScreen.tsx',
    'src/app/screens/PlaceholderTeamForm.tsx',
    'src/app/screens/GroupLocationPage.tsx',
    'src/app/screens/GroupPeoplePage.tsx'
  ],
  stack: 'isolated',
  fixtures: ['settings-league'],
  exclusive: true,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'date-range': async ctx => {
      const opened = await phone(ctx, 1200)
      // A league's division takes its season's dates until its Time frame row
      // sets its own.
      await go(
        opened,
        opened.web,
        `/groups/division/${opened.ids.divisionA}/settings`,
        'Time frame'
      )
      // The date range picker opens from the Time frame row, whose name ends
      // in the division's dates. A role with text matches the whole accessible
      // name exactly, never as a pattern, so the row is found by its label.
      await opened.web.m.tapOn({
        css: '[role="button"][aria-label^="Time frame: "]',
        timeout: 15000
      })
      await audit(ctx, opened, 'date-range', 'Use this range')
    },
    'stat-filter': async ctx => {
      const opened = await phone(ctx)
      const slugger = opened.world.accounts.slugger
      await go(
        opened,
        opened.web,
        `/players/${slugger.userId}?tab=stats&forTeam=${opened.ids.mudcats}`,
        slugger.displayName
      )
      await tap(opened.web, 'Filter stats')
      await audit(ctx, opened, 'stat-filter', 'Show these')
    },
    roles: async () => {
      throw new BlockedError(
        'impossible on a stack: no screen of the app renders RolesModal any more (src/app/components/RolesModal.tsx is exported and used by no route); the legacy page drew it alone with Save and Cancel'
      )
    },
    promote: async ctx => {
      const opened = await phone(ctx)
      const { web, ids, nonce } = opened
      await go(opened, web, '/account', 'EMAIL ADDRESSES')
      const made = await api(web, 'POST', '/teams', {
        kind: 'team',
        name: `Willow Woods Westward Wanderers ${nonce}`,
        external: true,
        custodian: { kind: 'team', id: ids.teamA },
        idempotencyKey: `promote-${nonce}`
      })
      expect(made.status, JSON.stringify(made.body)).equals(201)
      await go(
        opened,
        web,
        `/groups/team/${made.body.id as string}/invite-administrator`,
        'Send administrator invitation'
      )
      await audit(ctx, opened, 'promote', 'Send administrator invitation')
    },
    'group-link': async ctx => {
      const opened = await phone(ctx)
      const { web, ids, nonce } = opened
      const other = `Demo League B ${nonce}`
      await web.m.openLink({
        link: `${opened.origin}/groups/team/${ids.teamA}/link?target=league&relationship=parent&direction=parents`
      })
      await waitForCss(web, '[aria-label="Search by name or city"]')
      await fill(web, 'Search by name or city', other)
      // The list answers each typed prefix after a pause, so a card found
      // early moves once the whole name's answer lands; tap it once that
      // answer, the one group, is the list.
      await web.web.waitFor(
        (wanted: string) => {
          const cards = [
            ...document.querySelectorAll('[aria-label^="Choose "]')
          ].map(node => node.getAttribute('aria-label'))
          return cards.length > 0 && cards.every(label => label === wanted)
        },
        { timeout: 20000 },
        `Choose ${other}`
      )
      await tap(web, `Choose ${other}`)
      await audit(ctx, opened, 'group-link', 'Send invitation')
    },
    'game-form': async ctx => {
      const opened = await phone(ctx)
      await go(
        opened,
        opened.web,
        `/groups/team/${opened.ids.teamA}/create-game`,
        'Choose Away Team'
      )
      await audit(ctx, opened, 'game-form', 'Save')
    },
    'game-retry': async ctx => {
      const opened = await phone(ctx)
      await refusingTeam(ctx, opened.ids.teamA, async () => {
        await go(
          opened,
          opened.web,
          `/groups/team/${opened.ids.teamA}/create-game`,
          'Retry game'
        )
        await audit(ctx, opened, 'game-retry', 'Retry game', false)
      })
    },
    'event-date': async ctx => {
      const opened = await phone(ctx, 1200)
      const { web } = opened
      await go(
        opened,
        web,
        `/groups/team/${opened.ids.teamA}/create-game`,
        'Choose Away Team'
      )
      await web.m.tapOn({
        css: '[role="radio"][aria-label*="Practice"]',
        timeout: 10000
      })
      await web.m.tapOn({
        css: '[role="button"][aria-label^="Date: "]',
        timeout: 10000
      })
      await audit(ctx, opened, 'event-date', 'Use date')
    },
    'event-time': async ctx => {
      const opened = await phone(ctx)
      const { web } = opened
      await go(
        opened,
        web,
        `/groups/team/${opened.ids.teamA}/create-game`,
        'Choose Away Team'
      )
      await web.m.tapOn({
        css: '[role="radio"][aria-label*="Practice"]',
        timeout: 10000
      })
      await web.m.tapOn({
        css: '[role="button"][aria-label^="Start time: "]',
        timeout: 10000
      })
      await audit(ctx, opened, 'event-time', 'Use time')
    },
    placeholder: async ctx => {
      const opened = await phone(ctx)
      const { web } = opened
      await go(
        opened,
        web,
        `/groups/team/${opened.ids.teamA}/create-game`,
        'Choose Away Team'
      )
      await near(web, 'Choose Away Team, Away')
      await web.m.tapOn({
        css: '[aria-label^="Choose Away Team,"]',
        timeout: 15000
      })
      // The suggestions push the row down as they arrive, and until they
      // stand it takes no tap.
      await selectorLoaded(web)
      await takesTap(web, '[data-testid="team-create-placeholder"]')
      // The row's label carries its subtitle (ListRow: `title, subtitle`),
      // which says why when it is disabled; by its label's start.
      await web.m.tapOn({
        css: '[role="button"][aria-label^="Create Placeholder Team, "]',
        timeout: 15000
      })
      await audit(ctx, opened, 'placeholder', 'Continue')
    },
    'location-error': async ctx => {
      const opened = await phone(ctx)
      await refusingTeam(ctx, opened.ids.teamA, async () => {
        await go(
          opened,
          opened.web,
          `/groups/team/${opened.ids.teamA}/settings/location`,
          'Retry'
        )
        await audit(ctx, opened, 'location-error', 'Retry', false)
      })
    },
    'people-error': async ctx => {
      const opened = await phone(ctx)
      await refusingTeam(ctx, opened.ids.teamA, async () => {
        await go(
          opened,
          opened.web,
          `/groups/team/${opened.ids.teamA}/settings/people`,
          'Retry'
        )
        await audit(ctx, opened, 'people-error', 'Retry', false)
      })
    },
    'location-footer': async ctx => {
      const opened = await phone(ctx)
      const { web } = opened
      await go(
        opened,
        web,
        `/groups/team/${opened.ids.teamA}/settings/location`,
        'Demo City'
      )
      await ctx.checkpoint('location', { expect: [{ text: '.*Demo City.*' }] })
      // The footer's Cancel sits in the middle of the phone's width.
      const x = await evaluate(
        web,
        (css: string) => {
          const r = document.querySelector(css)!.getBoundingClientRect()
          return r.x + r.width / 2
        },
        '[aria-label="Cancel"]'
      )
      expect(Math.abs(x - PHONE.width / 2), 'location Cancel centred').lessThan(
        2
      )
      await tap(web, 'Cancel')
    }
  }
})
