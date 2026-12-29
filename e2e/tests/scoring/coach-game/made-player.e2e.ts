import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { typeIntoField } from '../../../core/typeInto'
import { appFetchThroughWindow } from '../../../rigs/appFetch'
import { PLAYER_ENTRY, PLAYER_FORM } from '../../../rigs/appFieldIds'
import { clearSignInLimits } from '../../../rigs/coach/coachApp'
import { signInByCookie } from '../../../rigs/cookieSignIn'
import { cutNetwork, holdSearchSockets } from '../../../rigs/networkCut'
import { withReader } from '../../../rigs/readerSession'
import {
  normalMotion,
  rest,
  sampleStep,
  slowMotion,
  startFilm
} from '../../../rigs/scoring/motionSteps'

/**
 * A player just created on a game's rosters, on the scoring screen and on
 * Coach Game, in the runner's browser at an iPhone's 402×874: his card opens
 * him while his create still waits, once it has landed, and with no signal,
 * and nothing ever says he does not exist. Listed once, with the jersey
 * saved for him, and saved in the lineup by the server's own id.
 */

/** What the app says of somebody who does not exist. */
const NOBODY = [
  'Profile not available',
  'This player is not on this team\u2019s roster.'
]

interface Made {
  ctx: HarnessContext
  web: WebSession
  world: FixtureManifest
  client: any
}

interface Person {
  first: string
  last: string
  /** As his card names him: a coach reads his players' names whole. */
  name: string
  jersey: string
}
const JETER: Person = {
  first: 'Derek',
  last: 'Jeter',
  name: 'Derek Jeter',
  jersey: '7'
}
const BRETT: Person = {
  first: 'George',
  last: 'Brett',
  name: 'George Brett',
  jersey: '5'
}
const GRIFFEY: Person = {
  first: 'Ken',
  last: 'Griffey',
  name: 'Ken Griffey',
  jersey: '24'
}

/** Past Clayton K, the Falcons' player before any is made, who wears 22. */
const PAST = '42'

async function begin(ctx: HarnessContext, path: string): Promise<Made> {
  const world = await ctx.fixture('existing-player')
  await clearSignInLimits(ctx)
  const web = withReader(await ctx.browser({ width: 402, height: 874 }))
  web.page.setDefaultTimeout(30000)
  const token = await signInByCookie(ctx, web.m, world.accounts.coach)
  const { TeamStationClient } = await import('../../../../src/common/api')
  const client = new TeamStationClient({
    baseUrl: `${ctx.stack.origin}/api/v1`,
    token,
    requestDeadlineMs: 60000
  })
  await web.m.openLink({
    link: `${ctx.stack.origin}/games/${world.ids.game}${path.replace('<Falcons>', world.ids.falcons)}`
  })
  return { ctx, web, world, client }
}

const shownLabel = (label: string): string =>
  `[aria-label="${label}"]:not([aria-hidden="true"] *)`

/** The cards of `who` on the Roster tab, by the start of their label. */
const cardOf = (who: Person): string =>
  `[data-testid="Edit roster players"] [aria-label^="${who.name}, "][aria-label$="edit settings"]`

async function tap({ web }: Made, css: string): Promise<void> {
  await web.m.tapOn({ css, timeout: 20000 })
}

async function shot({ ctx, web }: Made, name: string): Promise<void> {
  // A page or a sheet slides in: let it land.
  await rest()
  await web.m.takeScreenshot({ path: ctx.artifact(name) })
}

async function waitText({ web }: Made, text: string): Promise<void> {
  await web.page.waitForFunction(
    (wanted: string) => document.body.innerText.includes(wanted),
    { timeout: 30000 },
    text
  )
}

/** Creates `who` from the roster, and waits for his card. */
async function create(made: Made, who: Person): Promise<void> {
  const { m, page } = made.web
  await tap(made, shownLabel('Create Player'))
  await page.waitForSelector(shownLabel('First Name'))
  await typeIntoField(m, PLAYER_ENTRY.firstName, who.first)
  await typeIntoField(m, PLAYER_ENTRY.lastName, who.last)
  await typeIntoField(m, PLAYER_ENTRY.jersey, who.jersey)
  await tap(
    made,
    '[aria-label="Create Player"]:not([data-testid="Edit roster players"] *)'
  )
  await page.waitForSelector(shownLabel('First Name'), { hidden: true })
  await page.waitForSelector(cardOf(who))
  await rest()
}

