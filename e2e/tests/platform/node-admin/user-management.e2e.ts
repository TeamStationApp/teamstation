import { expect } from 'chai'

import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  type ActivityPageBody,
  apiGet,
  apiSignIn,
  bodyText,
  byLabel,
  drawnLabels,
  exactly,
  fillField,
  holding,
  location,
  loginsRead,
  maskNodeWide,
  openPath,
  scrollUntil,
  signedInBrowser,
  stackSql,
  tapButtonStarting,
  tapNamed,
  titleInHeader,
  waitForCss,
  waitForLocation,
  waitForRows,
  waitForText,
  worldGolden
} from '../../../rigs/platform/nodeActivity'

/**
 * Node administration's User Management (`user-management` world on the
 * group tree): the sidebar's row and the screen behind it, Recent Logins
 * read 50 at a time to the end, a page that fails and its Retry, Recent
 * Sessions from real requests an hour and more apart, the User List's
 * search, card and account, everybody else refused, and a phone's columns.
 *
 * Recent Logins lists the node's every sign-in, so the spec holds its stack
 * alone: nothing else signs in while a scenario counts them.
 */

const WORLD = 'user-management'
const DESKTOP = { width: 1280, height: 900 }
const PHONE = { width: 390, height: 844 }
const NODE_ADMIN = 'José Alvarez'
const ACCOUNT_ROW = `Account, ${NODE_ADMIN}`
/**
 * The phone header's account button, by either of its labels: a node
 * administrator may act on every request waiting anywhere on the node, so
 * while another world on the stack holds one (the long lists' invitations,
 * say) the button reads "notifications waiting" and its picture, and the
 * menu's Notifications row, carry a dot (`AppHeader`).
 */
const ACCOUNT_BUTTON = [ACCOUNT_ROW, `${ACCOUNT_ROW}, notifications waiting`]
/** Those dots: drawn by what other worlds on the stack hold, not this one. */
const PENDING_DOTS = ['notification-pending-dot', 'notification-row-dot']
/** The caret of the search field in focus blinks, which would move a picture. */
const HIDE_CARET = `{ const style = document.createElement('style')
    style.textContent = '* { caret-color: transparent !important; }'
    document.head.appendChild(style) }`
const TABS = ['Recent Logins', 'Recent Sessions', 'User List']
const REFUSED = 'Only node administrators can open User Management.'
const SESSION_GAP = '120 minutes'

/** The sign-ins the node holds, every one: Recent Logins lists them all. */
async function loginsOnNode(ctx: HarnessContext): Promise<number> {
  const [row] = await stackSql(
    ctx,
    'select count(*)::int as n from auth_sessions'
  )
  return Number(row.n)
}

/** Opens User Management's first tab as the node administrator. */
async function openLogins(
  ctx: HarnessContext,
  size = DESKTOP,
  observe = false
): Promise<Awaited<ReturnType<typeof signedInBrowser>>> {
  return await signedInBrowser(
    ctx,
    'nodeAdmin',
    size,
    observe ? { observeNetwork: 'bodies' } : undefined
  )
}

