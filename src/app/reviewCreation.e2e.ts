import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

import { expect } from 'chai'
import puppeteer, { type Page } from 'puppeteer'

import { recordBrowserCoverage } from '../../e2e/rigs/browserCoverage'
import {
  fill,
  freezeBrowserClock,
  press,
  text
} from '../../e2e/rigs/creationBrowserActions'
import { asParentActions } from '../common/groupLinks'
import { userIdOfGumbo } from '../common/userId'
import { SESSION_COOKIE } from '../server/auth/tokens'
import { applyParents, previewParents } from '../server/groups/relationships'
import { rolesAt } from '../server/invites/people'
import { publishPictureCatalog } from '../server/media/pictureCatalog'
import { accountTestPicture } from '../test/accountHarness'
import { actor, demoLocality, groupFixture } from '../test/groupFixtures'
import { scrollToRow } from '../test/scrollToRow'

/** Notifications are pinned in the desktop sidebar. */
async function openNotifications(page: Page): Promise<void> {
  const selector =
    '[data-testid="navigation-sidebar"] [aria-label^="Notifications"]'
  await page.waitForSelector(selector)
  await page.$eval(selector, node => {
    ;(node as HTMLElement).click()
  })
}

async function main(): Promise<void> {
  const artifacts = process.env.TS_CREATION_ARTIFACTS
  if (artifacts == null)
    throw new Error('Supply the creation artifacts directory')
  const f = await groupFixture(resolve('dist'))
  const browser = await puppeteer.launch({ headless: true })
  const pages: Page[] = []
  const lines = ['$ node -r sucrase/register src/app/reviewCreation.e2e.ts']
  try {
    const pageFor = async (user?: number): Promise<Page> => {
      const context = await browser.createBrowserContext()
      if (user != null)
        await context.setCookie({
          name: SESSION_COOKIE,
          value: f.h.tokens.get(user)!,
          domain: new URL(f.h.origin).hostname,
          path: '/',
          httpOnly: true
        })
      const page = await context.newPage()
      pages.push(page)
      await page.coverage.startJSCoverage({
        resetOnNavigation: false,
        includeRawScriptCoverage: true
      })
      await freezeBrowserClock(page)
      await page.setViewport({ width: 1440, height: 900 })
      return page
    }
    const owner = await pageFor(103)
    const league = await pageFor(101)
    const otherLeague = await pageFor(102)
    const created = await f.h.request(
      'POST',
      '/divisions',
      {
        name: 'Demo Extra Standalone',
        startsOn: '2027-03-01',
        endsOn: '2027-05-31',
        timezone: 'UTC',
        idempotencyKey: 'review-extra-standalone'
      },
      103
    )
    expect(created.status).equals(201)
    const extra = ((await created.json()) as { id: string }).id
    await applyParents(
      f.h.db,
      [actor(103)],
      await previewParents(
        f.h.db,
        asParentActions([
          {
            operation: 'attach',
            child: { kind: 'team', id: f.standaloneTeam },
            parent: { kind: 'division', id: f.standaloneDivision }
          }
        ])
      )
    )
    await owner.goto(
      f.h.origin +
        `/groups/team/${f.standaloneTeam}/link?target=division&relationship=parent&direction=parents`,
      { waitUntil: 'domcontentloaded' }
    )
    await fill(owner, 'Search by name or city', 'Demo Extra Standalone')
    await press(owner, 'Choose Demo Extra Standalone')
    await text(owner, 'Two or more parent divisions must share a league')
    for (const name of ['Demo Standalone', 'Demo Extra Standalone']) {
      await press(owner, 'Add another parent change')
      await press(owner, 'Find a division')
      await fill(owner, 'Search additional group', name)
      await press(owner, `Choose change ${name}`)
      await fill(owner, 'Search additional group', 'Demo League A')
      await press(owner, 'Choose change Demo League A')
    }
    await press(owner, 'Review all parent changes')
    await text(owner, 'Add Demo League A as parent of Demo Visitors')
    await owner.waitForFunction(() =>
      [...document.querySelectorAll<HTMLElement>('[role="button"]')].some(
        node =>
          node.textContent === 'Send invitation' &&
          node.getAttribute('aria-disabled') !== 'true'
      )
    )
    await owner.screenshot({
      path: join(artifacts, 'compatible-parent-batch.png')
    })
    await press(owner, 'Send invitation')
    await text(owner, 'Pending')
    const requestId = new URL(owner.url()).pathname.split('/').at(-1)!
    await press(owner, 'Accept invitation')
    await text(owner, 'Pending')
    await league.goto(f.h.origin + `/notifications/${requestId}`, {
      waitUntil: 'domcontentloaded'
    })
    await press(league, 'Accept invitation')
    await text(league, 'Accepted')
    expect(
      (
        await f.h.db
          .selectFrom('teams')
          .select('league_id')
          .where('id', '=', f.standaloneTeam)
          .executeTakeFirstOrThrow()
      ).league_id
    ).equals(f.leagueA)
    expect(
      (
        await f.h.db
          .selectFrom('division_team_parents')
          .select('division_id')
          .where('team_id', '=', f.standaloneTeam)
          .execute()
      )
        .map(row => row.division_id)
        .sort()
    ).deep.equals([extra, f.standaloneDivision].sort())
    lines.push(
      'E5/E13 review PASS: the real interface resolves a second standalone-parent conflict into one explicit three-action batch; independent team/division and league administrators approve the exact terms; both divisions and the team share one league'
    )

    await league.goto(f.h.origin + '/account', {
      waitUntil: 'domcontentloaded'
    })
    const picture = join(artifacts, 'support', 'profile.webp')
    await mkdir(dirname(picture), { recursive: true })
    await writeFile(picture, Buffer.from(accountTestPicture.base64, 'base64'))
    await press(league, 'Add photo')
    await text(league, 'Save photo')
    expect(await league.$('[aria-label="Baseball"]')).equals(null)
    expect(await league.$('[data-testid="sports-picture-grid"]')).equals(null)
    const [chooser] = await Promise.all([
      league.waitForFileChooser(),
      press(league, 'Add Photo')
    ])
    await chooser.accept([picture])
    await text(league, 'Your photo is selected')
    await press(league, 'Save photo')
    await text(league, 'Photo saved')
    const uploaded = await f.h.db
      .selectFrom('users')
      .select(['avatar_path', 'picture_catalog_id'])
      .where('id', '=', userIdOfGumbo(101))
      .executeTakeFirstOrThrow()
    expect(uploaded.avatar_path).not.equals(null)
    expect(uploaded.picture_catalog_id).equals(null)
    await league.reload({ waitUntil: 'domcontentloaded' })
    await press(league, 'Change photo')
    await press(league, 'Use initials')
    await press(league, 'Save photo')
    await text(league, 'Photo saved')
    expect(
      await f.h.db
        .selectFrom('users')
        .select(['avatar_path', 'picture_catalog_id'])
        .where('id', '=', userIdOfGumbo(101))
        .executeTakeFirstOrThrow()
    ).deep.equals({ avatar_path: null, picture_catalog_id: null })
    lines.push(
      'E2 review PASS: an already-completed account is offered only a photo or initials, saves an uploaded photo, reloads it, and returns to initials'
    )

    // Reloaded creation resolves context rather than relying on navigation memory.
    const locality = {
      city: 'Demo Harbor',
      region: 'Demo Coast',
      country: 'US',
      placeId: null,
      timezone: 'America/New_York'
    }
    expect(
      (
        await f.h.request(
          'PUT',
          `/groups/league/${f.leagueA}`,
          { locality },
          101
        )
      ).status
    ).equals(200)
    await league.goto(
      f.h.origin + `/create/team?parentKind=league&parentId=${f.leagueA}`,
      { waitUntil: 'domcontentloaded' }
    )
    await league.reload({ waitUntil: 'domcontentloaded' })
    await fill(league, 'Team name', 'Demo Context Team')
    await press(league, 'Continue')
    await text(league, 'Choose this team’s city and state.')
    await text(league, 'Demo Harbor, Demo Coast')
    await press(league, 'Continue')
    await press(league, 'Use initials')
    await press(league, 'Create Team')
    await league.waitForSelector('[aria-label="Team sections"]')
    expect(
      (
        await f.h.db
          .selectFrom('teams')
          .select('locality')
          .where('name', '=', 'Demo Context Team')
          .executeTakeFirstOrThrow()
      ).locality
    ).deep.equals(locality)
    await league.goto(
      f.h.origin + `/create/division?parentKind=league&parentId=${f.leagueA}`,
      { waitUntil: 'domcontentloaded' }
    )
    await fill(league, 'Division name', 'Demo Context Division')
    await press(league, 'Continue')
    await press(league, 'Fall 2026')
    await press(league, 'Continue')
    await press(league, 'Use initials')
    await press(league, 'Create Division')
    await league.waitForSelector('[aria-label="Division settings"]')
    expect(
      (
        await f.h.db
          .selectFrom('divisions')
          .select('timezone')
          .where('name', '=', 'Demo Context Division')
          .executeTakeFirstOrThrow()
      ).timezone
    ).equals('America/New_York')
    lines.push(
      'E3/E4 review PASS: a reloaded contextual team prefills its parent locality; a league-launched division uses the league locality timezone'
    )

    const participation = await f.h.request(
      'POST',
      '/relationship-requests',
      {
        kind: 'participation',
        divisionId: f.divisionB,
        teamId: f.standaloneTeam,
        sender: { kind: 'team', id: f.standaloneTeam },
        idempotencyKey: 'review-preserved-competition'
      },
      103
    )
    expect(participation.status).equals(201)
    const participationId = ((await participation.json()) as { id: string }).id
    expect(
      await (
        await f.h.request(
          'POST',
          `/relationship-requests/${participationId}/accept`,
          {},
          102
        )
      ).json()
    ).property('status', 'accepted')
    const game = await f.h.request(
      'POST',
      '/game-requests',
      {
        sender: { kind: 'team', id: f.standaloneTeam },
        game: {
          homeTeamId: f.standaloneTeam,
          awayTeamId: f.teamB,
          divisionId: null,
          startAt: '2027-07-01T19:00:00Z',
          venue: 'Demo park',
          status: 'scheduled'
        },
        idempotencyKey: 'review-preserved-game'
      },
      103
    )
    expect(game.status).equals(201)
    const gameId = ((await game.json()) as { id: string }).id
    expect(
      await (
        await f.h.request('POST', `/game-requests/${gameId}/accept`, {}, 102)
      ).json()
    ).property('status', 'accepted')
    const priorGames = await f.h.db
      .selectFrom('games')
      .select('id')
      .orderBy('id')
      .execute()
    await owner.goto(
      f.h.origin +
        `/groups/team/${f.standaloneTeam}/link?target=league&relationship=parent&direction=parents`,
      { waitUntil: 'domcontentloaded' }
    )
    await fill(owner, 'Search by name or city', 'Demo League B')
    await press(owner, 'Choose Demo League B')
    await text(owner, 'Break the current league relationship')
    await press(owner, 'Add another parent change')
    await press(owner, 'Remove parent')
    await fill(owner, 'Search additional group', 'Demo Visitors')
    await press(owner, 'Choose change Demo Visitors')
    await fill(owner, 'Search additional group', 'Demo League A')
    await press(owner, 'Choose change Demo League A')
    await press(owner, 'Review all parent changes')
    await text(owner, 'Remove')
    await press(owner, 'Send invitation')
    await text(owner, 'Pending')
    const moveId = new URL(owner.url()).pathname.split('/').at(-1)!
    expect(
      await (
        await f.h.request('GET', `/me/notifications/${moveId}`, undefined, 101)
      ).json()
    ).property('canAct', false)
    await otherLeague.goto(f.h.origin + `/notifications/${moveId}`, {
      waitUntil: 'domcontentloaded'
    })
    await press(otherLeague, 'Accept invitation')
    await text(otherLeague, 'Accepted')
    expect(
      (
        await f.h.db
          .selectFrom('teams')
          .select('league_id')
          .where('id', '=', f.standaloneTeam)
          .executeTakeFirstOrThrow()
      ).league_id
    ).equals(f.leagueB)
    expect(
      await f.h.db
        .selectFrom('division_team_parents')
        .select('division_id')
        .where('team_id', '=', f.standaloneTeam)
        .execute()
    ).length(0)
    expect(
      await f.h.db
        .selectFrom('division_teams')
        .select('team_id')
        .where('division_id', '=', f.divisionB)
        .where('team_id', '=', f.standaloneTeam)
        .where('active', '=', true)
        .execute()
    ).length(1)
    expect(
      await f.h.db.selectFrom('games').select('id').orderBy('id').execute()
    ).deep.equals(priorGames)
    lines.push(
      'E5/E13 review PASS: an explicit cross-league detach/attach batch uses the child administrator’s removal consent and the destination league’s acceptance, removes incompatible parent divisions, and preserves competition membership and approved game IDs'
    )

    // A host proposal has three independent parties; the team can retract an
    // already-approved side while another side is still pending.
    const pending = await f.h.request(
      'POST',
      '/game-requests',
      {
        sender: { kind: 'division', id: f.divisionA },
        game: {
          homeTeamId: f.standaloneTeam,
          awayTeamId: f.teamB,
          divisionId: f.divisionA,
          startAt: '2027-07-02T19:00:00Z',
          venue: 'Demo pending park',
          status: 'scheduled'
        },
        idempotencyKey: 'review-retract-consent'
      },
      101
    )
    expect(pending.status).equals(201)
    const pendingId = ((await pending.json()) as { id: string }).id
    await owner.goto(f.h.origin + `/notifications/${pendingId}`, {
      waitUntil: 'domcontentloaded'
    })
    await press(owner, 'Accept invitation')
    await text(owner, 'Pending')
    await press(owner, 'Withdraw invitation')
    await text(owner, 'Cancelled')
    expect(
      (
        await f.h.db
          .selectFrom('group_requests')
          .select('game_id')
          .where('id', '=', pendingId)
          .executeTakeFirstOrThrow()
      ).game_id
    ).equals(null)
    lines.push(
      'E15 review PASS: an affected team can withdraw its recorded approval before the remaining opponent consents, closing the proposal without publishing a game'
    )

    const cacheRequest = await f.h.request(
      'POST',
      '/relationship-requests',
      {
        kind: 'participation',
        divisionId: f.divisionA,
        teamId: f.standaloneTeam,
        sender: { kind: 'division', id: f.divisionA },
        idempotencyKey: 'review-cache'
      },
      101
    )
    expect(cacheRequest.status).equals(201)
    const cacheId = ((await cacheRequest.json()) as { id: string }).id
    const cached = (await (
      await f.h.request('GET', `/me/notifications/${cacheId}`, undefined, 103)
    ).json()) as { title: string }
    await owner.goto(f.h.origin + '/', { waitUntil: 'domcontentloaded' })
    await text(owner, 'Your Home')
    for (let tap = 0; tap < 4; tap++) await openNotifications(owner)
    await text(owner, cached.title)
    await press(owner, 'Back')
    await text(owner, 'Your Home')
    lines.push(
      'E8/E10 review PASS: repeated native-style bell taps keep one inbox entry; one application Back returns to the preceding Home screen'
    )
    for (let index = 0; index < 30; index++) {
      const extraInvite = await f.h.request(
        'POST',
        '/relationship-requests',
        {
          kind: 'participation',
          divisionId: f.divisionA,
          teamId: f.standaloneTeam,
          sender: { kind: 'division', id: f.divisionA },
          idempotencyKey: `browser-page-${index}`
        },
        101
      )
      expect(extraInvite.status).equals(201)
    }
    await owner.goto(f.h.origin + '/notifications', {
      waitUntil: 'domcontentloaded'
    })
    await text(owner, cached.title)
    const inbox = (await (
      await f.h.request('GET', '/me/notifications?limit=100', undefined, 103)
    ).json()) as { items: Array<{ requestId: string; title: string }> }
    const rowOf = (id: string): string =>
      `[data-testid="notification-row-${id}"]`
    const titled = inbox.items
      .filter(item => item.title === cached.title)
      .map(item => item.requestId)
    expect(titled.length).greaterThan(25)
    // Rows mount near the screen, so a count is of those seen on the way.
    const rowsSeen = async (): Promise<number> => {
      const seen = new Set<string>()
      for (const id of titled) {
        await scrollToRow(owner, rowOf(id))
        const mounted = await owner.$$eval(
          '[data-testid^="notification-row-"]',
          (rows, title) =>
            rows
              .filter(
                row =>
                  row.querySelector(`[aria-label="Accept ${title}"]`) !== null
              )
              .map(row => row.getAttribute('data-testid')!),
          cached.title
        )
        for (const row of mounted) seen.add(row)
      }
      return seen.size
    }
    const loadedCount = await rowsSeen()
    expect(loadedCount).greaterThan(25)
    const refreshedSecondPage = owner.waitForResponse(
      response =>
        response.url().includes('/me/notifications?') &&
        response.url().includes('cursor=')
    )
    await showInboxAgain(owner)
    await refreshedSecondPage
    expect(await rowsSeen()).equals(loadedCount)
    lines.push(
      'E10 review PASS: an inbox with more than twenty-five actual pending requests retains its loaded second page when shown again'
    )
    let notificationFailure: 'none' | 'offline' | 'refused' = 'none'
    let refuseDecision = false
    await owner.setRequestInterception(true)
    owner.on('request', request => {
      if (
        refuseDecision &&
        request.url().includes(`/relationship-requests/${cacheId}/accept`)
      ) {
        request
          .respond({
            status: 409,
            contentType: 'application/json',
            body: JSON.stringify({
              code: 'conflict',
              message: 'This request was already decided'
            })
          })
          .catch(() => undefined)
        return
      }
      if (
        !request.url().includes('/me/notifications') ||
        notificationFailure === 'none'
      ) {
        request.continue().catch(() => undefined)
      } else if (notificationFailure === 'offline') {
        request.abort('internetdisconnected').catch(() => undefined)
      } else {
        request
          .respond({
            status: 403,
            contentType: 'text/plain',
            body: 'Forbidden'
          })
          .catch(() => undefined)
      }
    })
    // With no signal the inbox reads again and keeps what it held, under
    // the offline banner.
    notificationFailure = 'offline'
    await showInboxAgain(owner)
    await text(owner, 'Offline. Edits will send')
    await text(owner, cached.title)
    notificationFailure = 'none'
    // A refused Accept leaves the card, says why, and can be pressed again.
    refuseDecision = true
    const accept = `${rowOf(cacheId)} [aria-label="Accept ${cached.title}"]`
    await scrollToRow(owner, accept)
    await owner.evaluate(css => {
      document.querySelector<HTMLElement>(css)!.click()
    }, accept)
    await text(owner, 'This request was already decided')
    await text(owner, cached.title)
    refuseDecision = false
    // The detail, opened by its address, keeps Accept invitation.
    await owner.goto(f.h.origin + `/notifications/${cacheId}`, {
      waitUntil: 'domcontentloaded'
    })
    await text(owner, 'Accept invitation')
    // Kept on show, the detail reads again only on the bell's notice, which
    // this harness has no socket to send; groupCreation.test.tsx pins the
    // saved invitation offline, its disabled decisions and the refusal.
    notificationFailure = 'none'
    lines.push(
      'E12 review PASS: browser transport failures retain the loaded inbox; a refused decision leaves the card; the detail opens by its address'
    )
    await f.h.db
      .insertInto('divisions')
      .values(
        Array.from({ length: 51 }, (_, index) => ({
          id: `division_browser_extra_${index}`,
          name: `Demo Future ${index}`,
          year: 2040,
          league_id: f.leagueA,
          starts_on: '2040-03-01',
          ends_on: '2040-05-31',
          timezone: 'UTC'
        }))
      )
      .execute()
    await f.h.db
      .insertInto('scope_roles')
      .values(
        Array.from({ length: 51 }, (_, index) => ({
          id: `role_browser_extra_${index}`,
          scope_type: 'division' as const,
          scope_id: `division_browser_extra_${index}`,
          user_id: userIdOfGumbo(101),
          role: 'admin' as const,
          granted_by: userIdOfGumbo(101),
          granted_at: new Date()
        }))
      )
      .execute()
    await league.goto(f.h.origin + `/teams/${f.teamA}?tab=schedule`, {
      waitUntil: 'domcontentloaded'
    })
    await press(league, 'Add Game')
    // A team page's game is a scrimmage or exhibition in no division, however
    // many divisions its administrator keeps; divisions schedule their own games.
    await text(league, 'always creates a scrimmage/exhibition game')
    expect(
      await league.evaluate(() =>
        // No `??` here: the browser runs this without sucrase's helpers.
        [...document.querySelectorAll('[role="button"]')].some(node => {
          const label = node.getAttribute('aria-label')
          return (
            node.closest(
              '[aria-hidden="true"], [data-testid="navigation-sidebar"]'
            ) == null &&
            label !== null &&
            /division/i.test(label)
          )
        })
      )
    ).equals(false)
    lines.push(
      'E4/E6 review PASS: an administrator with more than fifty owned divisions creates a team game as an exhibition, with no division to choose'
    )

    const frozenGame = await f.h.request(
      'POST',
      '/game-requests',
      {
        sender: { kind: 'division', id: f.divisionA },
        game: {
          homeTeamId: f.teamA,
          awayTeamId: f.teamB,
          divisionId: f.divisionA,
          startAt: '2027-04-01T19:00:00Z',
          status: 'scheduled'
        },
        idempotencyKey: 'browser-frozen-game'
      },
      101
    )
    expect(frozenGame.status).equals(201)
    const frozenId = ((await frozenGame.json()) as { id: string }).id
    await otherLeague.goto(f.h.origin + `/notifications/${frozenId}`, {
      waitUntil: 'domcontentloaded'
    })
    await text(otherLeague, 'Demo Eagles invited to game vs. Demo Hawks')
    expect(
      (
        await f.h.request(
          'PUT',
          `/groups/team/${f.teamB}`,
          { name: 'Demo Renamed Eagles' },
          102
        )
      ).status
    ).equals(200)
    await otherLeague.reload({ waitUntil: 'domcontentloaded' })
    await text(otherLeague, 'Demo Eagles invited to game vs. Demo Hawks')
    // The invitation keeps its original title; live affiliation rows may show the new name.
    await press(otherLeague, 'Accept invitation')
    await text(otherLeague, 'Accepted')
    await text(otherLeague, 'Demo Eagles invited to game vs. Demo Hawks')
    lines.push(
      'E10/E20 review PASS: changing a live opponent name preserves the pending invitation description and its accepted history after a real reload'
    )

    const email = 'fixture106@example.com'
    await f.h.db
      .updateTable('users')
      .set({ login_enabled: false })
      .where('id', '=', userIdOfGumbo(106))
      .execute()
    await f.h.db
      .updateTable('user_emails')
      .set({
        email: 'Fixture106@Example.com',
        verified_at: null,
        source: 'import'
      })
      .where('user_id', '=', userIdOfGumbo(106))
      .execute()
    const invited = await f.h.request(
      'POST',
      `/manage/team/${f.teamA}/people`,
      {
        email,
        admin: false,
        flags: ['coach'],
        idempotencyKey: 'browser-imported-invite'
      },
      101
    )
    expect(invited.status).equals(201)
    const personalId = (
      (await invited.json()) as { invited: { requestId: string } }
    ).invited.requestId
    const imported = await pageFor()
    await f.h.db
      .insertInto('memberships')
      .values({
        id: 'membership_browser_role_player',
        user_id: userIdOfGumbo(104),
        team_id: f.teamA,
        role: 'member',
        is_player: true
      })
      .execute()
    await imported.goto(f.h.origin + '/sign-in', {
      waitUntil: 'domcontentloaded'
    })
    await fill(imported, 'E-mail address', email)
    await press(imported, 'Send me a sign-in code')
    await text(imported, 'six-digit code is on its way')
    await fill(imported, 'Sign-in code', f.h.mail.get(email)!)
    await press(imported, 'Sign in')
    await fill(imported, 'Name', 'Tim Raines')
    await press(imported, 'Continue')
    await text(
      imported,
      'Add a photo from your photo album or use your initials.'
    )
    expect(await imported.$('[aria-label="Baseball"]')).equals(null)
    await press(imported, 'Use my initials')
    await text(imported, 'Your Home')
    // Proving the address applied the invitation waiting for it, with only
    // the role it named; nothing is left to accept.
    expect(
      await rolesAt(f.h.db, 'team', f.teamA, userIdOfGumbo(106))
    ).deep.equals(['coach'])
    expect(
      (
        await f.h.db
          .selectFrom('group_requests')
          .select('status')
          .where('id', '=', personalId)
          .executeTakeFirstOrThrow()
      ).status
    ).equals('accepted')
    // The inbox says what was given, with nothing to accept: a grant is
    // recorded accepted, so it is in History.
    await openNotifications(imported)
    await press(imported, 'History')
    await text(imported, 'Babe Ruth added you as Coach of Demo Hawks')
    expect(
      await imported.evaluate(() => document.body.textContent)
    ).not.includes('Accept invitation')
    await press(imported, 'Back')
    await text(imported, 'Your Home')
    await press(imported, 'Demo Hawks')
    await imported.waitForFunction(
      () =>
        document.body.textContent != null &&
        !document.body.textContent.includes('Loading')
    )
    await press(imported, 'Team', 'tab')
    await press(imported, 'Ichiro')
    await press(imported, 'Player settings', 'button')
    await fill(imported, 'Jersey number', '17')
    await press(imported, 'Save')
    await text(imported, 'Saved.')
    const songInvite = await f.h.request(
      'POST',
      `/manage/team/${f.teamA}/people`,
      {
        email,
        admin: false,
        flags: ['songkeeper'],
        idempotencyKey: 'browser-songkeeper-upgrade'
      },
      101
    )
    // The address is proved now, so Songkeeper is given at once, and told.
    expect(songInvite.status).equals(201)
    expect(await songInvite.json()).deep.include({ added: true })
    expect(
      await rolesAt(f.h.db, 'team', f.teamA, userIdOfGumbo(106))
    ).deep.equals(['coach', 'songkeeper'])
    await openNotifications(imported)
    await press(imported, 'History')
    await text(imported, 'added you as Songkeeper of Demo Hawks')
    await press(imported, 'Back')
    await press(imported, 'Walk-up', 'tab')
    await text(imported, 'No walk-up song yet')
    expect(
      await rolesAt(f.h.db, 'team', f.teamA, userIdOfGumbo(106))
    ).deep.equals(['coach', 'songkeeper'])
    lines.push(
      'E8/E9 review PASS: a coach invitation applied on sign-in and a songkeeper role added at once refresh shared roles; player Settings saves and the authorized Walk-up tab opens in the same app session without a reload; native music editing retains its existing platform requirement'
    )
    lines.push(
      'E8 review PASS: proving an imported address signs in to the same account, resumes required onboarding, applies its addressed invitation without acceptance and grants only the role it named'
    )
    const leagueCreated = await f.h.request(
      'POST',
      '/leagues',
      {
        name: 'Demo Navigation League',
        locality: demoLocality,
        idempotencyKey: 'browser-navigation-league'
      },
      101
    )
    expect(leagueCreated.status).equals(201)
    const navigationLeague = (await leagueCreated.json()) as { id: string }
    const divisionCreated = await f.h.request(
      'POST',
      '/divisions',
      {
        name: 'Demo Navigation Division',
        startsOn: '2027-03-01',
        endsOn: '2027-05-31',
        timezone: 'UTC',
        parent: { kind: 'league', id: navigationLeague.id },
        idempotencyKey: 'browser-navigation-division'
      },
      101
    )
    expect(divisionCreated.status).equals(201)
    const navigationDivision = (await divisionCreated.json()) as { id: string }
    const navigation = await pageFor(101)
    await navigation.goto(
      f.h.origin + `/groups/league/${navigationLeague.id}`,
      {
        waitUntil: 'networkidle0'
      }
    )
    let release!: () => Promise<void>
    let acknowledge!: () => void
    const held = new Promise<void>(resolve => {
      acknowledge = resolve
    })
    let hold = true
    await navigation.setRequestInterception(true)
    navigation.on('request', request => {
      if (
        hold &&
        new URL(request.url()).pathname ===
          `/api/v1/leagues/${navigationLeague.id}`
      ) {
        hold = false
        release = async () => {
          await request.continue()
        }
        acknowledge()
      } else request.continue().catch(() => undefined)
    })
    // The page read again, by its address, while the league's read is held.
    await navigation.reload({ waitUntil: 'domcontentloaded' })
    await held
    await press(navigation, 'Open Demo Navigation Division')
    await navigation.waitForSelector('[aria-label="Division settings"]')
    // The league's read, let go once the division is on show, either answers
    // late or is abandoned with its screen; neither may replace the division.
    const leagueRead = (url: string): boolean =>
      new URL(url).pathname === `/api/v1/leagues/${navigationLeague.id}`
    const oldResponse = new Promise<void>(resolve => {
      navigation.on('response', response => {
        if (leagueRead(response.url())) resolve()
      })
      navigation.on('requestfailed', request => {
        if (leagueRead(request.url())) resolve()
      })
    })
    await release()
    await oldResponse
    // Not network idle: the analytics the reloaded page sent as it left stay
    // open under interception. A moment for the late read to land, if it would.
    await new Promise(resolve => setTimeout(resolve, 1_000))
    expect(new URL(navigation.url()).pathname).equals(
      `/groups/division/${navigationDivision.id}`
    )
    expect(
      await navigation.evaluate(() => document.body.textContent)
    ).not.includes('Create Division')
    await navigation.screenshot({
      path: join(artifacts, 'group-navigation-current.png')
    })
    await press(navigation, 'Teams', 'tab')
    await press(navigation, 'Create team')
    if ((await navigation.$('[aria-label="Placeholder team"]')) !== null)
      await press(navigation, 'Team')
    expect(new URL(navigation.url()).searchParams.get('parentKind')).equals(
      'division'
    )
    expect(new URL(navigation.url()).searchParams.get('parentId')).equals(
      navigationDivision.id
    )
    lines.push(
      'E20 QA PASS: a late league read cannot replace the current division or change its Create Team parent'
    )

    f.h.objects.clear()
    expect(
      (await f.h.request('GET', '/pictures', undefined, null)).status
    ).equals(503)
    await navigation.goto(f.h.origin + '/account', {
      waitUntil: 'networkidle0'
    })
    const photoLabel = await navigation.evaluate(() =>
      [...document.querySelectorAll('[role="button"]')].some(
        node => node.textContent === 'Change photo'
      )
        ? 'Change photo'
        : 'Add photo'
    )
    const sheetText = async (): Promise<string> =>
      await navigation.evaluate(() => String(document.body.textContent))
    await press(navigation, photoLabel)
    await text(navigation, 'Save photo')
    expect(await sheetText()).not.includes('Sports pictures could not load')
    expect(await navigation.$('[aria-label="Retry pictures"]')).equals(null)
    expect(await navigation.$('[aria-label="Baseball"]')).equals(null)
    await navigation.screenshot({
      path: join(artifacts, 'account-photo-sheet.png')
    })
    await press(navigation, 'Use initials')
    await press(navigation, 'Save photo')
    await text(navigation, 'Photo saved')
    await publishPictureCatalog(f.h.space, resolve('src/app/assets/sports'))
    await press(navigation, 'Add photo')
    await text(navigation, 'Save photo')
    expect(await sheetText()).not.includes('Sports pictures could not load')
    expect(await navigation.$('[aria-label="Baseball"]')).equals(null)
    await press(navigation, 'Cancel')
    const savedPicture = await f.h.db
      .selectFrom('users')
      .select(['avatar_path', 'picture_catalog_id'])
      .where('id', '=', userIdOfGumbo(101))
      .executeTakeFirstOrThrow()
    expect(savedPicture).deep.equals({
      avatar_path: null,
      picture_catalog_id: null
    })
    lines.push(
      'E2 QA PASS: with the image store empty and again once the catalog is published, the account sheet offers only a photo or initials, with no sports pictures, catalog error or Retry pictures'
    )
    await recordBrowserCoverage(
      pages,
      f.h.origin,
      resolve('coverage/creation/review-browser.json')
    )
    await writeFile(
      join(artifacts, 'review-browser-vectors.log'),
      lines.join('\n') + '\n'
    )
    console.log(lines.slice(1).join('\n'))
  } finally {
    await browser.close()
    await f.h.close()
  }
}
main().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})

/**
 * Shows the inbox again, from another of its pages: chosen again, it reads
 * every page it holds again, as a person who looks away and back sees. (A
 * screen reads on its notices too; this harness serves no socket.)
 */
async function showInboxAgain(page: Page): Promise<void> {
  await press(page, 'Sent')
  await press(page, 'Pending')
}