/** The entry of `who` on the server's roster, if it has him. */
async function onServer(
  { client, world }: Made,
  who: Person
): Promise<{ userId: string; gumboId: number; jersey: string } | undefined> {
  const rows = await client.roster(world.ids.falcons, {
    includeFullNames: true
  })
  return rows.find((row: any) => row.nameDetails?.lastName === who.last)
}

async function waitServer(
  made: Made,
  who: Person,
  jersey: string
): Promise<{ userId: string; gumboId: number }> {
  const end = Date.now() + 90000
  for (;;) {
    const row = await onServer(made, who)
    if (row?.jersey === jersey) return row
    if (Date.now() > end)
      throw new Error(`the server has no ${who.last} with ${jersey}`)
    await new Promise(resolve => setTimeout(resolve, 500))
  }
}

/** What the app's offline line says under a page. */
const OFFLINE = "Offline. Edits will send when you're back online."

/**
 * Opens `who` from the card, takes `picture`, and hears nobody say they are
 * not there. No failure's toast, which is red, stands over their form either:
 * a read that cannot succeed yet is no news.
 */
async function openCard(
  made: Made,
  who: Person,
  picture?: string
): Promise<void> {
  await tap(made, cardOf(who))
  // The page tries its reads again before it says anything.
  const heard = await made.web.page.evaluate(
    async (phrases: string[]) =>
      await new Promise<string[]>(resolve => {
        const end = Date.now() + 6000
        const look = (): void => {
          const said = phrases.filter(phrase =>
            document.body.innerText.includes(phrase)
          )
          for (const toast of document.querySelectorAll(
            '[data-testid="notice-toast"] [role="alert"]'
          )) {
            const [red, green, blue] = getComputedStyle(toast.parentElement!)
              .backgroundColor.match(/[\d.]+/g)!
              .map(Number)
            if (red > green + 60 && red > blue + 60)
              said.push(`red toast: ${String(toast.textContent)}`)
          }
          if (said.length > 0 || Date.now() > end) resolve(said)
          else setTimeout(look, 50)
        }
        look()
      }),
    NOBODY
  )
  if (picture != null) await shot(made, picture)
  expect(heard, `said of ${who.last}`).deep.equals([])
  await made.web.page.waitForSelector('[data-testid="playerFormJersey"]')
}

/** Opens `who`, whom the server has: his name, and his jersey to edit. */
async function openLanded(
  made: Made,
  who: Person,
  picture?: string
): Promise<void> {
  await openCard(made, who, picture)
  await made.web.page.waitForSelector('[data-testid="playerFormJersey"]')
  await waitText(made, who.last)
}

async function saveJersey(made: Made, jersey: string): Promise<void> {
  await typeIntoField(made.web.m, PLAYER_FORM.jersey, jersey)
  await tap(made, shownLabel('Save'))
}

/** The Roster tab's players in order, as their cards are labelled. */
async function cards({ web }: Made): Promise<string[]> {
  return await web.page.$$eval(
    '[data-testid="Edit roster players"] [aria-label$="edit settings"]',
    nodes =>
      nodes
        .map(node => ({
          top: node.getBoundingClientRect().top,
          label: String(node.getAttribute('aria-label'))
        }))
        .sort((a, b) => a.top - b.top)
        .map(({ label }) => label.split(', ').slice(0, 2).join(' '))
  )
}

/** Waits until his card is below Clayton K's, or above it. */
async function waitOrder(
  { web }: Made,
  who: Person,
  jersey: string,
  last: boolean
): Promise<void> {
  await web.page.waitForFunction(
    (start: string, below: boolean) => {
      const rows = [
        ...document.querySelectorAll(
          '[data-testid="Edit roster players"] [aria-label$="edit settings"]'
        )
      ].map(node => ({
        label: String(node.getAttribute('aria-label')),
        top: node.getBoundingClientRect().top
      }))
      const his = rows.find(row => row.label.startsWith(start))
      const other = rows.find(row => row.label.includes('jersey 22'))
      return (
        his != null &&
        other != null &&
        (below ? his.top > other.top : his.top < other.top)
      )
    },
    { timeout: 30000 },
    `${who.name}, jersey ${jersey},`,
    last
  )
}