export default defineHarness({
  id: 'platform/node-admin/user-management',
  title:
    'A node administrator reads every login and session, finds and edits a person, and nobody else can',
  kind: 'e2e',
  covers: [
    'src/app/screens/UserManagementScreen.tsx',
    'src/app/components/PagedListEnd.tsx',
    'src/app/screens/NodeAdministrationScreen.tsx',
    'src/app/screens/AdminAccountScreen.tsx',
    'src/app/screens/nodeOnly.ts',
    'src/server/admin/userActivity.ts',
    'src/server/admin/userDirectory.ts',
    'src/server/routes/nodeAdministration.ts',
    'src/server/auth/sessions.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  // The logins count is node-wide, and `failed-page-retry` sets api-500.
  exclusive: true,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 12,
  guards: [],
  // A hung, failed, garbled or dropped API keeps a page of logins or users
  // from drawing, which the expects catch.
  faults: ['api-hang', 'api-500', 'api-garbage', 'socket-drop'],
  manual: false,
  scenarios: {
    'sidebar-row-opens-node': async ctx => {
      const world = await ctx.fixture(WORLD)
      const web = await openLogins(ctx)
      await openPath(ctx, web, '/')
      await waitForCss(web, '[data-testid="sidebar-account-footer"]')
      // Node administration is the sidebar's row directly above the account.
      // The sidebar is what this frames: Home beside it shows the whole
      // node's recent games, which other worlds on the stack change.
      const unmaskMain = await maskNodeWide(web, 'main')
      await ctx.checkpoint('sidebar-node-admin', {
        expect: [{ text: 'Node administration' }],
        readBack: async () => {
          const footer = await web.web.evaluate(() =>
            [
              ...document.querySelectorAll(
                '[data-testid="sidebar-account-footer"] [role="button"]'
              )
            ].map(button => String(button.getAttribute('aria-label')))
          )
          expect(footer.slice(-2)).deep.equals([
            'Node administration',
            ACCOUNT_ROW
          ])
        },
        golden: await worldGolden(web, world)
      })
      await unmaskMain()
      await web.m.tapOn({
        css: byLabel('Node administration'),
        timeout: 15_000
      })
      await waitForLocation(web, at => at.pathname === '/node', 'Node opens')

      // And Account no longer offers it.
      await openPath(ctx, web, '/account')
      await waitForText(web, 'Delete account')
      await ctx.checkpoint('account-without-node-row', {
        expect: [{ text: 'Delete account' }],
        readBack: async () => {
          const offered = await web.web.evaluate(() =>
            [...document.querySelectorAll('[role="button"]')].some(
              button =>
                button.closest('[data-testid="navigation-sidebar"]') == null &&
                String(button.textContent) === 'Node administration'
            )
          )
          expect(offered, 'Account offers no Node administration').equals(false)
        }
      })

      await openPath(ctx, web, '/node')
      await waitForText(web, 'User Management')
      await ctx.checkpoint('node-administration', {
        expect: [{ text: 'User Management.*' }],
        readBack: async () => {
          const row = await web.web.evaluate(() => {
            const button = [
              ...document.querySelectorAll<HTMLElement>('[role="button"]')
            ].find(node =>
              String(node.textContent).startsWith('User Management')
            )
            return button == null ? '' : String(button.textContent)
          })
          expect(row).includes('chevron_right')
        },
        golden: await worldGolden(web, world)
      })
      await tapButtonStarting(web, 'User Management')
      await waitForLocation(
        web,
        at => at.pathname === '/node/users',
        'User Management opens'
      )
      await ctx.checkpoint('user-management-tabs', {
        expect: TABS.map(tab => ({ text: tab })),
        readBack: async () => {
          const tabs = await web.web.evaluate(() =>
            [...document.querySelectorAll('[role="tab"]')].map(tab =>
              String(tab.textContent)
            )
          )
          for (const tab of TABS) expect(tabs).includes(tab)
        }
      })
    },

    'recent-logins-paging': async ctx => {
      const world = await ctx.fixture(WORLD)
      // Tokens first: every sign-in is a login the list counts.
      const admin = await apiSignIn(ctx, world.accounts.nodeAdmin)
      const member = await apiSignIn(ctx, world.accounts.leagueAdmin)
      const web = await openLogins(ctx, DESKTOP, true)
      await openPath(ctx, web, '/node/users')
      const first = await waitForRows(web, 'Login time')
      await ctx.checkpoint('recent-logins', {
        expect: TABS.map(tab => ({ text: tab })),
        readBack: async () => {
          // The world's logins are the newest of all.
          expect(first[0]).includes('2030-01-01')
        }
      })
      // 50, then 50 more: the title hands up into the header.
      await scrollUntil(
        web,
        async () => (await loginsRead(web)).length >= 100,
        'a second page'
      )
      await ctx.checkpoint('recent-logins-pinned', {
        readBack: async () => {
          expect(
            await titleInHeader(web, 'User Management'),
            'the title handed up into the header'
          ).equals(true)
        }
      })
      const total = await loginsOnNode(ctx)
      await scrollUntil(
        web,
        async () => (await bodyText(web)).includes('No older activity.'),
        'its end',
        Math.ceil(total / 50) * 4 + 20
      )
      await ctx.checkpoint('recent-logins-end', {
        expect: [{ text: exactly('No older activity.') }],
        readBack: async () => {
          const seen = await loginsRead(web)
          expect(new Set(seen).size, 'no login read twice').equals(seen.length)
          expect(seen.length, 'every login on the node').equals(
            await loginsOnNode(ctx)
          )
          // A login arriving now sorts above every cursor: no page repeats.
          const firstPage = (await apiGet(ctx, admin, '/node/logins?limit=50'))
            .body as ActivityPageBody
          await apiSignIn(ctx, world.accounts.bystander)
          const secondPage = (
            await apiGet(
              ctx,
              admin,
              `/node/logins?limit=50&cursor=${encodeURIComponent(firstPage.nextCursor ?? '')}`
            )
          ).body as ActivityPageBody
          const ids = [...firstPage.items, ...secondPage.items].map(
            item => item.id
          )
          expect(new Set(ids).size).equals(100)
          expect((await apiGet(ctx, member, '/node/logins')).status).equals(403)
        }
      })
    },

    'failed-page-retry': async ctx => {
      const setFault = ctx.stack.setFault
      if (setFault == null)
        throw new BlockedError('needs a stack whose fault server can be set')
      await ctx.fixture(WORLD)
      const web = await openLogins(ctx)
      await openPath(ctx, web, '/node/users')
      await waitForRows(web, 'Login time')
      await ctx.checkpoint('first-page', {
        expect: [{ text: 'Recent Logins' }],
        readBack: async () => {
          expect((await drawnLabels(web, 'Login time')).length).greaterThan(0)
        }
      })
      // The next page fails. Its 500s count against any checkpoint after
      // them (the spec holds its stack alone), so what follows is asserted
      // directly, by maestro-d and the page.
      let kept = 0
      await setFault('api-500')
      try {
        await scrollUntil(
          web,
          async () => (await bodyText(web)).includes('Retry'),
          'a Retry'
        )
        await web.m.assertVisible({ text: 'Retry', timeout: 15_000 })
        // Retry under the rows that stayed.
        expect(
          (await drawnLabels(web, 'Login time')).length,
          'the rows above stay'
        ).greaterThan(0)
        await web.m.evalBrowserScript({
          script: `const retry = [...document.querySelectorAll('[role="button"]')]
              .filter(button => String(button.textContent).includes('Retry'))
            if (retry.length > 0) retry[retry.length - 1].scrollIntoView({ block: 'center' })
            return true`
        })
        await new Promise(resolve => setTimeout(resolve, 300))
        kept = await web.web.evaluate(() => window.scrollY)
      } finally {
        await setFault(null)
      }
      await tapNamed(web, 'Retry')
      await web.m.assertNotVisible({
        text: '.*Could not load more.*',
        timeout: 20_000
      })
      // The words stay in the page, unseen, for as long as they fade.
      let words = true
      for (let at = 0; at < 20 && words; at++) {
        words = (await bodyText(web)).includes('Could not load more')
        if (words) await new Promise(resolve => setTimeout(resolve, 100))
      }
      expect(words, 'the page read again').equals(false)
      expect(
        Math.abs((await web.web.evaluate(() => window.scrollY)) - kept),
        'the place is kept'
      ).lessThan(400)
    },

    'recent-sessions-devices': async ctx => {
      const world = await ctx.fixture(WORLD)
      const { userAgents } = await import('../../../../src/test/userAgents')
      const trout = world.accounts.standaloneAdmin
      const tablet = await apiSignIn(ctx, trout, userAgents.iPadSafari)
      const laptop = await apiSignIn(ctx, trout, userAgents.macChrome)
      const sessionOf = async (agent: string): Promise<string> => {
        const rows = await stackSql(
          ctx,
          `select id from auth_sessions where user_id = $1 and user_agent = $2
            and created_at < now() + interval '1 minute'`,
          [trout.userId, agent]
        )
        expect(rows, agent).to.have.length(1)
        return String(rows[0].id)
      }
      const tabletSession = await sessionOf(userAgents.iPadSafari)
      const laptopSession = await sessionOf(userAgents.macChrome)
      const back = async (session: string, minutes: string): Promise<void> => {
        await stackSql(
          ctx,
          'update auth_sessions set last_used_at = last_used_at - $2::interval where id = $1',
          [session, minutes]
        )
      }
      const getGroups = async (token: string): Promise<void> => {
        expect((await apiGet(ctx, token, '/me/groups')).status).equals(200)
      }
      // The tablet's first use, again half an hour on, the laptop's, then
      // the tablet's after two hours: three device sessions.
      await getGroups(tablet)
      await back(tabletSession, '30 minutes')
      await getGroups(tablet)
      await getGroups(laptop)
      await back(tabletSession, SESSION_GAP)
      await getGroups(tablet)

      const admin = await apiSignIn(ctx, world.accounts.nodeAdmin)
      const web = await openLogins(ctx)
      await openPath(ctx, web, '/node/users?tab=sessions')
      await waitForRows(web, 'Session start')
      await ctx.checkpoint('recent-sessions', {
        expect: [
          { text: 'Sessions recorded since.*' },
          { text: holding('iPad') },
          { text: holding('Mac') }
        ],
        readBack: async () => {
          const sessions = (await apiGet(ctx, admin, '/node/sessions'))
            .body as ActivityPageBody
          const ours = new Set(
            (
              await stackSql(
                ctx,
                'select id from device_sessions where auth_session_id = any($1)',
                [[tabletSession, laptopSession]]
              )
            ).map(row => String(row.id))
          )
          const trouts = sessions.items.filter(item => ours.has(item.id))
          // Newest first: the tablet after two hours, the laptop, the tablet's first.
          expect(trouts.map(item => item.device)).deep.equals([
            'iPad',
            'Mac',
            'iPad'
          ])
          expect(
            trouts.every((item, i, all) => i === 0 || item.at <= all[i - 1].at)
          ).equals(true)
          const ofTablet = await stackSql(
            ctx,
            'select id from device_sessions where auth_session_id = $1',
            [tabletSession]
          )
          expect(ofTablet).to.have.length(2)
          expect(new Set(trouts.map(item => item.lastActiveAt)).size).equals(1)
          expect(sessions.recordedSince).to.be.a('string')
        }
      })
    },

    'user-list-search-and-edit': async ctx => {
      const world = await ctx.fixture(WORLD)
      const search = `outsider-second-${world.nonce}`
      const hawks = `Demo Hawks ${world.nonce}`
      const raines = world.accounts.outsider
      const web = await openLogins(ctx)
      await openPath(ctx, web, '/node/users?tab=users')
      await waitForCss(web, 'input[aria-label="Find a person"]')
      // A secondary address finds Raines, with Add Person's line under him.
      await fillField(web, 'Find a person', search)
      await waitForText(web, hawks)
      await web.m.evalBrowserScript({ script: HIDE_CARET })
      await ctx.checkpoint('user-list-results', {
        expect: [
          { text: 'Tim Raines' },
          { text: holding(search) },
          { text: holding(hawks) }
        ],
        golden: await worldGolden(web, world, [], PENDING_DOTS)
      })
      await web.m.tapOn({ text: 'Tim Raines', timeout: 15_000 })
      await waitForText(web, 'Unverified')
      await ctx.checkpoint('user-list-details', {
        expect: [
          { text: holding('Head coach') },
          { text: 'Unverified' },
          { text: exactly('Division · Member') },
          { text: exactly('League · Following') }
        ],
        golden: await worldGolden(web, world, [], PENDING_DOTS)
      })
      // A row opens its team.
      await tapButtonStarting(web, hawks)
      await waitForLocation(
        web,
        at => at.pathname.includes(world.ids.teamA),
        'the team opens'
      )
      await ctx.checkpoint('team-opened', { expect: [{ text: hawks }] })

      // The gear opens his account, which offers no Delete account.
      await openPath(ctx, web, '/node/users?tab=users')
      await fillField(web, 'Find a person', search)
      await waitForText(web, hawks)
      await web.m.tapOn({ text: 'Tim Raines', timeout: 15_000 })
      await tapNamed(web, 'Edit Tim Raines’s account')
      await waitForLocation(
        web,
        at => /^\/node\/users\/[^/]+\/account$/.test(at.pathname),
        'his account opens'
      )
      await waitForCss(web, 'input[aria-label="Name"]')
      await waitForText(web, 'Account · Tim Raines')
      // Once the page has slid all the way in.
      await web.m.waitForAnimationToEnd()
      await ctx.checkpoint('admin-account', {
        expect: [
          { text: exactly('Account · Tim Raines') },
          { text: 'Delete account', absent: true }
        ],
        readBack: async () => {
          expect(await bodyText(web)).not.includes('Delete account')
        },
        golden: await worldGolden(web, world)
      })
      await fillField(web, 'Name', 'Timothy Raines')
      await tapNamed(web, 'Save name')
      await waitForText(web, 'Name saved')
      await ctx.checkpoint('name-saved', {
        expect: [{ text: 'Name saved' }],
        readBack: async () => {
          const [row] = await stackSql(
            ctx,
            'select display_name from users where id = $1',
            [raines.userId]
          )
          expect(row.display_name).equals('Timothy Raines')
        }
      })
      await openPath(ctx, web, '/node/users?tab=users')
      await fillField(web, 'Find a person', search)
      await waitForText(web, 'Timothy Raines')
      await web.m.tapOn({ text: 'Timothy Raines', timeout: 15_000 })
      await ctx.checkpoint('renamed-in-list', {
        expect: [{ text: holding('Timothy Raines') }]
      })
    },

    'non-admin-refused': async ctx => {
      const world = await ctx.fixture(WORLD)
      const member = await apiSignIn(ctx, world.accounts.leagueAdmin)
      const web = await signedInBrowser(ctx, 'leagueAdmin', DESKTOP)
      await openPath(ctx, web, '/')
      await waitForCss(web, '[data-testid="sidebar-account-footer"]')
      await ctx.checkpoint('sidebar-without-node', {
        expect: [{ text: 'Node administration', absent: true }],
        readBack: async () => {
          expect(
            await web.web.evaluate(
              () =>
                document.querySelector('[aria-label="Node administration"]') ==
                null
            )
          ).equals(true)
        }
      })
      await openPath(ctx, web, '/node')
      await new Promise(resolve => setTimeout(resolve, 3500))
      await ctx.checkpoint('node-without-user-management', {
        expect: [{ text: '.*User Management.*', absent: true }],
        readBack: async () => {
          expect(await bodyText(web)).not.includes('User Management')
        }
      })
      for (const [checkpoint, path] of [
        ['users-refused', '/node/users'],
        [
          'account-refused',
          `/node/users/${world.accounts.outsider.userId}/account`
        ]
      ]) {
        await openPath(ctx, web, path)
        await waitForText(web, REFUSED)
        await ctx.checkpoint(checkpoint, {
          expect: [{ text: exactly(REFUSED) }],
          readBack: async () => {
            // No tab of User Management, and no field of the account.
            const shown = await web.web.evaluate(
              (tabs: string[]) =>
                [...document.querySelectorAll('[role="tab"]')].filter(tab =>
                  tabs.includes(String(tab.textContent))
                ).length +
                document.querySelectorAll('input[aria-label="Name"]').length,
              TABS
            )
            expect(shown).equals(0)
            expect((await apiGet(ctx, member, '/node/logins')).status).equals(
              403
            )
          }
        })
      }
    },

    'phone-columns': async ctx => {
      const world = await ctx.fixture(WORLD)
      const web = await openLogins(ctx, PHONE)
      // No sidebar: the account menu's last row.
      await openPath(ctx, web, '/')
      await tapNamed(web, ACCOUNT_BUTTON)
      await waitForCss(web, byLabel('Node administration'))
      await web.m.waitForAnimationToEnd()
      // The menu is what this frames: Home's length under it, and so its
      // scrollbar's thumb, follows the whole node's recent games.
      const unmaskBar = await maskNodeWide(web, 'scrollbar')
      await ctx.checkpoint('menu-node-admin', {
        expect: [{ text: 'Node administration' }],
        golden: await worldGolden(web, world, [], PENDING_DOTS)
      })
      await unmaskBar()
      await tapNamed(web, 'Node administration')
      await waitForLocation(web, at => at.pathname === '/node', 'Node opens')
      await openPath(ctx, web, '/node/users')
      await waitForRows(web, 'Login time')
      await ctx.checkpoint('recent-logins-phone', {
        expect: [{ text: holding('Last active') }],
        readBack: async () => {
          expect(
            await web.web.evaluate(
              () => document.documentElement.scrollWidth <= window.innerWidth
            ),
            'no sideways scroll'
          ).equals(true)
        }
      })
      await openPath(ctx, web, '/node/users?tab=sessions')
      await waitForRows(web, 'Session start')
      await ctx.checkpoint('recent-sessions-phone', {
        readBack: async () => {
          expect((await location(web)).search).equals('?tab=sessions')
          expect(
            await web.web.evaluate(
              () => document.documentElement.scrollWidth <= window.innerWidth
            ),
            'no sideways scroll'
          ).equals(true)
        }
      })
    }
  }
})
