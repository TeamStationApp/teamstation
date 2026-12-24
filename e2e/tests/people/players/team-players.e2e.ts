import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { readJson } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { expression } from '../../../core/webReads'
import { scriptLiteral } from '../../../rigs/pageScript'

/**
 * A team's players in the app theme, in a desktop browser on the stack's
 * web build: Player Settings on the shared player form, Team management's
 * rows for a coach, for a scorekeeper and while a save runs, Create Player
 * and Create Player and Add Another, and Add Player with no connection. Adding
 * an existing player from Add Player is
 * `people/add-existing/engine#team-settings`.
 */

const DESKTOP = { width: 1280, height: 900 }

/** A CSS selector for an element by its whole accessible name. */
function label(name: string): string {
  return `[aria-label="${name}"]`
}

async function tap(session: WebSession, name: string): Promise<void> {
  await session.m.tapOn({ css: label(name), timeout: 15000 })
}

/** Reads a value out of the page, by Mason's own step. Only reads. */
async function probe<T>(session: WebSession, script: string): Promise<T> {
  return await expression<T>(session, script)
}

/** The world's `role`, signed in through the real form, on `path`. */
async function openAs(
  ctx: HarnessContext,
  role: string,
  path: string
): Promise<WebSession> {
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  const session = await ctx.browser(DESKTOP)
  await session.m.openLink({ link: `${origin}/` })
  await ctx.signIn(role, session.m)
  await session.m.openLink({ link: `${origin}${path}` })
  return session
}

/** The API as the world's `role`: what they read at a path under `/api/v1`. */
async function apiReader(
  ctx: HarnessContext,
  world: FixtureManifest,
  role: string
): Promise<(path: string) => Promise<any>> {
  const { signInTestAccount } =
    await import('../../../../src/test/passwordFixtures')
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  const token = await signInTestAccount(
    `${origin}/api/v1`,
    world.accounts[role]
  )
  return async path =>
    await readJson(origin, `/api/v1${path}`, {
      headers: { authorization: `Bearer ${token}` }
    })
}

/** The API as the world's `role`: the team's roster as they read it. */
async function rosterReader(
  ctx: HarnessContext,
  world: FixtureManifest,
  role: string
): Promise<(teamId: string) => Promise<any[]>> {
  const read = await apiReader(ctx, world, role)
  return async teamId => (await read(`/teams/${teamId}/roster`)) as any[]
}

/** The titles of Team management's rows, in order. */
async function managementRows(session: WebSession): Promise<string[]> {
  return await probe<string[]>(
    session,
    `['Add Person to Team', 'Create Invite Link', 'Add Player', 'Create Player'].filter(title => document.body.innerText.split('\\n').some(line => line.trim() === title))`
  )
}

/** The least a row may be tall, in pixels: a comfortable press. */
const ROW_HEIGHT = 48

/**
 * The page's side of the management checks: `managementCard()` is the card
 * holding Create Player's row, a title's column sitting straight in its row.
 */
const MANAGEMENT_CARD = `const managementCard = () => {
  const title = [...document.querySelectorAll('*')].find(
    node => node.childElementCount === 0 && node.textContent === 'Create Player'
  )
  return title.parentElement.parentElement.parentElement
}`

/** What Team management's card holds, top to bottom: a row's title, or '' for a divider. */
async function managementParts(
  session: WebSession
): Promise<Array<{ title: string; height: number; drawn: boolean }>> {
  return await probe(
    session,
    `(() => { ${MANAGEMENT_CARD}
      return [...managementCard().children].map(node => ({
        title: node.textContent.replace('chevron_right', ''),
        height: node.getBoundingClientRect().height,
        drawn: getComputedStyle(node).backgroundColor !== 'rgba(0, 0, 0, 0)'
      })) })()`
  )
}

/** One hairline between each two of `titles`, none after the last, and each row tall enough. */
async function expectDivided(
  session: WebSession,
  titles: string[]
): Promise<void> {
  const parts = await managementParts(session)
  expect(parts.map(part => part.title)).deep.equals(
    titles.flatMap((title, index) => (index === 0 ? [title] : ['', title]))
  )
  for (const { title, height, drawn } of parts)
    if (title === '') {
      expect(height, 'a divider').within(0.5, 1.5)
      expect(drawn, 'a divider has its colour').equals(true)
    } else expect(height, title).at.least(ROW_HEIGHT)
}

