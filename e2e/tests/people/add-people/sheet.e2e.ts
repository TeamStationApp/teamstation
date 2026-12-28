import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { eventually, readJson } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { exists, waitForCss } from '../../../core/webReads'
import { overlayScrollbars } from '../../../rigs/motionSession'
import { addedNotice, missingPeople } from '../../../rigs/people/addPeopleLogic'

/**
 * Add People's account search on Demo Hawks, as its administrator
 * (`add-people`'s `leagueAdmin`) meets it in a desktop browser. Of the
 * world's six Mookies he reads five in full (`Mookie<nonce>0 Betts`), each
 * over a line of the teams, guardians, family or players he may see. The
 * sixth plays only for Demo Eagles, in league B, so he reads him short
 * (`Mookie<nonce>5 B`) with no line. What is added is read back through the
 * API as him, and the invitation from the mail capture.
 */

const RESULTS = '[data-testid="account-search-results"]'
const ROWS = `${RESULTS} [role="button"]`
const WINDOW = { width: 1280, height: 900 }

interface Sheet {
  world: FixtureManifest
  web: WebSession
  /** The search that finds this world's six, and only them. */
  search: string
  /** Member `n`'s name as the search lists it. */
  name: (n: number) => string
  /** Member `n`'s affiliation line, as Demo Hawks' administrator may read it. */
  line: (n: number) => string
}

/** Demo Hawks' Add People, open for its administrator. */
async function openSheet(ctx: HarnessContext): Promise<Sheet> {
  const world = await ctx.fixture('add-people')
  const web = await ctx.browser(WINDOW)
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  await web.m.openLink({ link: `${origin}/` })
  await ctx.signIn('leagueAdmin', web.m)
  await web.m.openLink({
    link: `${origin}/groups/team/${world.ids.teamA}/settings/people`
  })
  await contains(web, 'Add People')
  return {
    world,
    web,
    search: world.ids.memberSearch,
    name: n => world.ids[`member${n}Name`],
    line: n => world.ids[`member${n}Line`]
  }
}

/** Waits for the page to show `text`. */
async function contains(web: WebSession, text: string): Promise<void> {
  await web.web.waitFor(
    (wanted: string) => document.body.innerText.includes(wanted),
    { timeout: 20000 },
    text
  )
}

/** The world's nonce: its search term is `Mookie<nonce>`. */
function nonceOf(search: string): string {
  return search.replace(/^Mookie/, '')
}

/**
 * A text mask for each drawn text that carries `nonce`, with an index for a
 * text drawn more than once, since maestro-d masks the one element a
 * selector finds. A text of the form wholly under the results is not seen,
 * and gets no mask: it would cover part of a result.
 */
async function nonceMasks(
  web: WebSession,
  nonce: string
): Promise<Array<Record<string, unknown>>> {
  const texts = await web.web.evaluate(
    (wanted: string, results: string) => {
      const panel = document.querySelector(results)
      const over = panel === null ? null : panel.getBoundingClientRect()
      const found: Array<{ text: string; under: boolean }> = []
      for (const node of Array.from(document.querySelectorAll('div, span'))) {
        if (node.children.length > 0) continue
        const text = node.textContent
        if (text === null) continue
        if (!text.includes(wanted)) continue
        // Only what maestro-d's hierarchy holds: drawn, not hidden by style,
        // and outside any aria-hidden part of the page.
        if (node.closest('[aria-hidden="true"]') !== null) continue
        if (
          !node.checkVisibility({
            checkOpacity: true,
            checkVisibilityCSS: true
          })
        )
          continue
        const box = node.getBoundingClientRect()
        if (box.width === 0 || box.height === 0) continue
        if (box.bottom <= 0 || box.top >= window.innerHeight) continue
        const under =
          panel !== null &&
          over !== null &&
          !panel.contains(node) &&
          box.top >= over.top &&
          box.bottom <= over.bottom &&
          box.left >= over.left &&
          box.right <= over.right
        found.push({ text, under })
      }
      return found
    },
    nonce,
    RESULTS
  )
  const seen = new Map<string, number>()
  return texts.flatMap(({ text, under }) => {
    // One under the results still counts: the hierarchy holds it too.
    const index = seen.get(text) ?? 0
    seen.set(text, index + 1)
    if (under) return []
    const pattern = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return index === 0
      ? { text: pattern }
      : { text: pattern, index: String(index) }
  })
}

/** The results on show, top to bottom: each row's label, tile, name and affiliation line. */
async function resultRows(
  web: WebSession
): Promise<
  Array<{ label: string | null; tile: string; name: string; line: string }>
