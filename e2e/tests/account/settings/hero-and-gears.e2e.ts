/* eslint-disable @typescript-eslint/prefer-nullish-coalescing -- Code that runs in the page is serialized without the test transform's helpers, so it spells out `??` as a ternary. */
import { AssertionError } from 'node:assert'

import { expect } from 'chai'

import { teamTint } from '../../../../src/app/components/teamTile'
import { isWaitTimeout } from '../../../core/masonPage'
import { defineHarness } from '../../../core/spec'
import { teamHeroRests } from '../../../rigs/app/heroPage'
import {
  contains,
  evaluate,
  exists,
  fill,
  go,
  literal,
  near,
  type Opened,
  openSettings,
  rgbOf,
  sql,
  tap,
  waitForCss
} from './settingsScreens'

/**
 * The heroes and tiles a group, game or player shows
 * (`settingsCleanup3.e2e.ts`'s E2, E3 and E6–E9): the team hero keeps its
 * title, record and badge clear of the gear at every width; each hero's gear
 * is a full touch target that opens its settings, with no Settings pill;
 * every team tile is the team's initials on its id's tint; the team pickers
 * are plain rows; a new group's initials fill their tile.
 */

const WIDTHS = [
  [320, 700],
  [375, 812],
  [402, 874],
  [874, 402],
  [1440, 900]
] as const

/** Reads the team pickers' first result row, as `settingsCleanup3`'s `pickerCheck`. */
async function expectPlainPicker(opened: Opened): Promise<void> {
  const { web } = opened
  await waitForCss(web, '[data-testid^="team-result-"]')
  const result = await evaluate(web, () => {
    const row = document.querySelector<HTMLElement>(
      '[data-testid^="team-result-"]'
    )
    const headerCancel = document.querySelector<HTMLElement>(
      '[aria-label="Cancel team selector"]'
    )
    if (row == null || headerCancel == null)
      throw new Error('No team result or header Cancel')
    const title = [...row.querySelectorAll<HTMLElement>('*')]
      .filter(node => node.children.length === 0)
      .find(node =>
        /^(Winter|Orchard)/.test(
          node.textContent == null ? '' : node.textContent
        )
      )
    if (title == null) throw new Error('No team title in the row')
    const label = (
      headerCancel.firstElementChild == null
        ? headerCancel
        : headerCancel.firstElementChild
    ).getBoundingClientRect()
    const header = (
      headerCancel.parentElement == null
        ? headerCancel
        : headerCancel.parentElement
    ).getBoundingClientRect()
    return {
      radios: document.querySelectorAll(
        '[data-testid="team-selector"] [role="radio"]'
      ).length,
      fontSize: getComputedStyle(title).fontSize,
      weight: getComputedStyle(title).fontWeight,
      chevron: (row.textContent == null ? '' : row.textContent).includes(
        'chevron_right'
      ),
      offset: header.right - label.right
    }
  })
  expect(result.radios).equals(0)
  expect(result.fontSize).equals('16px')
  expect(result.weight).equals('600')
  expect(result.chevron).equals(true)
  expect(
    Math.abs(result.offset - 16),
    `header Cancel matches the right inset: ${JSON.stringify(result)}`
  ).at.most(2)
}

/** The initials preview's glyphs fill most of their tile and stay inside it. */
async function expectFilledInitials(opened: Opened): Promise<void> {
  const { web } = opened
  await evaluate(web, async () => {
    await document.fonts.ready
    return true
  })
  const metrics = await evaluate(web, () => {
    const preview = document.querySelector<HTMLElement>(
      '[aria-label^="Initials preview:"]'
    )
    const tile =
      preview == null ? null : (preview.firstElementChild as HTMLElement | null)
    const text =
      tile == null ? null : (tile.firstElementChild as HTMLElement | null)
    if (tile == null || text == null) throw new Error('No initials preview')
    const font = getComputedStyle(text)
    const canvas = document.createElement('canvas').getContext('2d')
    if (canvas == null) throw new Error('No canvas')
    canvas.font = `${font.fontWeight} ${font.fontSize} ${font.fontFamily}`
    const measured = canvas.measureText(
      text.textContent == null ? '' : text.textContent
    )
    return {
      width: measured.width,
      height:
        measured.actualBoundingBoxAscent + measured.actualBoundingBoxDescent,
      box: tile.getBoundingClientRect().width,
      font: parseFloat(font.fontSize)
    }
  })
  expect(
    metrics.width <= metrics.box * 0.81 && metrics.height <= metrics.box * 0.81,
    `glyphs contained: ${JSON.stringify(metrics)}`
  ).equals(true)
  expect(
    Math.max(metrics.width, metrics.height),
    `initials fill the inner area: ${JSON.stringify(metrics)}`
  ).at.least(metrics.box * 0.75)
  expect(metrics.font).greaterThan(32)
}

