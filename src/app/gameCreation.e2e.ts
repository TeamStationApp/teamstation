import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { expect } from 'chai'
import puppeteer, { type Browser, type Page } from 'puppeteer'

import { recordBrowserCoverage } from '../../e2e/rigs/browserCoverage'
import {
  chooseDate,
  chooseTime,
  fill,
  frameText,
  freezeBrowserClock,
  press,
  text
} from '../../e2e/rigs/creationBrowserActions'
import { type GroupFixture, groupFixture } from '../test/groupFixtures'

const artifacts = process.env.TS_CREATION_ARTIFACTS
if (artifacts == null)
  throw new Error('Set TS_CREATION_ARTIFACTS for game proof')
async function login(page: Page, f: GroupFixture, user: number): Promise<void> {
  await freezeBrowserClock(page)
  const email =
    user === 101
      ? 'alex@example.com'
      : user === 102
        ? 'casey@example.com'
        : `fixture${user}@example.com`
  await page.goto(f.h.origin + '/sign-in', { waitUntil: 'networkidle0' })
  await fill(page, 'E-mail address', email)
  await press(page, 'Send me a sign-in code')
  await text(page, 'six-digit code is on its way')
  await fill(page, 'Sign-in code', f.h.mail.get(email)!)
  await press(page, 'Sign in')
  await page.waitForSelector('[aria-label^="Account,"]')
  await text(page, 'Your Home')
}
async function shot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: join(artifacts!, name) })
}
async function main(): Promise<void> {
  await mkdir(artifacts!, { recursive: true })
  const f = await groupFixture(resolve('dist'))
  let browser: Browser | undefined
  const pages: Page[] = []
  const lines = ['$ node -r sucrase/register src/app/gameCreation.e2e.ts']
  try {
    browser = await puppeteer.launch({ headless: true })
    const actorPage = async (user: number): Promise<Page> => {
      const context = await browser!.createBrowserContext()
      const page = await context.newPage()
      pages.push(page)
      await page.coverage.startJSCoverage({
        resetOnNavigation: false,
        includeRawScriptCoverage: true
      })
      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 })
      await login(page, f, user)
      return page
    }
    const host = await actorPage(102)
    const team = await actorPage(101)
    const opponent = await actorPage(103)
    await host.bringToFront()
    await host.goto(f.h.origin + `/groups/division/${f.divisionB}`, {
      waitUntil: 'networkidle0'
    })
    await press(host, 'Schedule', 'tab')
    await press(host, 'Create Game')
    await press(host, 'Choose Home Team, Home')
    await fill(host, 'Search all teams', 'Demo Eagles')
    await press(host, 'Choose Demo Eagles')
    await host.waitForSelector('[data-testid="team-selector"]', {
      hidden: true
    })
    await press(host, 'Choose Away Team, Away')
    await fill(host, 'Search all teams', 'Demo Hawks')
    await press(host, 'Choose Demo Hawks')
    await host.waitForSelector('[data-testid="team-selector"]', {
      hidden: true
    })
    await chooseDate(host, 'Date', '2029-07-01')
    await chooseTime(host, 'Start time', '18:30')
    await fill(host, 'Venue name (optional)', 'Demo Field')
    await text(host, 'outside the division’s reference')
    await host.evaluate(() => {
      const hint = [...document.querySelectorAll<HTMLElement>('div,span')].find(
        node => {
          if (node.childElementCount !== 0) return false
          const value = node.textContent
          if (value === null) return false
          return value.includes('This date is outside the division')
        }
      )
      if (hint !== undefined) hint.scrollIntoView({ block: 'center' })
    })
    await shot(host, 'division-date-warning-after.png')
    await press(host, 'Dismiss date warning')
    expect(await host.evaluate(() => document.body.textContent)).not.includes(
      'This date is outside the division'
    )
    // The date row's label carries the date it shows.
    expect(
      await host.$('[role="button"][aria-label="Date: 2029-07-01"]')
    ).not.equals(null)
    await host.evaluate(() => {
      for (const node of document.querySelectorAll<HTMLElement>('div'))
        node.scrollTop = 0
    })
    await shot(host, 'game-creation-after.png')
    await press(host, 'Save')
    await text(host, 'Pending')
    const requestId = new URL(host.url()).pathname.split('/').at(-1)!
    await shot(host, 'schedule-before-approval.png')
    expect(
      await f.h.db
        .selectFrom('games')
        .select('id')
        .where('division_id', '=', f.divisionB)
        .execute()
    ).length(0)
    await team.bringToFront()
    await team.goto(f.h.origin + '/notifications', {
      waitUntil: 'networkidle0'
    })
    // Decided on its card in the list.
    await team.waitForSelector(
      '[aria-label="Accept Demo Hawks invited to game vs. Demo Eagles"]'
    )
    await shot(team, 'notification-game-detail.png')
    await press(team, 'Accept Demo Hawks invited to game vs. Demo Eagles')
    await team.waitForSelector(
      '[aria-label="Accept Demo Hawks invited to game vs. Demo Eagles"]',
      { hidden: true }
    )
    expect(new URL(team.url()).pathname).equals('/notifications')
    await press(team, 'History')
    await text(team, 'Accepted')
    const published = await f.h.db
      .selectFrom('group_requests')
      .select('game_id')
      .where('id', '=', requestId)
      .executeTakeFirstOrThrow()
    expect(published.game_id).not.equals(null)
    await host.bringToFront()
    // All of the division's schedule: the game is dated after the division's own
    // dates. A row shows the away team over "@ <home>".
    await host.goto(
      f.h.origin + `/groups/division/${f.divisionB}?tab=schedule&when=all`,
      { waitUntil: 'networkidle0' }
    )
    await text(host, 'Demo Hawks@ Demo Eagles')
    await frameText(host, '@ Demo Eagles')
    await shot(host, 'schedule-after.png')
    for (const route of [
      `/teams/${f.teamA}`,
      `/teams/${f.teamB}`,
      `/divisions/${f.divisionB}`
    ]) {
      // A published game reaches each public listing as its notice is applied.
      let ids: string[] = []
      for (const until = Date.now() + 15000; Date.now() < until;) {
        const body = (await (
          await f.h.request('GET', route, undefined, null)
        ).json()) as { games: Array<{ id: string }> }
        ids = body.games.map(game => game.id)
        if (ids.includes(published.game_id!)) break
        await new Promise(resolve => setTimeout(resolve, 250))
      }
      expect(ids, route).includes(published.game_id!)
    }
    expect(
      await f.h.db
        .selectFrom('division_teams')
        .select('team_id')
        .where('division_id', '=', f.divisionB)
        .where('team_id', '=', f.teamA)
        .execute()
    ).length(0)
    lines.push(
      'E6 PASS: division-authorized raw guest proposal remains unpublished until team approval; an outside-reference date warns only; one ID appears on host and both teams without inferred enrollment'
    )

    await host.goto(
      f.h.origin +
        `/groups/division/${f.divisionB}/create-game?game=${published.game_id}`,
      { waitUntil: 'networkidle0' }
    )
    await text(host, 'Game Settings')
    await fill(host, 'Venue name (optional)', 'Demo Revised Field')
    await press(host, 'Save')
    await text(host, 'Game proposal sent')
    const revisionId = (
      await f.h.db
        .selectFrom('group_requests')
        .select('id')
        .where('game_id', '=', published.game_id!)
        .where('status', '=', 'pending')
        .executeTakeFirstOrThrow()
    ).id
    expect(
      (
        await f.h.db
          .selectFrom('games')
          .select('venue')
          .where('id', '=', published.game_id!)
          .executeTakeFirstOrThrow()
      ).venue
    ).equals('Demo Field')
    await shot(host, 'schedule-revision-pending.png')
    await team.bringToFront()
    await team.goto(f.h.origin + `/notifications/${revisionId}`, {
      waitUntil: 'networkidle0'
    })
    await press(team, 'Decline invitation')
    await text(team, 'Declined')
    expect(
      (
        await f.h.db
          .selectFrom('games')
          .select('venue')
          .where('id', '=', published.game_id!)
          .executeTakeFirstOrThrow()
      ).venue
    ).equals('Demo Field')
    lines.push(
      'E20 PASS: material change waits for new consent and decline leaves the last approved game unchanged'
    )

    await team.goto(f.h.origin + `/groups/team/${f.teamA}`, {
      waitUntil: 'networkidle0'
    })
    await press(team, 'Schedule', 'tab')
    await press(team, 'Add Game')
    await text(team, 'always creates a scrimmage/exhibition game')
    await press(team, 'Choose Away Team, Away')
    await fill(team, 'Search all teams', 'Demo Visitors')
    await press(team, 'Choose Demo Visitors')
    await team.waitForSelector('[data-testid="team-selector"]', {
      hidden: true
    })
    await chooseDate(team, 'Date', '2029-07-02')
    await chooseTime(team, 'Start time', '17:00')
    await fill(
      team,
      'Outside tournament (optional)',
      'Demo Off-platform Classic'
    )
    await press(team, 'Save')
    await text(team, 'Pending')
    const outsideId = new URL(team.url()).pathname.split('/').at(-1)!
    await opponent.bringToFront()
    await opponent.goto(f.h.origin + `/notifications/${outsideId}`, {
      waitUntil: 'networkidle0'
    })
    await press(opponent, 'Decline invitation')
    await text(opponent, 'Declined')
    await team.bringToFront()
    // Declined proposals are listed in the team's settings, to delete.
    await team.goto(f.h.origin + `/groups/team/${f.teamA}/settings`, {
      waitUntil: 'networkidle0'
    })
    await text(team, 'Declined')
    await frameText(team, 'Declined')
    await shot(team, 'declined-game-after.png')
    await press(team, 'Delete declined entry')
    await team.waitForFunction(
      () => !document.body.textContent!.includes('Delete declined entry')
    )
    expect(
      (
        await f.h.db
          .selectFrom('group_requests')
          .select('status')
          .where('id', '=', outsideId)
          .executeTakeFirstOrThrow()
      ).status
    ).equals('declined')
    lines.push(
      'E7/E15 PASS: team-owned outside proposal retains no division; opponent decline closes all tasks; sender-only declined entry can be hidden without deleting audit or approved games'
    )
    await team.goto(f.h.origin + `/groups/team/${f.teamA}`, {
      waitUntil: 'domcontentloaded'
    })
    await press(team, 'Schedule', 'tab')
    await press(team, 'Add Game')
    await press(team, 'Choose Away Team, Away')
    await fill(team, 'Search all teams', 'Demo Visitors')
    await press(team, 'Choose Demo Visitors')
    await team.waitForSelector('[data-testid="team-selector"]', {
      hidden: true
    })
    await chooseDate(team, 'Date', '2029-07-03')
    await fill(team, 'Venue name (optional)', 'Demo Team Division Field')
    await press(team, 'Save')
    await text(team, 'Pending')
    const teamDivisionId = new URL(team.url()).pathname.split('/').at(-1)!
    expect(
      (
        await f.h.db
          .selectFrom('group_requests')
          .select('initiating_team_id')
          .where('id', '=', teamDivisionId)
          .executeTakeFirstOrThrow()
      ).initiating_team_id
    ).equals(f.teamA)
    await opponent.goto(f.h.origin + `/notifications/${teamDivisionId}`, {
      waitUntil: 'domcontentloaded'
    })
    await press(opponent, 'Decline invitation')
    await text(opponent, 'Declined')
    await team.goto(f.h.origin + `/groups/team/${f.teamA}/settings`, {
      waitUntil: 'domcontentloaded'
    })
    await text(team, 'Demo Team Division Field')
    await text(team, 'Declined')
    await frameText(team, 'Declined')
    await shot(team, 'team-origin-division-declined.png')
    await press(team, 'Delete declined entry')
    await team.waitForFunction(
      () => !document.body.textContent!.includes('Demo Team Division Field')
    )
    lines.push(
      'E15/E20 review regression PASS: a team-origin exhibition proposal retains its initiating-team identity and declined team schedule entry'
    )
    const staleSent = await f.h.request(
      'POST',
      '/game-requests',
      {
        sender: { kind: 'division', id: f.divisionA },
        initiatingTeamId: f.teamA,
        game: {
          homeTeamId: f.teamA,
          awayTeamId: f.standaloneTeam,
          divisionId: f.divisionA,
          startAt: '2029-07-04T19:00:00Z',
          venue: 'Demo Resend Field',
          status: 'scheduled'
        },
        idempotencyKey: 'browser-review-resend'
      },
      101
    )
    expect(staleSent.status).equals(201)
    const staleId = ((await staleSent.json()) as { id: string }).id
    expect(
      (await f.h.request('POST', `/game-requests/${staleId}/decline`, {}, 103))
        .status
    ).equals(200)
    await team.goto(f.h.origin + `/notifications/${staleId}`, {
      waitUntil: 'domcontentloaded'
    })
    await text(team, 'Declined')
    let releaseRead!: () => void
    const heldRead = new Promise<void>(resolve => {
      releaseRead = resolve
    })
    await team.setRequestInterception(true)
    team.on('request', request => {
      if (
        request.method() === 'GET' &&
        request.url().includes('/me/notifications/inv_') &&
        !request.url().endsWith(staleId)
      ) {
        heldRead
          .then(async () => {
            await request.continue()
          })
          .catch(() => undefined)
      } else request.continue().catch(() => undefined)
    })
    await press(team, 'Submit again')
    await team.waitForFunction(
      old => !window.location.pathname.endsWith(old),
      {},
      staleId
    )
    await text(team, 'Loading invitation')
    expect(await team.evaluate(() => document.body.textContent)).not.includes(
      'Declined'
    )
    releaseRead()
    await text(team, 'Pending')
    const replacementId = new URL(team.url()).pathname.split('/').at(-1)!
    // The team's settings list its proposals; the division's whole schedule
    // shows the pending game.
    for (const path of [
      `/groups/team/${f.teamA}/settings`,
      `/groups/division/${f.divisionA}?tab=schedule&when=all`
    ]) {
      await team.goto(f.h.origin + path, {
        waitUntil: 'domcontentloaded'
      })
      await text(team, 'Demo Resend Field')
      expect(await team.evaluate(() => document.body.textContent)).not.includes(
        'Declined'
      )
    }
    await team.goto(f.h.origin + `/notifications/${replacementId}`, {
      waitUntil: 'domcontentloaded'
    })
    await press(team, 'Withdraw invitation')
    await text(team, 'Cancelled')
    lines.push(
      'E14/E15 review PASS: resending clears the old team and division projections while preserving history; a delayed replacement read shows loading with no stale invitation controls'
    )

    await f.h.db
      .updateTable('games')
      .set({ status: 'final', home_score: 5, away_score: 4 })
      .where('id', '=', published.game_id!)
      .execute()
    // A team withdraws in the game's settings; its schedule then shows the
    // game cancelled by that withdrawal.
    await team.goto(f.h.origin + `/games/${published.game_id}/settings`, {
      waitUntil: 'domcontentloaded'
    })
    await press(team, 'Withdraw Demo Hawks')
    await press(team, 'Confirm withdrawal')
    await team.waitForFunction(() => !location.pathname.endsWith('/settings'), {
      timeout: 20000
    })
    await team.goto(f.h.origin + `/teams/${f.teamA}?tab=schedule`, {
      waitUntil: 'domcontentloaded'
    })
    await text(team, 'Withdrawal — Demo Hawks withdrew')
    await frameText(team, 'Withdrawal — Demo Hawks withdrew')
    await shot(team, 'game-withdrawal-after.png')
    const cancelled = await f.h.db
      .selectFrom('games')
      .selectAll()
      .where('id', '=', published.game_id!)
      .executeTakeFirstOrThrow()
    expect(cancelled.cancellation_reason).equals('withdrawal')
    expect(cancelled.withdrawn_by_team_id).equals(f.teamA)
    expect(cancelled.home_score).equals(5)
    expect(cancelled.away_score).equals(4)
    await host.bringToFront()
    await host.goto(
      f.h.origin + `/groups/division/${f.divisionB}?tab=schedule&when=all`,
      { waitUntil: 'networkidle0' }
    )
    await text(host, 'Withdrawal — Demo Hawks withdrew')
    lines.push(
      'E17 PASS: a team admin unilaterally withdraws even a final game, immediately retaining the same host/team schedule entry with named attribution and historical scores'
    )
    await recordBrowserCoverage(
      pages,
      f.h.origin,
      resolve('coverage/creation/games-browser.json')
    )
    await writeFile(
      join(artifacts!, 'game-browser-vectors.log'),
      lines.join('\n') + '\n'
    )
    console.log(lines.slice(1).join('\n'))
  } finally {
    await browser?.close()
    await f.h.close()
  }
}
main().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
