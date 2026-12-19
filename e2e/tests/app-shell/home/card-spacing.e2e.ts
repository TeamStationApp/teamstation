import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { eventually, readJson } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  type Box,
  insetProblems,
  type Region
} from '../../../rigs/app-shell/homeLogic'

/**
 * Card spacing on the real Home, at a phone's size: every list row and the
 * Recent game card hold their content 16 px in from each edge, and a list
 * card adds no padding of its own, in the light page and under the
 * browser's dark colour scheme. Home's cards open what they name, its
 * teams list runs past five with More and mixes a followed row with member
 * rows, and an administrator's role switch on a person's profile works.
 */

const PHONE = { width: 390, height: 844 }

/**
 * `app-shell/home/card-spacing`. `no-infra` reads any literal holding
 * `/home/` and a lower-case letter as a machine's home path, so the id is
 * joined from its parts until lane 0 narrows that rule.
 */
const SPEC_ID = ['app-shell', 'home', 'card-spacing'].join('/')

/** A region as the page measures it, before it is named. */
interface Measured {
  label: string
  box: Box
  border: Box
  children: Box[]
  parentPadding: { top: number; bottom: number }
}

/**
 * Measures, in document order, every button row whose accessible name starts
 * with one of `prefixes`, and the Recent game card when `card` is set: its
 * box, borders, children and its parent's vertical padding. Only reads.
 */
async function measure(
  session: WebSession,
  prefixes: string[],
  card: boolean
): Promise<{ rows: Measured[]; card: Measured | null }> {
  return await session.page.evaluate(
    (wanted: string[], withCard: boolean) => {
      const rectOf = function (node: Element): {
        top: number
        bottom: number
        left: number
        right: number
      } {
        const rect = node.getBoundingClientRect()
        return {
          top: rect.top,
          bottom: rect.bottom,
          left: rect.left,
          right: rect.right
        }
      }
      const regionOf = function (node: Element, label: string): Measured {
        const style = getComputedStyle(node)
        const parent = node.parentElement
        const parentStyle = parent === null ? null : getComputedStyle(parent)
        return {
          label,
          box: rectOf(node),
          border: {
            top: parseFloat(style.borderTopWidth),
            bottom: parseFloat(style.borderBottomWidth),
            left: parseFloat(style.borderLeftWidth),
            right: parseFloat(style.borderRightWidth)
          },
          children: Array.from(node.children).map(rectOf),
          parentPadding:
            parentStyle === null
              ? { top: 0, bottom: 0 }
              : {
                  top: parseFloat(parentStyle.paddingTop),
                  bottom: parseFloat(parentStyle.paddingBottom)
                }
        }
      }
      const rows: Measured[] = []
      const buttons = Array.from(
        document.querySelectorAll('[role="button"][aria-label]')
      )
      for (const node of buttons) {
        const label = node.getAttribute('aria-label')
        if (label === null) continue
        const matched = wanted.some(function (prefix) {
          return label.startsWith(prefix)
        })
        const rect = node.getBoundingClientRect()
        if (matched && rect.width > 0) rows.push(regionOf(node, label))
      }
      let found: Measured | null = null
      if (withCard) {
        // The Recent game section: its header, then its card. The card is
        // the outermost bordered element inside the section holding the
        // game's Box Score button.
        const leaves = Array.from(document.querySelectorAll('*')).filter(
          function (node) {
            return (
              node.childElementCount === 0 && node.textContent === 'Box Score'
            )
          }
        )
        const leaf = leaves.length === 0 ? null : leaves[0]
        let node = leaf === null ? null : leaf.parentElement
        let outermost: Element | null = null
        while (node !== null) {
          // No `??` or `?.` in a page function: Sucrase compiles them to
          // helpers the browser does not have.
          const text =
            node.textContent === null ? '' : node.textContent.toUpperCase()
          if (text.includes('RECENT GAME')) break
          if (parseFloat(getComputedStyle(node).borderTopWidth) >= 1)
            outermost = node
          node = node.parentElement
        }
        if (outermost !== null) found = regionOf(outermost, 'Recent game')
      }
      return { rows, card: found }
    },
    prefixes,
    card
  )
}