/** The tints behind every `WW` tile on the page. */
async function tileTints(opened: Opened): Promise<string[]> {
  return await evaluate(opened.web, () =>
    [...document.querySelectorAll<HTMLElement>('*')]
      .filter(node => node.children.length === 0 && node.textContent === 'WW')
      .map(node =>
        node.parentElement == null
          ? ''
          : getComputedStyle(node.parentElement).backgroundColor
      )
  )
}

/**
 * The tints of the `WW` tiles in the search result card whose open button is
 * labelled `label` (or `label, …`, as a row whose name repeats says where it
 * is), or null with no such card. The labelled button is an empty target
 * laid over the card; the tile is drawn beside it, inside the card
 * (`SearchResultRow`'s `search-result-row`). Runs in the page.
 */
function rowTints(label: string): string[] | null {
  const target = document.querySelector<HTMLElement>(
    `[aria-label=${JSON.stringify(label)}], [aria-label^=${JSON.stringify(label + ',')}]`
  )
  const row =
    target === null
      ? null
      : target.closest<HTMLElement>('[data-testid="search-result-row"]')
  if (row === null) return null
  return [...row.querySelectorAll<HTMLElement>('*')]
    .filter(node => node.children.length === 0 && node.textContent === 'WW')
    .map(node =>
      node.parentElement === null
        ? ''
        : getComputedStyle(node.parentElement).backgroundColor
    )
}

/**
 * Whether the search result card `label` holds a `WW` tile on `tint`:
 * `rowTints`' read, compared in the page. Runs in the page, so it repeats
 * `rowTints`' body rather than calling it.
 */
function rowHasTint(label: string, tint: string): boolean {
  const target = document.querySelector<HTMLElement>(
    `[aria-label=${JSON.stringify(label)}], [aria-label^=${JSON.stringify(label + ',')}]`
  )
  const row =
    target === null
      ? null
      : target.closest<HTMLElement>('[data-testid="search-result-row"]')
  if (row === null) return false
  return [...row.querySelectorAll<HTMLElement>('*')]
    .filter(node => node.children.length === 0 && node.textContent === 'WW')
    .map(node =>
      node.parentElement === null
        ? ''
        : getComputedStyle(node.parentElement).backgroundColor
    )
    .includes(tint)
}

/**
 * Waits until the search results hold `team`'s row with its `WW` tile on
 * `tint`, as the page draws it, and names what it saw if it never does.
 */
async function discoveryTile(
  opened: Opened,
  team: string,
  tint: string,
  timeout = 30000
): Promise<void> {
  const label = `Open ${team}`
  try {
    await opened.web.web.waitFor(rowHasTint, { timeout }, label, tint)
  } catch (error) {
    const seen = await evaluate(opened.web, rowTints, label).catch(
      () => 'unreadable'
    )
    const message = `The discovery results never drew a search-result-row card holding "${label}" with a WW tile on ${tint} within ${timeout} ms (that card's WW tints, null for no card: ${JSON.stringify(seen)}): ${(error as Error).message}`
    // The wait running out on a page that answered is a check that failed; any other error is the test breaking.
    if (isWaitTimeout(error) && error.lastError === undefined)
      throw new AssertionError({ message })
    throw new Error(message)
  }
}