/** Holds the open page's requests for `path` until they are released. */
async function holdReads(
  { web: { page } }: Made,
  path: string
): Promise<{
  /** Waits until at least one is held. */
  caught: () => Promise<void>
  /** Lets those held go on, and every later one by. */
  release: () => Promise<void>
}> {
  await appFetchThroughWindow(page)
  await page.evaluate(`(() => {
    const real = window.fetch
    const held = []
    window.__heldReads = {
      any: () => held.length > 0,
      release: () => {
        window.fetch = real
        for (const go of held.splice(0)) go()
      }
    }
    window.fetch = (input, init) => {
      const go = () => real.call(window, input, init)
      const url = typeof input === 'string' ? input : String(input.url ?? input)
      return url.includes(${JSON.stringify(path)})
        ? new Promise(resolve => { held.push(() => { resolve(go()) }) })
        : go()
    }
    return true
  })()`)
  return {
    caught: async () => {
      const end = Date.now() + 15000
      while ((await page.evaluate('window.__heldReads.any()')) !== true) {
        if (Date.now() > end) throw new Error(`nothing asked for ${path}`)
        await new Promise(resolve => setTimeout(resolve, 50))
      }
    },
    release: async () => {
      await page.evaluate(
        '(() => { window.__heldReads.release(); return true })()'
      )
    }
  }
}

/** Puts `who` in the batting order: his row there shows `jersey`. */
async function inLineup(
  made: Made,
  who: Person,
  jersey: string,
  picture: string
): Promise<void> {
  await tap(made, '[role="tab"][aria-label="Lineup"]')
  await waitText(made, `#${jersey}`)
  await rest()
  const add = `[aria-label^="Add "][aria-label$=" to Lineup"][aria-label*="${who.last}"]`
  if ((await made.web.page.$(add)) != null) await tap(made, add)
  await made.web.page.waitForFunction(
    (last: string, number: string) =>
      [
        ...document.querySelectorAll(
          '[data-roster-target^="lineup-"][data-roster-player]'
        )
      ].filter(node => {
        const text = String(node.textContent)
        return text.includes(last) && text.includes(`#${number}`)
      }).length === 1,
    { timeout: 15000 },
    who.last,
    jersey
  )
  await shot(made, picture)
}

async function savedByHisId(made: Made, gumboId: number): Promise<void> {
  await tap(made, shownLabel('Save Rosters'))
  const end = Date.now() + 30000
  for (;;) {
    const { home } = await made.client.gameLineups(made.world.ids.game)
    const batters: Array<{ gumboId: number }> = home.current?.batters ?? []
    if (batters.length > 0) {
      expect(batters.map(row => row.gumboId)).includes(gumboId)
      return
    }
    if (Date.now() > end) throw new Error('the lineup was not saved')
    await new Promise(resolve => setTimeout(resolve, 500))
  }
}

/** Step 1: his create cannot leave the page, and every other request can. */
async function waiting(made: Made, picture: string): Promise<void> {
  await made.web.m.blockNetwork({ patterns: ['*/roster-players'] })
  await create(made, JETER)
  expect(await onServer(made, JETER), 'before the tap').equals(undefined)
  await openCard(made, JETER, picture)
  expect(await onServer(made, JETER), 'after the tap').equals(undefined)
}

/** Step 3: a second player made and opened with no signal. */
async function offline(made: Made, onPage: boolean): Promise<void> {
  await tap(made, '[role="tab"][aria-label="Roster"]')
  await cutNetwork(made.web.m, true)
  try {
    await create(made, GRIFFEY)
    await openCard(made, GRIFFEY)
    // With no failure told, the line under the page says why nothing sends.
    if (onPage)
      await made.web.page.waitForFunction(
        (line: string) =>
          [
            ...document.querySelectorAll('[data-testid="offlineBannerText"]')
          ].some(node => String(node.textContent).startsWith(line)),
        { timeout: 15000 },
        OFFLINE
      )
  } finally {
    await cutNetwork(made.web.m, false)
  }
}