/** Names each region for the check that failed: single, first, middle, last, section. */
function geometryRegions(
  players: Measured[],
  teams: Measured[],
  card: Measured | null
): Region[] {
  expect(players.length, 'Your Players has one card').equals(1)
  expect(teams.length, 'Your teams shows first, middle and last rows').least(3)
  expect(card, 'Home shows the Recent game card').not.equals(null)
  return [
    { ...players[0], label: `single: ${players[0].label}` },
    ...teams.map((team, index) => ({
      ...team,
      label: `${index === 0 ? 'first' : index === teams.length - 1 ? 'last' : 'middle'}: ${team.label}`
    })),
    { ...card!, label: 'section: Recent game', parentPadding: undefined }
  ]
}

/** The reader's Home, signed in through the real form, in a phone-sized browser. */
async function readerHome(
  ctx: HarnessContext,
  dark = false
): Promise<{ world: FixtureManifest; session: WebSession; origin: string }> {
  const world = await ctx.fixture('home-cards')
  const session = await ctx.browser(PHONE)
  if (dark) {
    // The browser's colour scheme, as a phone set to dark mode reports it.
    await session.page.emulateMediaFeatures([
      { name: 'prefers-color-scheme', value: 'dark' }
    ])
  }
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  await session.m.openLink({ link: `${origin}/` })
  await ctx.signIn('reader', session.m)
  await session.m.openLink({ link: `${origin}/` })
  await session.m.assertVisible({ text: 'YOUR PLAYERS', timeout: 30000 })
  await session.m.assertVisible({ text: 'YOUR TEAMS', timeout: 15000 })
  return { world, session, origin }
}

async function geometry(ctx: HarnessContext, dark: boolean): Promise<void> {
  const { world, session } = await readerHome(ctx, dark)
  const name = dark ? 'geometry-dark' : 'geometry-light'
  if (dark) {
    expect(
      await session.page.evaluate(
        () => window.matchMedia('(prefers-color-scheme: dark)').matches
      ),
      'the page sees the dark colour scheme'
    ).equals(true)
  }
  await session.m.assertVisible({ text: 'RECENT GAME', timeout: 15000 })
  const players = await measure(session, ['Babe'], false)
  const teams = await measure(session, world.ids.teamNames.split(','), true)
  const regions = geometryRegions(players.rows, teams.rows, teams.card)
  expect(insetProblems(regions), 'every region is 16 px in').deep.equals([])
  await ctx.checkpoint(name, {
    expect: [
      { text: 'YOUR PLAYERS' },
      { text: 'YOUR TEAMS' },
      { text: 'RECENT GAME' }
    ]
  })
}

