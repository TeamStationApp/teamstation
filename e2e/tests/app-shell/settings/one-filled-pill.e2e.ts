import { expect } from 'chai'

import { tsBallpark } from '../../../../src/app/theme/tsBallpark'
import { tsDark } from '../../../../src/app/theme/tsDark'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  answer,
  apiAs,
  CREATION_CLOCK,
  type CreationPage,
  openPage,
  rows,
  until
} from '../../../rigs/people/creationWeb'

/**
 * A section has one filled pill, its main action's (`docs/ui-rules.md`).
 * Each scenario reaches one of the states that had two, looks at the
 * buttons as they are drawn, and presses the one that changed. The people
 * are the `league-pair` world's, but for the age sheet's.
 */

const WORLD = 'league-pair'
const WINDOW = { width: 1280, height: 900 }
const PINNED = { clock: CREATION_CLOCK, timeZone: 'America/Los_Angeles' }

/** Opens the app as `role`, in the window these screens are looked at in. */
async function open(
  ctx: HarnessContext,
  role: string,
  emulation: Parameters<typeof openPage>[2] = {}
): Promise<CreationPage> {
  const page = await openPage(ctx, role, emulation)
  await page.web.page.setViewport(WINDOW)
  return page
}

/** Each theme's secondary fill, as a page's computed styles spell it. */
const QUIET = [tsBallpark, tsDark].map(({ secondaryButtonColor: hex }) =>
  [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)).join()
)

/**
 * The names of the buttons among `named` that are drawn as a filled pill: on
 * a background that stands out (3:1) from what is behind the button, other
 * than a secondary button's own, which stands out from a black page too. A
 * text button has none.
 */
async function filled(page: CreationPage, named: string[]): Promise<string[]> {
  // A button's colours settle first: its background fades as it is enabled.
  await page.m.waitForAnimationToEnd()
  return await until('the buttons', async () => {
    const found = await page.web.page.evaluate(
      (wanted: string[], quiet: string[]) => {
        const colour = (node: Element): number[] | null => {
          const parts = getComputedStyle(node).backgroundColor.match(/[\d.]+/g)
          if (parts === null) return null
          const [r, g, b, a] = parts.map(Number)
          return a === undefined || a > 0.5 ? [r, g, b] : null
        }
        const light = (rgb: number[]): number => {
          const [r, g, b] = rgb.map(value => {
            const part = value / 255
            return part <= 0.04045
              ? part / 12.92
              : Math.pow((part + 0.055) / 1.055, 2.4)
          })
          return 0.2126 * r + 0.7152 * g + 0.0722 * b
        }
        const out: Array<{ name: string; fill: boolean }> = []
        for (const name of wanted) {
          const node = [...document.querySelectorAll('[role="button"]')].find(
            at =>
              at.closest('[aria-hidden="true"]') === null &&
              at.getClientRects().length > 0 &&
              (at.getAttribute('aria-label') === name ||
                String(at.textContent).trim() === name) &&
              // The dimmed page behind a dialog answers to its Cancel too.
              String(at.textContent).trim() !== ''
          )
          if (node === undefined) return null
          const own = colour(node)
          let behind: number[] | null = null
          for (
            let at = node.parentElement;
            at !== null && behind === null;
            at = at.parentElement
          )
            behind = colour(at)
          const [a, b] = [
            own === null ? null : light(own),
            // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- Sucrase would compile `??` to a helper the page does not have.
            light(behind === null ? [255, 255, 255] : behind)
          ]
          out.push({
            name,
            fill:
              a !== null &&
              !quiet.includes(String(own)) &&
              (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 3
          })
        }
        return out
      },
      named,
      QUIET
    )
    return found?.filter(({ fill }) => fill).map(({ name }) => name)
  })
}

async function shot(
  ctx: HarnessContext,
  page: CreationPage,
  file: string
): Promise<void> {
  await page.m.waitForAnimationToEnd()
  await page.m.takeScreenshot(ctx.artifact(file))
}

/** The age sheet's two answers: neither outweighs the other but by the rule. */
async function ageSheet(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('age-gate')
  const page = await open(ctx, 'parent')
  try {
    await page.go(`/teams/${world.ids.team}?tab=chats`)
    await page.present('[data-testid="chat-age-sheet"]')
    await shot(ctx, page, 'age-sheet.png')
    expect(
      await filled(page, ['Enter Birth Year and Month', 'I’m 18 or Older'])
    ).deep.equals(['Enter Birth Year and Month'])
    await page.press('I’m 18 or Older')
    await page.gone('[data-testid="chat-age-sheet"]')
    const [person] = await rows(
      ctx,
      'SELECT is_adult FROM users WHERE id = $1',
      [world.accounts.parent.userId]
    )
    expect(person).deep.equals({ is_adult: true })
  } finally {
    await page.close()
  }
}

/** A pending request's card: Accept is filled, and Reject still declines. */
async function requestCard(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids, accounts } = world
  const api = await apiAs(ctx, accounts.hostAdmin)
  const { id } = await answer<{ id: string }>(
    await api('POST', '/relationship-requests', {
      kind: 'participation',
      sender: { kind: 'division', id: ids.divisionB },
      teamId: ids.teamA,
      divisionId: ids.divisionB,
      idempotencyKey: `pill-${world.nonce}`
    }),
    201,
    'The invitation'
  )
  const page = await open(ctx, 'leagueAdmin')
  const invited = `${ids.teamAName} invited to ${ids.divisionBName}`
  try {
    await page.go('/notifications')
    await page.present(`[aria-label="Accept ${invited}"]`)
    await shot(ctx, page, 'request-card.png')
    expect(
      await filled(page, [`Accept ${invited}`, `Reject ${invited}`])
    ).deep.equals([`Accept ${invited}`])
    await page.press(`Reject ${invited}`)
    await page.gone(`[aria-label="Reject ${invited}"]`)
    const [request] = await rows(
      ctx,
      'SELECT status FROM group_requests WHERE id = $1',
      [id]
    )
    expect(request).deep.equals({ status: 'declined' })
  } finally {
    await page.close()
  }
}