> {
  return await web.web.evaluate(
    (rows: string) =>
      Array.from(document.querySelectorAll(rows)).map(row => {
        const tile = row.querySelector('[data-testid="emblem"]')
        const words = row.lastElementChild
        if (tile === null || words === null || words.children.length === 0)
          throw new Error(`A result row of another shape: ${row.outerHTML}`)
        const [name, ...lines] = Array.from(words.children).map(
          child => (child as HTMLElement).innerText
        )
        return {
          label: row.getAttribute('aria-label'),
          tile: (tile as HTMLElement).innerText,
          name,
          line: lines.join('\n')
        }
      }),
    ROWS
  )
}

/** Waits until nothing matches `css`. */
async function gone(web: WebSession, css: string): Promise<void> {
  await eventually(async () => {
    expect(await exists(web, css), css).equals(false)
  })
}

/** What the field matching `css` holds; a field that is not there throws. */
async function valueOf(web: WebSession, css: string): Promise<string> {
  return await web.web.evaluate((selector: string) => {
    const input = document.querySelector<HTMLInputElement>(selector)
    if (input === null) throw new Error(`No field at ${selector}`)
    return input.value
  }, css)
}

/** Replaces what the field labelled `label` holds with `value`, clearing it with its own control. */
async function fill(
  web: WebSession,
  label: string,
  value: string
): Promise<void> {
  const field = `:is(input, textarea)[aria-label="${label}"]`
  await waitForCss(web, field, { timeout: 15000 })
  const held = await valueOf(web, field)
  if (held !== '')
    await web.m.tapOn({ css: `[aria-label="Clear ${label}"]`, timeout: 10000 })
  await web.m.tapOn({ css: field, timeout: 10000 })
  await web.m.inputText({ text: value, css: field })
  await eventually(async () => {
    expect(await valueOf(web, field)).equals(value)
  })
}

async function tap(web: WebSession, label: string): Promise<void> {
  await web.m.tapOn({ css: `[aria-label="${label}"]`, timeout: 15000 })
}

/**
 * Presses the sheet's "Add people" button. Its name is its text, with no
 * aria-label (`Button` sets one only when given `accessibilityLabel`), so
 * it is found by its test id, as the legacy `tap` found it by its text.
 */
async function submit(web: WebSession): Promise<void> {
  const css = '[data-testid="add-people-submit"]'
  await web.m.scrollUntilVisible({ element: { css }, timeout: 15000 })
  await web.m.tapOn({ css, timeout: 15000 })
}

/** Demo Hawks' people as its administrator reads them through the API. */
async function hawksPeople(
  ctx: HarnessContext,
  sheet: Sheet
): Promise<unknown> {
  const { signInTestAccount } =
    await import('../../../../src/test/passwordFixtures')
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  const token = await signInTestAccount(
    `${origin}/api/v1`,
    sheet.world.accounts.leagueAdmin
  )
  return await readJson(
    origin,
    `/api/v1/manage/team/${encodeURIComponent(sheet.world.ids.teamA)}`,
    { headers: { authorization: `Bearer ${token}` } }
  )
}