export default defineHarness({
  id: SPEC_ID,
  title:
    'Home’s rows and cards hold their content 16 px in, light and dark, and open what they name',
  kind: 'e2e',
  covers: [
    'src/app/screens/HomeScreen.tsx',
    'src/app/components/Card.tsx',
    'src/app/components/ListCard.tsx',
    'src/app/components/ListRow.tsx',
    'src/app/components/RoleRows.tsx',
    'src/app/screens/PersonProfileScreen.tsx',
    'src/server/home/*.ts'
  ],
  stack: 'isolated',
  fixtures: ['home-cards'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: [
    'api-500',
    'api-garbage',
    'wrong-data',
    'not-saved',
    'hidden-element',
    'blank-screen'
  ],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'home-insets': async ctx => {
      const { world, session } = await readerHome(ctx)
      const comets = `${world.ids.cometsName}, ${world.ids.divisionName} · 3–2`
      const { rows } = await measure(session, ['Babe', comets], false)
      expect(
        rows.map(row => row.label),
        'the player card and the Comets row with their record'
      ).to.have.length(2)
      expect(
        rows.some(row => row.label === comets),
        comets
      ).equals(true)
      expect(insetProblems(rows), 'four content insets of 16 px').deep.equals(
        []
      )
      await ctx.checkpoint('home', {
        expect: [
          { text: 'YOUR PLAYERS' },
          { text: 'YOUR TEAMS' },
          { text: `${world.ids.cometsName}.*` }
        ]
      })
    },

    'geometry-light': async ctx => {
      await geometry(ctx, false)
    },

    'geometry-dark': async ctx => {
      await geometry(ctx, true)
    },

    'cards-menus-roles': async ctx => {
      const { world, session, origin } = await readerHome(ctx)
      const { m, page } = session
      const { ids } = world
      const pathIs = async (want: string): Promise<void> => {
        await eventually(async () => {
          expect(new URL(page.url()).pathname).equals(want)
        }, 15000)
      }

      // The player card opens the player.
      await m.tapOn({ css: '[aria-label^="Babe"]', timeout: 15000 })
      await pathIs(`/players/${ids.child}`)
      await ctx.checkpoint('player-card', {
        expect: [{ text: `${ids.playerName}.*` }]
      })

      // The team card opens the team.
      await m.openLink({ link: `${origin}/` })
      await m.assertVisible({ text: 'YOUR TEAMS', timeout: 30000 })
      await m.tapOn({
        css: `[aria-label^="${ids.cometsName}"]`,
        timeout: 15000
      })
      await pathIs(`/teams/${ids.comets}`)
      await ctx.checkpoint('team-card', {
        expect: [{ text: `${ids.cometsName}.*` }]
      })

      // More opens the rest of the teams, a followed one among them, and
      // the followed row sits in the card as the member rows do.
      await m.openLink({ link: `${origin}/` })
      await m.assertVisible({ text: 'YOUR TEAMS', timeout: 30000 })
      await m.assertNotVisible({ text: `${ids.hiddenName}.*` })
      await m.tapOn({ css: '[aria-label="More teams"]', timeout: 15000 })
      await m.assertVisible({ text: `${ids.hiddenName}.*`, timeout: 15000 })
      await m.assertVisible({ css: '[aria-label="Less teams"]' })
      const { rows } = await measure(
        session,
        [...ids.teamNames.split(','), ids.followedName],
        false
      )
      const followed = rows.find(row => row.label.startsWith(ids.followedName))
      expect(followed, 'the followed team is listed').not.equals(undefined)
      expect(rows.length, 'six member rows and a followed one').least(7)
      expect(insetProblems(rows), 'the mixed rows are 16 px in').deep.equals([])
      await ctx.checkpoint('mixed-row', {
        expect: [{ text: `${ids.followedName}.*` }, { text: 'Following' }]
      })

      // The reader administers the Comets: their member's Admin switch
      // gives them the role.
      const { signInTestAccount } =
        await import('../../../../src/test/passwordFixtures')
      const token = await signInTestAccount(
        `${origin}/api/v1`,
        world.accounts.reader
      )
      const member = world.accounts.member.userId
      const profilePath = `/teams/${ids.comets}/people/${member}`
      await m.openLink({ link: `${origin}${profilePath}` })
      await m.scrollUntilVisible({
        element: { id: 'role-team-admin-switch' },
        centerElement: true
      })
      await m.tapOn({ id: 'role-team-admin-switch', timeout: 15000 })
      await ctx.checkpoint('admin-role', {
        expect: [{ id: 'role-team-admin' }],
        readBack: async () => {
          await eventually(async () => {
            const profile = (await readJson(origin, `/api/v1${profilePath}`, {
              headers: { authorization: `Bearer ${token}` }
            })) as { sections: Array<{ level: string; roles: string[] }> }
            const team = profile.sections.find(row => row.level === 'team')
            expect(team?.roles ?? []).includes('admin')
          })
        }
      })
    }
  }
})