export default defineHarness({
  id: 'scoring/coach-game/made-player',
  title:
    'A player just created on a game’s rosters opens from his card, waiting, landed and offline, and is listed and saved once',
  kind: 'e2e',
  covers: [
    'src/app/sync/useOffline.ts',
    'src/app/sync/cachingClient.ts',
    'src/app/scoring/RosterEditor.tsx',
    'src/app/scoring/scoringRosterEdit.ts',
    'src/app/screens/CoachGameScreen.tsx',
    'src/app/screens/PlayerScreen.tsx',
    'src/app/screens/PlayerSettingsTab.tsx'
  ],
  stack: 'isolated',
  fixtures: ['existing-player'],
  exclusive: false,
  surfaces: {
    // The field draws in 3D behind the rosters: a GPU, so the Mac's Chrome.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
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
    scoring: async ctx => {
      const made = await begin(ctx, '/score')
      const { m, page } = made.web
      await page.waitForSelector(shownLabel('Open scoring menu'), {
        timeout: 60000
      })
      await holdSearchSockets(m)
      await tap(made, shownLabel('Open scoring menu'))
      await m.tapOn({ text: 'Set Team Rosters', timeout: 15000 })
      await page.waitForSelector(shownLabel('Save Rosters'))
      await tap(made, '[role="tab"][aria-label="Home Team"]')
      await tap(made, '[role="tab"][aria-label="Roster"]')
      const cut = await startFilm(ctx, m, 'made-player.mp4')
      const rosterReads = `/api/v1/teams/${made.world.ids.falcons}/roster`
      /**
       * Saves his jersey, goes back at once, and moves his card under `see`:
       * the rosters' read is held until `see` is looking.
       */
      const saveAndReturn = async (
        from: string,
        to: string,
        see: (act: () => Promise<void>) => Promise<unknown>
      ): Promise<void> => {
        const reads = await holdReads(made, rosterReads)
        try {
          await saveJersey(made, to)
          await waitText(made, 'Saved.')
          await m.back()
          await page.waitForSelector(cardOf(JETER))
          await reads.caught()
          expect(await cards(made), 'his card in its old place').includes(
            `${JETER.name} jersey ${from}`
          )
          await see(async () => {
            await reads.release()
            await waitOrder(made, JETER, to, Number(to) > 22)
          })
        } finally {
          await reads.release()
        }
      }
      try {
        // Landed with the rosters still open: nothing reads them again until
        // the scorer leaves them, so his row is as it was made.
        await create(made, BRETT)
        await waitServer(made, BRETT, BRETT.jersey)
        await openLanded(made, BRETT, 'scoring-tap.png')
        await m.back()
        await page.waitForSelector(cardOf(BRETT))
        await waiting(made, 'waiting-tap.png')
        await m.clearNetworkMocks()
        await waitServer(made, JETER, JETER.jersey)
        // The page opened before he landed, still open.
        await tap(made, shownLabel('Walk-up'))
        await waitText(made, 'No walk-up song yet')
        await shot(made, 'walkup.png')
        await m.back()
        await openLanded(made, JETER)
        await saveAndReturn(JETER.jersey, PAST, async act => {
          await act()
          await rest()
        })
        expect(await cards(made)).deep.equals([
          `${BRETT.name} jersey ${BRETT.jersey}`,
          'Clayton Kershaw jersey 22',
          `${JETER.name} jersey ${PAST}`
        ])
        await shot(made, 'one-card.png')
      } finally {
        await cut()
      }
      const { gumboId } = await waitServer(made, JETER, PAST)
      // The same move back, judged frame by frame, with nothing filming it.
      await openCard(made, JETER)
      await page.waitForSelector('[data-testid="playerFormJersey"]')
      await saveAndReturn(PAST, JETER.jersey, async act => {
        await slowMotion(page)
        await sampleStep(ctx, page, 'his card passes another', act)
        await normalMotion(page)
      })
      await waitServer(made, JETER, JETER.jersey)
      await inLineup(made, JETER, JETER.jersey, 'lineup-row.png')
      await offline(made, true)
      await m.back()
      await savedByHisId(made, gumboId)
    },

    'coach-game': async ctx => {
      const made = await begin(ctx, '/coach/<Falcons>')
      const { m, page } = made.web
      await page.waitForSelector(shownLabel('Save Rosters'), {
        timeout: 60000
      })
      await holdSearchSockets(m)
      await tap(made, '[role="tab"][aria-label="Roster"]')
      const close = async (): Promise<void> => {
        await tap(made, '[aria-modal="true"] [aria-label="Cancel"]')
        await page.waitForSelector('[aria-modal="true"]', { hidden: true })
      }
      await waiting(made, 'coach-waiting-tap.png')
      await m.clearNetworkMocks()
      const { gumboId } = await waitServer(made, JETER, JETER.jersey)
      await close()
      await openLanded(made, JETER, 'coach-tap.png')
      await saveJersey(made, PAST)
      await waitServer(made, JETER, PAST)
      await close()
      await waitOrder(made, JETER, PAST, true)
      expect(await cards(made)).deep.equals([
        'Clayton Kershaw jersey 22',
        `${JETER.name} jersey ${PAST}`
      ])
      await inLineup(made, JETER, PAST, 'coach-lineup-row.png')
      await savedByHisId(made, gumboId)
      await offline(made, false)
    }
  }
})