/** SafeSport's question: Turn On is filled, and Cancel leaves it off. */
async function safesportConfirm(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const league = world.ids.leagueA
  const page = await open(ctx, 'leagueAdmin')
  const row = '[aria-label="SafeSport Local Affiliated Organization"]'
  try {
    await page.go(`/leagues/${league}/manage`)
    await page.present(row)
    await page.m.scrollUntilVisible({
      element: { css: row },
      centerElement: true,
      timeout: 30000
    })
    await page.m.tapOn({ css: row })
    await page.present('[data-testid="safesport-confirm"]')
    await shot(ctx, page, 'safesport-confirm.png')
    expect(await filled(page, ['Turn On', 'Cancel'])).deep.equals(['Turn On'])
    await page.m.tapOn({ id: 'safesport-confirm-cancel' })
    await page.gone('[data-testid="safesport-confirm"]')
    const api = await apiAs(ctx, world.accounts.leagueAdmin)
    const managed = await answer<{ scope: { safesportLao: boolean } }>(
      await api('GET', `/manage/league/${league}`),
      200,
      'The managed league'
    )
    expect(managed.scope.safesportLao).equals(false)
  } finally {
    await page.close()
  }
}

/** Node settings: the Jev key's Set stands above the card's own Save. */
async function nodeJev(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const page = await open(ctx, 'siteAdmin')
  const api = await apiAs(ctx, world.accounts.siteAdmin)
  const configured = async (): Promise<boolean> => {
    const settings = await answer<{ jev: { configured: boolean } }>(
      await api('GET', '/node/settings'),
      200,
      'The node settings'
    )
    return settings.jev.configured
  }
  try {
    await page.go('/node')
    await page.present('input[aria-label="Jev API key"]')
    await page.fill('Jev API key', `e2e-jev-${world.nonce}`)
    await page.web.page.evaluate(() => {
      const field = document.querySelector('input[aria-label="Jev API key"]')
      if (field !== null) field.scrollIntoView({ block: 'center' })
    })
    await shot(ctx, page, 'node-jev.png')
    expect(await filled(page, ['Set', 'Save'])).deep.equals(['Save'])
    await page.press('Set')
    await page.text('A key is set.')
    expect(await configured()).equals(true)
    await page.press('Remove')
    await page.text('No key is set.')
    expect(await configured()).equals(false)
  } finally {
    await page.close()
  }
}