export default defineHarness({
  id: 'people/add-people/sheet',
  title:
    'Add People’s account search overlays five results without moving the form, and adds accounts and addresses together',
  kind: 'e2e',
  covers: [
    'src/app/screens/AddPeopleScreen.tsx',
    'src/app/screens/PeopleAccountSearch.tsx',
    'src/app/components/PersonSearchRow.tsx',
    'src/server/users/peopleCandidates.ts',
    'src/server/routes/manage.ts',
    'src/server/invites/personRequests.ts'
  ],
  stack: 'isolated',
  fixtures: ['add-people'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: ['mail-capture'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: [
    'api-500',
    'api-hang',
    'wrong-data',
    'not-saved',
    'hidden-element',
    'layout-shift',
    'missing-font'
  ],
  manual: false,

  scenarios: {
    overlay: async ctx => {
      const sheet = await openSheet(ctx)
      const { web, name, line } = sheet
      const emailTop = async (): Promise<number> =>
        await web.web.evaluate((selector: string) => {
          const field = document.querySelector(selector)
          if (field === null) throw new Error(`No element at ${selector}`)
          return field.getBoundingClientRect().top
        }, '[aria-label="E-mail addresses"]')
      // Browsers differ in whether a scrollbar takes width, and one that does
      // moves the whole form; the results keep the place measured as they open.
      await overlayScrollbars(web, async () => {
        const before = await emailTop()
        await fill(web, 'Search users', sheet.search)
        await web.m.assertVisible({ text: `Select ${name(0)}`, timeout: 10000 })
        const shown = await resultRows(web)
        const top = await emailTop()
        await ctx.checkpoint('account-results', {
          expect: [
            { text: `Select ${name(0)}` },
            { id: 'account-search-results' }
          ],
          // The sheet's form, and the overlay with each row's affiliation
          // line. Everything that carries this run's names is masked: the
          // search, each result's tile, whose colour follows the account, and
          // its name, every other control labelled with a name (the account
          // row and its emblem), and every drawn text that names the world's
          // team or people.
          golden: {
            mask: [
              { css: '[aria-label="Search users"]' },
              { css: `${ROWS} [data-testid="emblem"]`, every: true },
              {
                css: `${ROWS} > :last-child > :first-child`,
                every: true
              },
              {
                css: `[aria-label*="${nonceOf(sheet.search)}"]:not(${ROWS})`,
                every: true
              },
              ...(await nonceMasks(web, nonceOf(sheet.search)))
            ]
          },
          readBack: async () => {
            // Five of the six, over the form: the address field stays put.
            // Each has its initials, and under its name the line of its
            // teams, guardians, family or players. The first also plays on
            // Demo Eagles, in league B, which the searcher may not see and
            // so does not read.
            expect(shown, 'results').deep.equals(
              [0, 1, 2, 3, 4].map(n => ({
                label: `Select ${name(n)}`,
                tile: 'MB',
                name: name(n),
                line: line(n)
              }))
            )
            expect([0, 1, 2, 3, 4].map(line)).deep.equals([
              'Demo Owls, Demo Robins',
              'Guardian of Cal Ripken · Demo Owls',
              'Guardians: Freddie Freeman · Demo Owls',
              'Family of Cal Ripken · Demo Owls',
              'Family: Dusty Baker · Demo Robins'
            ])
            expect(top, 'the address field').equals(before)
          }
        })
      })
      await tap(web, `Select ${name(0)}`)
      expect(await valueOf(web, '[aria-label="Search users"]')).equals('')
      await gone(web, RESULTS)
      // A selection leaves the results of the next search.
      await fill(web, 'Search users', sheet.search)
      await web.m.assertVisible({ text: `Select ${name(1)}`, timeout: 10000 })
      expect(await exists(web, `[aria-label="Select ${name(0)}"]`)).equals(
        false
      )
      await tap(web, `Select ${name(1)}`)
      await tap(web, `Remove ${name(0)}`)
      await fill(web, 'Search users', `${sheet.search}0`)
      await tap(web, `Select ${name(0)}`)
      await ctx.checkpoint('selections', {
        expect: [
          { text: `Remove ${name(0)}` },
          { text: `Remove ${name(1)}` },
          { id: 'account-search-results', absent: true }
        ]
      })
      // The sixth plays only on Demo Eagles, so has no line at all.
      await fill(web, 'Search users', `${sheet.search}5`)
      await web.m.assertVisible({ text: `Select ${name(5)}`, timeout: 10000 })
      expect(await resultRows(web)).deep.equals([
        { label: `Select ${name(5)}`, tile: 'MB', name: name(5), line: '' }
      ])
      // Nothing found says so; Escape and Close each put the results away.
      await fill(web, 'Search users', 'Nobody matching')
      await contains(web, 'No accounts match')
      await web.m.pressKey({ key: 'ESCAPE' })
      await gone(web, RESULTS)
      await fill(web, 'Search users', `${sheet.search}2`)
      await web.m.assertVisible({ text: `Select ${name(2)}`, timeout: 10000 })
      await tap(web, 'Close account results')
      await gone(web, RESULTS)
      await ctx.checkpoint('results-dismissed', {
        expect: [{ id: 'account-search-results', absent: true }]
      })
    },

    'accounts-and-email': async ctx => {
      const sheet = await openSheet(ctx)
      const { web, name, world } = sheet
      const invited = ctx.address(`add-people-invited-${world.nonce}`)
      for (const n of [0, 1]) {
        await fill(web, 'Search users', `${sheet.search}${n}`)
        await tap(web, `Select ${name(n)}`)
      }
      // Member 0's own address as well as his account: he is added once.
      await fill(
        web,
        'E-mail addresses',
        `${world.accounts.member0.email}, ${invited}`
      )
      await submit(web)
      await contains(web, 'Added 2, invited 1')
      await ctx.checkpoint('added-and-invited', {
        expect: [{ text: addedNotice(2, 1) }],
        readBack: async () => {
          expect(
            missingPeople(await hawksPeople(ctx, sheet), [
              world.accounts.member0.userId,
              world.accounts.member1.userId
            ]),
            'added to Demo Hawks'
          ).deep.equals([])
          const mail = await ctx.mail(invited, '@')
          expect(mail.subject).includes(world.ids.teamAName)
        }
      })
    },

    'accounts-only': async ctx => {
      const sheet = await openSheet(ctx)
      const { web, name, world } = sheet
      await fill(web, 'Search users', `${sheet.search}2`)
      await tap(web, `Select ${name(2)}`)
      await submit(web)
      await contains(web, 'Added 1, invited 0')
      await ctx.checkpoint('added-account', {
        expect: [{ text: addedNotice(1, 0) }],
        readBack: async () => {
          expect(
            missingPeople(await hawksPeople(ctx, sheet), [
              world.accounts.member2.userId
            ]),
            'added to Demo Hawks'
          ).deep.equals([])
        }
      })
    }
  }
})