/** Team management's rows at one moment: how many have a chevron, and how many are locked. */
interface RowsSeen {
  chevrons: number
  locked: number
}

/**
 * Notes Team management's rows now and at every change of the page, until
 * `rowsSeen` reads them: a chevron missing for one frame is in the list.
 */
async function watchRows(session: WebSession): Promise<void> {
  await session.m.evalBrowserScript({
    script: `${MANAGEMENT_CARD}
      const seen = (window.managementRowsSeen = [])
      const note = () => {
        const card = managementCard()
        const now = {
          chevrons: card.textContent.split('chevron_right').length - 1,
          locked: card.querySelectorAll('[role="button"][aria-disabled="true"]').length
        }
        const last = seen[seen.length - 1]
        if (last === undefined || last.chevrons !== now.chevrons || last.locked !== now.locked)
          seen.push(now)
      }
      note()
      new MutationObserver(note).observe(document.body, {
        attributes: true, childList: true, characterData: true, subtree: true
      })
      return 'watching'`
  })
}

async function rowsSeen(session: WebSession): Promise<RowsSeen[]> {
  return await probe<RowsSeen[]>(session, 'window.managementRowsSeen')
}

/**
 * Keeps the page waiting for the body of every answer from here, until
 * `releaseAnswers()` is called in it. A Mason browser takes a `latency`
 * without slowing anything, and cannot delay a mocked answer.
 */
async function holdAnswers(session: WebSession): Promise<void> {
  await session.m.evalBrowserScript({
    script: `
      const released = new Promise(resolve => { window.releaseAnswers = resolve })
      for (const name of ['text', 'json']) {
        const real = Response.prototype[name]
        Response.prototype[name] = function () {
          return released.then(() => real.call(this))
        }
      }
      return 'held'`
  })
}

/** A second of the page as it is, for the film. */
const rest = async (): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, 1000))
}

/**
 * Renames the team and saves, on film, with the answer held for a second: the
 * rows lock and open again, and keep their chevrons throughout.
 */
async function saveName(
  ctx: HarnessContext,
  session: WebSession,
  before: string,
  added: string
): Promise<void> {
  const { m } = session
  await tap(session, 'Name')
  await m.pressKey({ key: 'End' })
  await m.inputText({ text: added })
  expect(
    await probe<string>(
      session,
      `document.querySelector(${scriptLiteral(label('Name'))}).value`
    )
  ).equals(before + added)
  // Save name and the rows, both in the window.
  await m.evalBrowserScript({
    script: `${MANAGEMENT_CARD}
      managementCard().scrollIntoView({ block: 'end' })
      return 'scrolled'`
  })
  await m.waitForAnimationToEnd()
  await watchRows(session)
  await holdAnswers(session)
  await recordScreen(m, ctx.runDir, 'team-management-save', async () => {
    await rest()
    await m.tapOn({ text: 'Save name', timeout: 15000 })
    await rest()
    // Still saving: the answer is held, so the rows wait on film.
    expect((await rowsSeen(session)).at(-1)).deep.equals({
      chevrons: 4,
      locked: 4
    })
    await m.evalBrowserScript({
      script: `window.releaseAnswers(); return 'released'`
    })
    await m.assertVisible({ text: 'Name saved', timeout: 30000 })
    await rest()
  })
  expect(await rowsSeen(session), 'the rows, through the save').deep.equals([
    { chevrons: 4, locked: 0 },
    { chevrons: 4, locked: 4 },
    { chevrons: 4, locked: 0 }
  ])
}