/** A TV link of another server: Scan is filled, and the browser is offered. */
async function tvOtherServer(ctx: HarnessContext): Promise<void> {
  await ctx.fixture(WORLD)
  const page = await open(ctx, 'leagueAdmin')
  const token = 'a'.repeat(43)
  const server = 'https://web.teamstation.app'
  try {
    // The press would open the other server: it is caught in the page.
    await page.web.page.evaluateOnNewDocument(`
      window.__opened = []
      window.open = function (url) { window.__opened.push(String(url)); return null }
    `)
    await page.go(
      `/account/tv?token=${token}&server=${encodeURIComponent(server)}`
    )
    await page.text('Open in browser')
    await shot(ctx, page, 'tv-login.png')
    expect(await filled(page, ['Scan QR code', 'Open in browser'])).deep.equals(
      ['Scan QR code']
    )
    await page.press('Open in browser')
    expect(
      await until('the link to open', async () => {
        const opened = (await page.web.page.evaluate(
          'window.__opened'
        )) as string[]
        return opened.length > 0 ? opened : undefined
      })
    ).deep.equals([`${server}/account/tv?token=${token}`])
  } finally {
    await page.close()
  }
}

/** A new season's dates: the preset chosen is no second filled pill. */
async function createSeason(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const name = `Demo Season ${world.nonce}`
  const page = await open(ctx, 'leagueAdmin', PINNED)
  try {
    await page.go(`/create/season?league=${world.ids.leagueA}`)
    await page.fill('Season name', name)
    await page.press('Continue')
    await page.text('Fall 2026')
    await page.m.tapOn({ text: 'Fall 2026' })
    await page.text('Sep 1, 2026')
    await shot(ctx, page, 'create-season.png')
    // Every button of the step, whatever a preset's control is.
    const names = await page.web.page.evaluate(() =>
      [...document.querySelectorAll('[role="button"]')]
        .filter(
          node =>
            node.closest('[aria-hidden="true"]') === null &&
            /^(Winter|Spring|Summer|Fall|Create|Previous)/.test(
              String(node.textContent).trim()
            )
        )
        .map(node => String(node.textContent).trim())
    )
    expect(names).includes('Create Season')
    expect(await filled(page, names)).deep.equals(['Create Season'])
    await page.press('Create Season')
    await until('the season', async () => {
      const [made] = await rows(
        ctx,
        'SELECT starts_on::text AS first, ends_on::text AS last FROM seasons WHERE name = $1',
        [name]
      )
      if (made == null) return undefined
      expect(made).deep.equals({ first: '2026-09-01', last: '2026-11-30' })
      return true
    })
  } finally {
    await page.close()
  }
}

export default defineHarness({
  id: 'app-shell/settings/one-filled-pill',
  title: 'A section shows one filled pill, and its other buttons still work',
  kind: 'e2e',
  covers: [
    'src/app/chat/AgeSheet.tsx',
    'src/app/screens/CreateGroupScreen.tsx',
    'src/app/screens/NodeSettingsCard.tsx',
    'src/app/screens/NotificationsScreen.tsx',
    'src/app/screens/SafesportRow.tsx',
    'src/app/screens/TeamStationTvScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: [WORLD, 'age-gate'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'age-sheet': ageSheet,
    'request-card': requestCard,
    'safesport-confirm': safesportConfirm,
    'node-jev': nodeJev,
    'tv-other-server': tvOtherServer,
    'create-season': createSeason
  }
})