export default defineHarness({
  id: 'account/settings/hero-and-gears',
  title:
    'Group, game and player heroes open their settings from a full-size gear, and team tiles share one tint',
  kind: 'e2e',
  covers: [
    'src/app/screens/TeamPage.tsx',
    'src/app/screens/LeaguePage.tsx',
    'src/app/screens/DivisionScreen.tsx',
    'src/app/screens/GameScreen.tsx',
    'src/app/screens/PlayerScreen.tsx',
    'src/app/screens/TeamSelectorScene.tsx',
    'src/app/screens/CreateGroupScreen.tsx',
    'src/app/components/teamTile.ts',
    'src/app/screens/SearchScreen.tsx',
    'src/app/components/ChoiceSheet.tsx'
  ],
  stack: 'isolated',
  fixtures: ['settings-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 12,
  guards: [],
  faults: ['hidden-element'],
  manual: false,
  scenarios: {
    'team-hero-layout': async ctx => {
      const opened = await openSettings(ctx, {
        emulation: { clock: '2027-04-10T17:00:00Z' }
      })
      const { web, ids, nonce } = opened
      for (const [kind, name] of [
        ['ordinary', `Winter Wolves ${nonce}`],
        [
          'long',
          `Winter Wolves International Development Baseball Team With A Very Long Name ${nonce}`
        ]
      ] as const) {
        await sql(ctx, 'update teams set name = $2 where id = $1', [
          ids.teamA,
          name
        ])
        for (const [width, height] of WIDTHS) {
          await web.resize({ width, height })
          await go(opened, web, `/groups/team/${ids.teamA}`, name)
          await waitForCss(web, '[aria-label="Manage"]')
          await contains(web, '1st Place')
          await teamHeroRests(web)
          const metrics = await evaluate(web, () => {
            const box = (node: Element | null): DOMRect => {
              if (node == null) throw new Error('Missing hero part')
              return node.getBoundingClientRect()
            }
            const words = document.querySelector<HTMLElement>(
              '[data-testid="team-hero-words"]'
            )
            if (words == null) throw new Error('No hero words')
            const texts = [...words.querySelectorAll('[dir="auto"]')]
            const reading = (says: (text: string) => boolean): DOMRect => {
              const found = texts.filter(node => says(String(node.textContent)))
              return box(found.length === 0 ? null : found[0])
            }
            const title = reading(text => text.startsWith('Winter Wolves '))
            const record = reading(text => text.endsWith(' played'))
            const button = document.querySelector('[aria-label="Manage"]')
            const gear = box(button)
            // What shows of it: its target lies over the pill before it.
            const disc = box(button === null ? null : button.children[0])
            const badges = [
              ...document.querySelectorAll<HTMLElement>(
                '[data-testid="settings-pill-badge"]'
              )
            ].filter(node => node.textContent === '1st Place')
            // No `??` in the page: the test transform's helper is not there.
            const badge = box(badges.length === 0 ? null : badges[0])
            const tabs = box(
              document.querySelector('[aria-label="Team sections"]')
            )
            return {
              titleWidth: title.width,
              titleHeight: title.height,
              recordHeight: record.height,
              discX: disc.x,
              gearY: gear.y,
              gearRight: gear.right,
              badgeRight: badge.right,
              tabsY: tabs.y
            }
          })
          const shown = JSON.stringify({ kind, width, ...metrics })
          expect(metrics.titleWidth, shown).at.least(100)
          expect(metrics.titleHeight, shown).lessThan(
            kind === 'ordinary' ? 100 : 250
          )
          expect(metrics.recordHeight, shown).lessThan(50)
          expect(metrics.badgeRight, `badge clears gear: ${shown}`).at.most(
            metrics.discX
          )
          expect(metrics.gearRight, shown).at.most(width)
          expect(metrics.gearY, shown).lessThan(130)
          expect(
            metrics.tabsY,
            `tabs within the first screen: ${shown}`
          ).lessThan(600)
          await ctx.checkpoint(`team-hero-${kind}-${width}`, {
            expect: [{ text: '1st Place' }]
          })
        }
      }
    },
    'hero-gears': async ctx => {
      const opened = await openSettings(ctx, {
        emulation: { clock: '2027-04-10T17:00:00Z' }
      })
      const { web, ids, nonce, world } = opened
      for (const [name, path, text, gear, opens] of [
        [
          'team',
          `/groups/team/${ids.teamA}`,
          `Winter Wolves ${nonce}`,
          'Manage',
          'DETAILS'
        ],
        [
          'league',
          `/groups/league/${ids.leagueA}`,
          `Willow Woods ${nonce}`,
          'League settings',
          'DETAILS'
        ],
        [
          'division',
          `/groups/division/${ids.divisionA}`,
          `Winter Weekends ${nonce}`,
          'Division settings',
          'DETAILS'
        ],
        [
          'game-live',
          `/games/${ids.gameLive}?tab=info`,
          'Demo Field',
          'Event settings',
          'Game Settings'
        ],
        [
          'game-final',
          `/games/${ids.gameFinal}?tab=info`,
          'Demo Field',
          'Event settings',
          'Game Settings'
        ],
        [
          'player',
          `/players/${world.accounts.player.userId}?onTeam=${ids.teamA}`,
          world.accounts.player.displayName,
          'Player settings',
          'FIRST NAME'
        ]
      ] as const) {
        await go(opened, web, path, text)
        await waitForCss(web, `[aria-label="${gear}"]`)
        const metrics = await evaluate(
          web,
          (css: string) => {
            const box = document.querySelector(css)!.getBoundingClientRect()
            return { width: box.width, height: box.height }
          },
          `[aria-label="${gear}"]`
        )
        expect(metrics.width, `${gear} full touch target`).at.least(48)
        expect(metrics.height, `${gear} full touch target`).at.least(48)
        expect(await exists(web, '[role="tab"][aria-label="Settings"]')).equals(
          false
        )
        await ctx.checkpoint(`${name}-gear`, {
          expect: [{ text: `.*${literal(text)}.*` }]
        })
        await tap(web, gear)
        await contains(web, opens)
      }
    },
    'team-tiles': async ctx => {
      const opened = await openSettings(ctx, {
        emulation: { clock: '2027-04-10T17:00:00Z' }
      })
      const { web, ids, nonce, world } = opened
      const team = `Winter Wolves ${nonce}`
      // Winter Wolves' tile hashes its id.
      const tint = rgbOf(teamTint(ids.teamA))
      for (const [name, path, text] of [
        ['team-gear', `/groups/team/${ids.teamA}`, team],
        [
          'player-team-tiles',
          `/players/${world.accounts.player.userId}?onTeam=${ids.teamA}&tab=teams`,
          team
        ],
        ['home-team-tiles', '/', team],
        ['discovery-team-tiles', '/discover?kind=team', 'Discover'],
        [
          'standings-team-tiles',
          `/groups/division/${ids.divisionA}?tab=standings`,
          `Winter Weekends ${nonce}`
        ],
        [
          'team-settings-tile',
          `/groups/team/${ids.teamA}/settings`,
          'TEAM DETAILS'
        ]
      ] as const) {
        await go(opened, web, path, text)
        if (name === 'discovery-team-tiles') {
          // The search socket answers with the result row. The legacy module
          // typed "Winter" and waited for Orchard Owls to leave the list;
          // here the name carries the world's nonce, a word every team of
          // the world shares, so Orchard Owls is a match too and is listed
          // whenever it makes the engine's 20 teams (`PER_KIND`,
          // src/server/search/gather.ts), which turns on the stack's other
          // worlds. What the step reads is Winter Wolves' own row, drawn with
          // its tile.
          await fill(web, 'Search leagues, divisions, teams and people', team)
          await discoveryTile(opened, team, tint)
        }
        expect(
          await tileTints(opened),
          `${name} uses the team id tint`
        ).includes(tint)
        await ctx.checkpoint(name, { expect: [{ text: 'WW' }] })
      }
    },
    'event-gears': async ctx => {
      const opened = await openSettings(ctx, {
        emulation: { clock: '2027-04-10T17:00:00Z' }
      })
      const { web, ids } = opened
      for (const [id, title] of [
        [ids.meeting, 'Team meeting'],
        [ids.practice, 'Practice']
      ] as const) {
        await go(opened, web, `/games/${id}?tab=info`, title)
        await ctx.checkpoint(
          `${title === 'Practice' ? 'practice' : 'event'}-gear`,
          {
            expect: [{ text: `.*${title}.*` }]
          }
        )
        await tap(web, 'Event settings')
        await contains(web, 'Event Settings')
      }
    },
    'team-pickers': async ctx => {
      const opened = await openSettings(ctx, {
        emulation: { clock: '2027-04-10T17:00:00Z' }
      })
      const { web, ids, nonce } = opened
      const away = `Orchard Owls ${nonce}`
      const home = `Winter Wolves ${nonce}`
      await go(
        opened,
        web,
        `/groups/team/${ids.teamA}/create-game`,
        'Choose Away Team'
      )
      await near(web, 'Choose Away Team, Away')
      await web.m.tapOn({
        css: '[aria-label^="Choose Away Team,"]',
        timeout: 15000
      })
      await contains(web, 'Create Placeholder Team')
      await fill(web, 'Search all teams', away)
      await contains(web, away)
      await expectPlainPicker(opened)
      await ctx.checkpoint('team-picker-create', {
        expect: [{ text: '.*Create Placeholder Team.*' }]
      })
      // Choosing the team returns to the new game's draft at once.
      await tap(web, `Choose ${away}`)
      await waitForCss(web, `[aria-label="${away}, Away"]`)
      await go(
        opened,
        web,
        `/games/${ids.gameScheduled}/settings`,
        'Game Settings'
      )
      await near(web, `${home}, Home`)
      await tap(web, `${home}, Home`)
      await contains(web, 'Create Placeholder Team')
      await expectPlainPicker(opened)
      await ctx.checkpoint('team-picker-edit', {
        expect: [{ text: '.*Create Placeholder Team.*' }]
      })
      // The current team is selected for assistive technology, with no radio.
      expect(
        await evaluate(
          web,
          (css: string) =>
            document.querySelector(css)!.getAttribute('aria-selected'),
          `[data-testid="team-result-${ids.teamA}"]`
        )
      ).equals('true')
      await tap(web, `Choose ${home}`)
      await waitForCss(web, `[aria-label="${home}, Home"]`)
    },
    'initials-preview': async ctx => {
      const opened = await openSettings(ctx)
      const { web, ids } = opened
      for (const kind of ['team', 'division', 'league'] as const) {
        const noun = kind[0].toUpperCase() + kind.slice(1)
        const parent =
          kind === 'team'
            ? `?parentKind=division&parentId=${ids.divisionA}`
            : ''
        await go(opened, web, `/create/${kind}${parent}`, `Create ${noun}`)
        await fill(web, `${noun} name`, 'Winter Wolves')
        await tap(web, 'Continue')
        if (kind === 'division') {
          const label = await evaluate(web, () =>
            [...document.querySelectorAll<HTMLElement>('[role="radio"]')]
              .map(node => {
                const named = node.getAttribute('aria-label')
                return named === null
                  ? node.textContent === null
                    ? ''
                    : node.textContent
                  : named
              })
              .find(text => /^(Spring|Summer|Fall|Winter) 20/.test(text))
          )
          expect(label, 'division preset exists').not.equals(undefined)
          await tap(web, label!, 'radio')
        } else if (
          await exists(web, '[aria-label="Location not set, Add a city"]')
        ) {
          // Any city will do: the stand-in's own answer, Springfield.
          await tap(web, 'Location not set, Add a city')
          await fill(web, 'City', 'spr')
          await web.m.tapOn({
            css: '[aria-label^="Choose Springfield,"]',
            timeout: 10000
          })
          await tap(web, 'Save')
        }
        await tap(web, 'Continue')
        await tap(web, 'Use initials')
        await expectFilledInitials(opened)
        await ctx.checkpoint(`${kind}-wide-initials`, {
          expect: [{ text: 'Use initials' }]
        })
        if (kind === 'division') {
          await tap(web, 'Previous step')
          await tap(web, 'Previous step')
          await fill(web, 'Division name', 'W')
          await tap(web, 'Continue')
          await tap(web, 'Continue')
          await tap(web, 'Use initials')
          await expectFilledInitials(opened)
          await ctx.checkpoint('single-initial-preview', {
            expect: [{ text: 'Use initials' }]
          })
        }
      }
    }
  }
})