export default defineHarness({
  id: 'people/players/team-players',
  title:
    "A team's players: Player Settings changes one field, Team management's rows follow the role, Create Player makes players, Add Player needs a connection",
  kind: 'e2e',
  covers: [
    'src/app/components/PlayerForm.tsx',
    'src/app/components/PositionFieldPicker.tsx',
    'src/app/screens/PlayerSettingsTab.tsx',
    'src/app/screens/ManagementCard.tsx',
    'src/app/screens/CreatePlayerScreen.tsx',
    'src/app/screens/AddPlayerScene.tsx',
    'src/server/routes/players.ts',
    'src/server/routes/teamMembers.ts',
    'src/server/routes/teams.ts'
  ],
  stack: 'isolated',
  fixtures: ['team-players'],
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
    // W11: Kershaw's throws change alone, on the two-column player form.
    'throws-only': async ctx => {
      const world = await ctx.fixture('team-players')
      const { team, kershaw } = world.ids
      const roster = await rosterReader(ctx, world, 'coach')
      const web = await openAs(
        ctx,
        'coach',
        `/players/${kershaw}?tab=settings&onTeam=${team}`
      )
      await web.m.assertVisible({
        css: '[data-testid="Player form"]',
        timeout: 60000
      })
      // The fields down the left, the positions on a field to the right.
      expect(
        await probe<boolean[]>(
          web,
          `(() => { const form = document.querySelector('[data-testid="Player form"]'); return [form.children.length === 2, form.children[0].querySelector('[aria-label="Jersey number"]') != null, form.children[1].querySelector('[data-testid="Position field"]') != null] })()`
        )
      ).deep.equals([true, true, true])
      expect(
        await probe<string | null>(
          web,
          `document.querySelector('[aria-label="Player position P"]').getAttribute('aria-selected')`
        )
      ).equals('true')
      expect(
        await probe<boolean>(
          web,
          `document.querySelector('[aria-label="Player position EH"]') == null`
        )
      ).equals(true)
      await ctx.checkpoint('player-settings-form', {
        expect: [{ text: 'Save' }]
      })
      const before = (await roster(team)).find(
        entry => entry.userId === kershaw
      )
      expect(before).to.include({ throws: 'left', bats: 'left', jersey: '22' })
      await tap(web, 'Throws Right')
      await tap(web, 'Save')
      await web.m.assertVisible({ text: 'Saved.', timeout: 15000 })
      await ctx.checkpoint('throws-saved', {
        expect: [{ text: 'Saved.' }],
        readBack: async () => {
          const after = (await roster(team)).find(
            entry => entry.userId === kershaw
          )
          expect(after).to.include({
            throws: 'right',
            bats: 'left',
            jersey: '22'
          })
          expect(after.positions).deep.equals(before.positions)
          expect(after.shortName).equals(before.shortName)
        }
      })
    },

    // W8: the coach sees all four Team management rows, the scorekeeper
    // only the player rows, each with a divider between its rows; and the
    // rows keep their chevrons while a name is saved.
    'management-rows': async ctx => {
      const world = await ctx.fixture('team-players')
      const settings = `/groups/team/${world.ids.team}/settings`
      const coach = await openAs(ctx, 'coach', settings)
      await coach.m.assertVisible({ text: 'TEAM MANAGEMENT', timeout: 60000 })
      expect(await managementRows(coach)).deep.equals([
        'Add Person to Team',
        'Create Invite Link',
        'Add Player',
        'Create Player'
      ])
      await ctx.checkpoint(
        'team-management-coach',
        {
          expect: [{ text: 'Create Invite Link' }],
          readBack: async () => {
            await expectDivided(coach, [
              'Add Person to Team',
              'Create Invite Link',
              'Add Player',
              'Create Player'
            ])
          }
        },
        coach.m
      )
      const read = await apiReader(ctx, world, 'coach')
      const nameNow = async (): Promise<string> =>
        (await read(`/teams/${world.ids.team}`)).group.name
      const before = await nameNow()
      await saveName(ctx, coach, before, ' II')
      await ctx.checkpoint(
        'team-name-saved',
        {
          expect: [{ text: 'Create Invite Link' }],
          readBack: async () => {
            expect(await nameNow()).equals(before + ' II')
          }
        },
        coach.m
      )
      const scorer = await openAs(ctx, 'scorer', settings)
      await scorer.m.assertVisible({ text: 'TEAM MANAGEMENT', timeout: 60000 })
      expect(await managementRows(scorer)).deep.equals([
        'Add Player',
        'Create Player'
      ])
      expect(await probe<string>(scorer, 'document.body.innerText')).includes(
        'Only a current administrator can change these settings.'
      )
      await ctx.checkpoint(
        'team-management-scorekeeper',
        {
          expect: [
            { text: 'Create Player' },
            { text: 'Create Invite Link', absent: true }
          ],
          readBack: async () => {
            await expectDivided(scorer, ['Add Player', 'Create Player'])
          }
        },
        scorer.m
      )
    },

    // W9: Create Player and Add Another makes Buehler, then Create Player
    // makes Muncy.
    'create-players': async ctx => {
      const world = await ctx.fixture('team-players')
      const { team } = world.ids
      const roster = await rosterReader(ctx, world, 'coach')
      const web = await openAs(ctx, 'coach', `/groups/team/${team}/settings`)
      await web.m.assertVisible({ text: 'TEAM MANAGEMENT', timeout: 60000 })
      await web.m.tapOn({ text: 'Create Player', timeout: 15000 })
      await web.m.assertVisible({
        css: '[data-testid="Player form"]',
        timeout: 15000
      })
      await ctx.checkpoint('create-player', {
        expect: [{ text: 'Create Player and Add Another' }]
      })
      const fill = async (field: string, value: string): Promise<void> => {
        await tap(web, field)
        await web.m.inputText({ text: value })
      }
      await fill('First name', 'Walker')
      await fill('Last name', 'Buehler')
      await fill('Jersey number', '21')
      await tap(web, 'Throws Right')
      await tap(web, 'Bats Right')
      await tap(web, 'Player position P')
      await tap(web, 'Create Player and Add Another')
      await web.m.assertVisible({
        text: '.*Created Walker Buehler.*',
        timeout: 15000
      })
      // The form starts again, at First name.
      expect(
        await probe<[string, string | null]>(
          web,
          `[document.querySelector('[aria-label="First name"]').value, document.activeElement && document.activeElement.getAttribute('aria-label')]`
        )
      ).deep.equals(['', 'First name'])
      await web.m.inputText({ text: 'Max' })
      await fill('Last name', 'Muncy')
      await fill('Jersey number', '13')
      await tap(web, 'Player position 3B')
      await tap(web, 'Create Player')
      await web.m.assertVisible({ text: 'TEAM MANAGEMENT', timeout: 15000 })
      expect(await probe<string>(web, 'document.body.innerText')).includes(
        'Created Max Muncy'
      )
      await ctx.checkpoint('created-players', {
        expect: [{ text: 'TEAM MANAGEMENT' }],
        readBack: async () => {
          // The coach reads the players they made in full, the public label beside.
          const players = await roster(team)
          const named = (name: string): any =>
            players.find(entry => entry.shortName === name)
          expect(named('Walker Buehler')).to.include({
            compactName: 'Walker B',
            jersey: '21',
            throws: 'right',
            bats: 'right'
          })
          expect(named('Walker Buehler').positions).deep.equals(['P'])
          expect(named('Max Muncy')).to.include({
            compactName: 'Max M',
            jersey: '13'
          })
          expect(named('Max Muncy').positions).deep.equals(['3B'])
        }
      })
    },

    // W12: with the server out of reach, Add Player says searching needs a
    // connection.
    'add-offline': async ctx => {
      const world = await ctx.fixture('team-players')
      const web = await openAs(
        ctx,
        'coach',
        `/groups/team/${world.ids.team}/settings`
      )
      await web.m.assertVisible({ text: 'TEAM MANAGEMENT', timeout: 60000 })
      await ctx.checkpoint('team-management', {
        expect: [{ text: 'Add Player' }]
      })
      // The app reaches the API on the stack's origin under /api/. From
      // here a checkpoint would read the browser's own offline errors as
      // the app's, so the checks are the driver's.
      await web.m.blockNetwork({ patterns: ['*/api/*'] })
      await web.m.setNetworkConditions({ offline: true })
      // Add Player searches over the search socket it opens on arrival
      // (`useRosterCandidates`), and it says searching needs a connection
      // once that socket fails. Neither of the above reaches a WebSocket:
      // `blockNetwork` is the Fetch domain, and Chromium's emulated offline
      // leaves WebSocket handshakes alone (with both on, the socket
      // connected and listed the candidates). So the page's search sockets
      // fail from here as a lost connection fails them: each one opened is
      // closed before its handshake ends, which a browser reports as
      // `error` and then `close` (1006), and so is each reconnect.
      await web.m.evalBrowserScript({
        script: `
          const Real = window.WebSocket
          function Unreachable(url, protocols) {
            const socket = protocols === undefined ? new Real(url) : new Real(url, protocols)
            if (String(url).indexOf('/api/v1/search') >= 0) socket.close()
            return socket
          }
          Unreachable.prototype = Real.prototype
          for (const name of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'])
            Object.defineProperty(Unreachable, name, { value: Real[name] })
          window.WebSocket = Unreachable
          return 'search sockets cut'
        `
      })
      await web.m.tapOn({ text: 'Add Player', timeout: 15000 })
      await web.m.assertVisible({
        text: 'Searching needs a connection.',
        timeout: 30000
      })
    }
  }
})
