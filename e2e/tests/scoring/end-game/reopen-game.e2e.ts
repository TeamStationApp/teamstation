import { expect } from 'chai'

import type { TeamStationClient } from '../../../../src/common/api'
import type { ScoringAction } from '../../../../src/common/scoring/actions'
import { playsLostText } from '../../../../src/common/scoring/playsLost'
import type { FixtureManifest } from '../../../core/fixtures'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  clearSignInLimits,
  type HeroWindow,
  originOf,
  waitForPath,
  waitForText,
  windowAs
} from '../../../rigs/app-shell/gameHero'
import { heroLabels, WEB_DEVICE } from '../../../rigs/app-shell/gameHeroLogic'
import {
  type Accepts,
  comesTo,
  heroSays,
  watchChange
} from '../../../rigs/app-shell/heroMotion'
import { appFetchThroughWindow } from '../../../rigs/appFetch'
import { scriptLiteral } from '../../../rigs/pageScript'
import { apiAs } from '../../../rigs/scoring/phoneScorer'
import { waitSaved, webScorer } from '../../../rigs/scoring/webScorer'
import { openStoredSession } from '../runners/scoringWorld'

/**
 * Reopen game, in a finished game's settings: who is offered it, what it asks
 * to have confirmed for each kind of game, the scoring it opens, what others
 * see of the game meanwhile, and how the form moves as a confirmation or a
 * failure comes and goes.
 */

type Page = WebSession['web']

const PHONE: HeroWindow = {
  name: '430',
  size: { width: 430, height: 932 },
  touch: false
}
/** The two widths the form is watched at: the narrowest phone's and a wide window's. */
const WIDTHS: HeroWindow[] = [
  { name: '320', size: { width: 320, height: 844 }, touch: false },
  { name: '1200', size: { width: 1200, height: 900 }, touch: false }
]

/** The shortest phone's window: a form's confirmation and its failure do not both fit. */
const SHORT: HeroWindow = {
  name: '320x568',
  size: { width: 320, height: 568 },
  touch: false
}

const QUESTION =
  'Reopen this game? Its result leaves the standings until the game is ended again.'
const TOTALS = 'Hits, errors and other totals start again.'

interface World {
  ctx: HarnessContext
  ids: FixtureManifest['ids']
  /** The API as the division's administrator. */
  client: TeamStationClient
}

async function worldOf(ctx: HarnessContext): Promise<World> {
  const world = await ctx.fixture('reopen-games')
  await clearSignInLimits(ctx)
  const { client } = await apiAs(ctx, world.accounts.admin)
  return { ctx, ids: world.ids, client }
}

/** The open buttons a person reads as `label`: most of the form's have no other name. */
const buttons = (label: string): string =>
  `Array.from(document.querySelectorAll('[role="button"]')).filter(node =>
    node.closest('[aria-hidden="true"]') === null && node.checkVisibility({ visibilityProperty: true }) &&
    (node.getAttribute('aria-label') || node.textContent) === ${scriptLiteral(label)})`

const offers = async (page: Page, label: string): Promise<boolean> =>
  (await page.evaluate(`${buttons(label)}.length > 0`)) as boolean

/**
 * Waits for the enabled button, and brings it to the middle of the window
 * once the form is still: a tap would scroll to a button out of view.
 */
async function reach(session: WebSession, label: string): Promise<void> {
  await comesTo(
    `the button ${label}`,
    async () =>
      await session.web.evaluate(
        `${buttons(label)}.some(node => node.getAttribute('aria-disabled') !== 'true')`
      ),
    true
  )
  let last = ''
  for (let still = 0; still < 3;) {
    await session.m.evalBrowserScript({
      script: `${buttons(label)}[0].scrollIntoView({ block: 'center' }); return ''`,
      output: 'centred'
    })
    await new Promise(resolve => setTimeout(resolve, 100))
    const now = String(
      await session.web.evaluate(
        `[scrollY, document.documentElement.scrollHeight, ${buttons(label)}[0].getBoundingClientRect().top].join()`
      )
    )
    still = now === last ? still + 1 : 0
    last = now
  }
}

async function tap(session: WebSession, label: string): Promise<void> {
  await session.m.tapOn({ role: 'button', text: label })
}

async function press(session: WebSession, label: string): Promise<void> {
  await reach(session, label)
  await tap(session, label)
}

/** Opens a game's settings as a person does: from the gear on its page. */
async function openSettings(
  { ctx }: World,
  session: WebSession,
  gameId: string
): Promise<void> {
  await session.m.openLink({ link: `${originOf(ctx)}/games/${gameId}` })
  await session.m.tapOn({
    css: '[role="button"][aria-label="Event settings"]',
    timeout: 20000
  })
  await waitForPath(
    session,
    path => path === `/games/${gameId}/settings`,
    "the game's settings"
  )
  await waitForText(session, 'Swap home and away')
}

/** The page's scroller: the nearest view around the form that scrolls. */
const SCROLLER = `(() => {
  let node = ${buttons('Cancel')}[0];
  while (node && !(node.scrollHeight > node.clientHeight && /auto|scroll/.test(getComputedStyle(node).overflowY)))
    node = node.parentElement;
  return node || document.scrollingElement;
})()`

/** Reads the form to its end, as a person does by scrolling. */
async function toTheEnd({ m, web: page }: WebSession): Promise<void> {
  await comesTo(
    'Reopen game',
    async () => await page.evaluate(`${buttons('Reopen game')}.length > 0`),
    true
  )
  await comesTo(
    "the form's end",
    async () => {
      await m.scroll({ direction: 'DOWN' })
      await new Promise(resolve => setTimeout(resolve, 200))
      return await page.evaluate(
        `(() => { const node = ${SCROLLER}; return node.scrollHeight - node.clientHeight - node.scrollTop < 1; })()`
      )
    },
    true
  )
}

/**
 * Which of the buttons, or of the failures by their words, a person cannot
 * see whole, and why: nothing is scrolled to find out.
 */
async function unseen(page: Page, labels: readonly string[]): Promise<string> {
  const found: string[] = []
  for (const label of labels)
    found.push(
      (await page.evaluate(`(() => {
        const button = ${buttons(label)}[0] ||
          Array.from(document.querySelectorAll('[role="alert"]')).find(node => node.textContent === ${scriptLiteral(label)});
        if (button === undefined) return 'not drawn';
        const { left, right, top, bottom } = button.getBoundingClientRect();
        if (top < 0 || left < 0 || bottom > innerHeight || right > innerWidth)
          return 'from ' + Math.round(top) + ' to ' + Math.round(bottom) + ' of ' + innerHeight;
        // The middle of each side: its corners are round.
        const [x, y] = [(left + right) / 2, (top + bottom) / 2];
        for (const [atX, atY] of [[x, top + 1], [x, bottom - 1], [left + 1, y], [right - 1, y]])
          if (!button.contains(document.elementFromPoint(atX, atY))) return 'covered at ' + Math.round(atX) + ',' + Math.round(atY);
        return '';
      })()`)) as string
    )
  return labels
    .map((label, index) => `${label}: ${found[index]}`)
    .filter((_, index) => found[index] !== '')
    .join('; ')
}

/** What the open confirmation asks, up to its buttons. */
async function asked(page: Page, confirm: string): Promise<string | null> {
  return (await page.evaluate(`(() => {
    const [button] = ${buttons(confirm)};
    if (button === undefined) return null;
    let card = button.parentElement;
    while (card.textContent === button.textContent) card = card.parentElement;
    return String(card.firstElementChild.textContent);
  })()`)) as string | null
}

/** The form's failure, or null without one. */
async function failure(page: Page): Promise<string | null> {
  return (await page.evaluate(`(() => {
    const alerts = Array.from(document.querySelectorAll('[role="alert"]'))
      .filter(node => node.closest('[aria-hidden="true"]') === null && node.textContent !== '');
    return alerts.length === 0 ? null : alerts.map(node => node.textContent).join(' | ');
  })()`)) as string | null
}

/** The scoring screen's own account of the game: the score, the inning and the count. */
async function scorerSays(page: Page): Promise<string | null> {
  return (await page.evaluate(`(() => {
    for (const node of document.querySelectorAll('[aria-label]')) {
      const found = /\\S.* \\d+ · .* \\d+ · \\w+ \\d+\\w+ · \\d+ balls \\d+ strikes \\d+ outs/.exec(node.getAttribute('aria-label'));
      if (found !== null && node.checkVisibility()) return found[0];
    }
    return null;
  })()`)) as string | null
}

/** The same account of the game the server holds. */
async function serverSays(
  client: TeamStationClient,
  gameId: string
): Promise<{ says: string; actions: ScoringAction[] }> {
  const session = await openStoredSession(client, gameId)
  const line = session.state.liveData.linescore
  const { away, home } = session.state.gameData.teams
  return {
    says: `${away.name} ${line.teams.away.runs} · ${home.name} ${line.teams.home.runs} · ${line.inningState} ${line.currentInningOrdinal} · ${line.balls} balls ${line.strikes} strikes ${line.outs} outs`,
    actions: [...session.actions]
  }
}

/** Confirms the reopen, and waits for scoring to stand where the server has the game. */
async function reopensInto(
  { client }: World,
  session: WebSession,
  gameId: string
): Promise<string> {
  // Opened into view: nothing is scrolled to reach it.
  await comesTo(
    'what of the confirmation cannot be seen',
    async () => await unseen(session.web, ['Confirm reopen', 'Keep final']),
    ''
  )
  await tap(session, 'Confirm reopen')
  await waitForPath(
    session,
    path => path === `/games/${gameId}/score`,
    'the full scoring screen'
  )
  const { says } = await serverSays(client, gameId)
  await comesTo(
    'the scoring screen',
    async () => await scorerSays(session.web),
    says,
    30000
  )
  return says
}

/** Waits for a game page's hero to say `[status, actions, Live or Replay]`. */
async function heroComesTo(
  who: string,
  page: Page,
  says: [status: string, actions: string[], replay: string | null]
): Promise<void> {
  await comesTo(
    `${who}'s game page`,
    async () => {
      const hero = await heroSays(page)
      return hero == null ? null : [hero.status, hero.actions, hero.replay]
    },
    says
  )
}

/** A page of `role`'s for the work, closed whatever becomes of it. */
async function withPage(
  ctx: HarnessContext,
  role: string,
  window: HeroWindow,
  work: (session: WebSession) => Promise<void>,
  emulation: Parameters<typeof windowAs>[3] = {}
): Promise<void> {
  const session = await windowAs(ctx, role, window, emulation)
  try {
    await work(session)
  } finally {
    await session.close()
  }
}

/** `member` on the game's page beside `scorer` in its settings. */
async function scorerAndMember(
  world: World,
  gameId: string,
  work: (scorer: WebSession, member: WebSession) => Promise<void>
): Promise<void> {
  const { ctx } = world
  await withPage(ctx, 'member', PHONE, async member => {
    await member.m.openLink({ link: `${originOf(ctx)}/games/${gameId}` })
    await comesTo(
      "member's page of the finished game",
      async () => (await heroSays(member.web))?.status,
      'FINAL'
    )
    await withPage(
      ctx,
      'scorer',
      PHONE,
      async scorer => {
        await openSettings(world, scorer, gameId)
        await press(scorer, 'Reopen game')
        await work(scorer, member)
      },
      { observeNetwork: true }
    )
  })
}

/**
 * A form that gets shorter under a reader at its end scrolls the page, and
 * the app's tab bar makes way as for any scroll.
 */
const MAKES_WAY = /^tab-bar-pill$/

/**
 * A card closes fast enough that its edge passes over a whole button in one
 * frame, while the button fades.
 */
const closesOver: Accepts = (_name, flag, all) => {
  const buttonLeft = ({ kind, elements }: typeof flag): boolean =>
    kind === 'pop-out' && elements.every(label => CARD_BUTTON.test(label))
  return (
    buttonLeft(flag) ||
    // The same button, by its test id.
    (flag.kind === 'pop-out' &&
      flag.elements.every(label => label === 'settings-pill-button') &&
      all.some(
        other => buttonLeft(other) && other.times.at(-1) === flag.times.at(-1)
      ))
  )
}

/** The buttons of the form's confirmation cards. */
const CARD_BUTTON = /^(Confirm (reopen|withdrawal)|Keep (final|game))$/

/** Runs `check` at each width, and fails on all that jumped. */
async function atEachWidth(
  check: (window: HeroWindow, faults: string[]) => Promise<void>,
  widths: readonly HeroWindow[] = WIDTHS
): Promise<void> {
  const faults: string[] = []
  for (const window of widths) await check(window, faults)
  expect(faults, `what jumped: ${faults.join('; ')}`).deep.equals([])
}

/** Everything about the game a person who keeps it final must find unchanged. */
async function held({ client }: World, gameId: string): Promise<unknown> {
  const [game, scheduling, events] = await Promise.all([
    client.game(gameId),
    client.gameScheduling(gameId),
    client.gameEvents(gameId)
  ])
  return {
    status: game.status,
    score: [game.awayScore, game.homeScore],
    scheduling,
    events
  }
}

/** Opens each confirmation from another, and keeps the game as it is. */
async function keepsFinal(
  world: World,
  window: HeroWindow,
  faults: string[]
): Promise<void> {
  const { ctx, ids, client } = world
  const gameId = ids.recordedFinal
  const before = await held(world, gameId)
  const [away, home] = await Promise.all(
    [ids.awayTeam, ids.homeTeam].map(
      async id => (await client.group({ kind: 'team', id })).group.name
    )
  )
  const label = window.name
  await withPage(
    ctx,
    'admin',
    window,
    async session => {
      const { web: page } = session
      const since = await session.network.mark()
      await openSettings(world, session, gameId)
      /** Each confirmation's question, or null for one that is not open. */
      const open = async (): Promise<unknown> => [
        await asked(page, 'Confirm reopen'),
        await asked(page, 'Confirm withdrawal')
      ]
      const step = async (
        button: string,
        now: [string | null, string | null]
      ): Promise<void> => {
        await reach(session, button)
        await watchChange(
          `keep final ${label} ${button}`,
          [
            {
              name: 'admin',
              page,
              follows: async () => {
                await comesTo(`the form after ${button}`, open, now)
              }
            }
          ],
          async () => {
            await tap(session, button)
          },
          {
            dir: ctx.artifact('motion'),
            ignore: [MAKES_WAY]
          },
          { faults, accepts: closesOver }
        )
      }
      const withdrawal = (team: string): string =>
        `Withdraw ${team}? The game stays on the schedule as canceled due to withdrawal.`
      await step('Reopen game', [QUESTION, null])
      await step(`Withdraw ${away}`, [null, withdrawal(away)])
      await step(`Withdraw ${home}`, [null, withdrawal(home)])
      await step('Keep game', [null, null])
      await step('Reopen game', [QUESTION, null])
      await step('Keep final', [null, null])
      await ctx.checkpoint(
        `kept-final-${label}`,
        {
          expect: [{ text: 'Reopen game' }],
          readBack: async () => {
            const asked = await session.network.exchanges(
              { url: '/games/' },
              { since }
            )
            expect(
              asked,
              'the requests this page is seen to make'
            ).not.deep.equals([])
            expect(
              asked
                .filter(({ method }) => method !== 'GET')
                .map(({ method, path }) => `${method} ${path}`)
            ).deep.equals([])
            expect(await held(world, gameId)).deep.equals(before)
          }
        },
        session.m
      )
    },
    { observeNetwork: true }
  )
}

/**
 * Opens each confirmation from the end of the form, scrolling nothing: the
 * page itself brings it into view, clear of the tab bar.
 */
async function opensInView(
  world: World,
  window: HeroWindow,
  faults: string[]
): Promise<void> {
  const { ctx, ids, client } = world
  const [away, home] = await Promise.all(
    [ids.awayTeam, ids.homeTeam].map(
      async id => (await client.group({ kind: 'team', id })).group.name
    )
  )
  const label = window.name
  await withPage(ctx, 'admin', window, async session => {
    const { web: page } = session
    await openSettings(world, session, ids.recordedFinal)
    const step = async (
      button: string,
      seen: readonly string[]
    ): Promise<void> => {
      await watchChange(
        `in view ${label} ${button}`,
        [
          {
            name: 'admin',
            page,
            follows: async () => {
              await comesTo(
                `what cannot be seen after ${button}, ${label}`,
                async () => await unseen(page, seen),
                ''
              )
            }
          }
        ],
        async () => {
          await tap(session, button)
        },
        {
          dir: ctx.artifact('motion'),
          ignore: [MAKES_WAY]
        },
        { faults, accepts: closesOver }
      )
      // Still so once the page is at rest.
      expect(await unseen(page, seen), `${button}, ${label}`).equals('')
    }
    await toTheEnd(session)
    const opened = ['Reopen game', 'Confirm reopen', 'Keep final']
    await step('Reopen game', opened)
    await ctx.checkpoint(
      `in-view-${label}`,
      { expect: [{ text: 'Keep final' }] },
      session.m
    )
    for (const team of [away, home])
      await step(`Withdraw ${team}`, [
        `Withdraw ${team}`,
        'Confirm withdrawal',
        'Keep game'
      ])
    await step('Keep game', ['Reopen game', `Withdraw ${home}`])
    await step('Reopen game', opened)
  })
}

/** The shared Button's own change from its label to a spinner, and the row that dims with it. */
const BUSY =
  /^(Save|Confirm reopen|Swap home and away|\[(button|progressbar)\])$/

/**
 * Has the open page's reopens of the game answered with each of `reasons` in
 * turn, and the next one held until `window.__reopen.letGo` is called.
 */
async function refusesReopens(
  page: Page,
  gameId: string,
  reasons: readonly string[]
): Promise<void> {
  await appFetchThroughWindow(page)
  await page.evaluate(`(() => {
    const fetched = window.fetch;
    const reasons = ${JSON.stringify(reasons)};
    let letGo;
    const released = new Promise(resolve => { letGo = resolve; });
    window.__reopen = { held: false, letGo };
    window.fetch = async (what, asked) => {
      const url = String(typeof what === 'string' || what instanceof URL ? what : what.url);
      if (!url.endsWith(${scriptLiteral(`/games/${gameId}/reopen`)})) return await fetched(what, asked);
      const message = reasons.shift();
      if (message !== undefined)
        return new Response(JSON.stringify({ code: 'internal', message }), {
          status: 503,
          headers: { 'content-type': 'application/json' }
        });
      // Held until the form has been watched keeping the reason.
      window.__reopen.held = true;
      await released;
      return await fetched(what, asked);
    };
  })()`)
}

/** A reopen the server fails twice, then answers: the reason stands until each answer. */
async function refused(
  world: World,
  window: HeroWindow,
  faults: string[]
): Promise<void> {
  const { ctx, ids, client } = world
  const gameId = ids.recordedFinal
  const label = window.name
  await withPage(
    ctx,
    'scorer',
    window,
    async session => {
      const { web: page } = session
      await openSettings(world, session, gameId)
      await toTheEnd(session)
      await tap(session, 'Reopen game')
      const reasons = [
        'The server is restarting. Try again in a minute.',
        'The server is still restarting, and this game is as it was. Try again in a few minutes.'
      ]
      await refusesReopens(page, gameId, reasons)
      const confirms = async (
        step: string,
        reason: string,
        underWay = false
      ): Promise<void> => {
        await reach(session, 'Confirm reopen')
        await watchChange(
          `refused ${label} ${step}`,
          [
            {
              name: 'scorer',
              page,
              follows: async () => {
                if (underWay)
                  await comesTo(
                    'the attempt under way',
                    async () => await page.evaluate('window.__reopen.held'),
                    true
                  )
                await comesTo(
                  `the form's failure, ${step}`,
                  async () => await failure(page),
                  reason
                )
              }
            }
          ],
          async () => {
            await tap(session, 'Confirm reopen')
          },
          {
            dir: ctx.artifact('motion'),
            ignore: [BUSY, MAKES_WAY]
          },
          { faults, accepts: closesOver }
        )
      }
      try {
        await confirms('a failure', reasons[0])
        // The reason, and the card's buttons where there is room for both.
        const seen = async (reason: string): Promise<void> => {
          const labels =
            window === SHORT
              ? [reason, 'Reload game settings']
              : [reason, 'Confirm reopen', 'Keep final']
          expect(await unseen(page, labels), label).equals('')
        }
        await seen(reasons[0])
        expect(await asked(page, 'Confirm reopen')).equals(QUESTION)
        await ctx.checkpoint(
          `refused-${label}`,
          {
            expect: [{ text: 'Reload game settings' }],
            readBack: async () => {
              expect((await client.game(gameId)).status).equals('final')
            }
          },
          session.m
        )
        await confirms('another', reasons[1])
        await seen(reasons[1])
        // It stands while the next attempt runs, whose success leaves the form.
        await confirms('the next attempt', reasons[1], true)
      } finally {
        await page.evaluate('(window.__reopen.letGo(), true)')
      }
      await waitForPath(
        session,
        path => path === `/games/${gameId}/score`,
        'the full scoring screen'
      )
      expect((await client.game(gameId)).status).equals('inProgress')
    },
    { observeNetwork: true }
  )
}

export default defineHarness({
  id: 'scoring/end-game/reopen-game',
  title:
    'A finished game reopens from its settings into the full scorer, after a confirmation that says what it takes away, and every open page follows',
  kind: 'e2e',
  covers: [
    'src/app/App.tsx',
    'src/app/screens/EventSettingsScreen.tsx',
    'src/app/screens/GameFormScreen.tsx',
    'src/app/screens/gameDraft.ts',
    'src/app/components/InPlaceFade.tsx',
    'src/app/components/Reveal.tsx',
    'src/app/components/useOpensInView.tsx',
    'src/common/scoring/reopenEffect.ts',
    'src/server/games/reopenGame.ts',
    'src/server/routes/events.ts',
    'src/server/schedule/gameApprovals.ts'
  ],
  stack: 'isolated',
  fixtures: ['reopen-games'],
  exclusive: false,
  surfaces: {
    // The scoring screen draws in 3D: the Mac's Chrome, with its GPU.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 12,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    recorded: async ctx => {
      const world = await worldOf(ctx)
      const { ids, client } = world
      const gameId = ids.recordedFinal
      const ended = await serverSays(client, gameId)
      await scorerAndMember(world, gameId, async (scorer, member) => {
        await comesTo(
          'the confirmation',
          async () => await asked(scorer.web, 'Confirm reopen'),
          QUESTION
        )
        await ctx.checkpoint(
          'reopen-confirmation',
          { expect: [{ text: 'Keep final' }] },
          scorer.m
        )
        await reopensInto(world, scorer, gameId)
        // All that was scored before End Game, and nothing else.
        const reopened = await serverSays(client, gameId)
        expect(reopened.actions).deep.equals(
          ended.actions.filter(
            action => !(action.type === 'gameFlow' && action.kind === 'endGame')
          )
        )
        await heroComesTo('member', member.web, ['IN PROGRESS', [], 'Live'])
        await ctx.checkpoint(
          'reopened-scorer',
          { expect: [{ text: 'Open scoring menu' }] },
          scorer.m
        )
        await scorer.m.back()
        await waitForPath(
          scorer,
          path => path === `/games/${gameId}`,
          "the game's page"
        )
        await heroComesTo('scorer', scorer.web, [
          'IN PROGRESS',
          heroLabels(['scorekeeper'], WEB_DEVICE, 'inProgress'),
          'Live'
        ])
        await scorer.m.openLink({
          link: `${originOf(ctx)}/games/${gameId}/score`
        })
        const rig = webScorer(scorer, originOf(ctx), {
          observeNetwork: true
        })
        for (const label of [
          'Open scoring menu',
          'End Game',
          'Confirm End Game'
        ])
          await rig.click(label)
        await waitSaved(rig)
        await heroComesTo('member', member.web, ['FINAL', [], 'Replay'])
        await ctx.checkpoint(
          'ended-again',
          {
            expect: [{ text: 'Replay' }],
            readBack: async () => {
              expect(await serverSays(client, gameId)).deep.equals(ended)
            }
          },
          member.m
        )
      })
    },
    'keep-final': async ctx => {
      const world = await worldOf(ctx)
      await atEachWidth(async (window, faults) => {
        await keepsFinal(world, window, faults)
      })
    },
    'in-view': async ctx => {
      const world = await worldOf(ctx)
      await atEachWidth(
        async (window, faults) => {
          await opensInView(world, window, faults)
        },
        [...WIDTHS, PHONE]
      )
    },
    'score-only': async ctx => {
      const world = await worldOf(ctx)
      const { ids, client } = world
      const gameId = ids.scoreOnlyFinal
      await scorerAndMember(world, gameId, async (scorer, member) => {
        await comesTo(
          'the confirmation',
          async () => await asked(scorer.web, 'Confirm reopen'),
          `${QUESTION} ${TOTALS}`
        )
        const says = await reopensInto(world, scorer, gameId)
        expect(says).match(/ 4 · .* 9 · Bottom 6th · 0 balls 0 strikes 0 outs$/)
        await heroComesTo('member', member.web, ['live', [], null])
        await ctx.checkpoint(
          'score-only-scorer',
          { expect: [{ text: 'Open scoring menu' }] },
          scorer.m
        )
        const rig = webScorer(scorer, originOf(ctx), {
          observeNetwork: true
        })
        await rig.click('Ball')
        await comesTo(
          'the ball',
          async () => await scorerSays(scorer.web),
          says.replace('0 balls', '1 balls')
        )
        await waitSaved(rig)
        // Under way within the hour, its row says Live and the status nothing.
        await heroComesTo('member', member.web, ['', [], 'Live'])
        await ctx.checkpoint(
          'score-only-followed',
          {
            expect: [{ text: 'Live' }],
            readBack: async () => {
              expect((await serverSays(client, gameId)).says).equals(
                says.replace('0 balls', '1 balls')
              )
              const { awayScore, homeScore } = await client.game(gameId)
              expect([awayScore, homeScore]).deep.equals([4, 9])
            }
          },
          member.m
        )
      })
    },
    'imported-plays': async ctx => {
      const world = await worldOf(ctx)
      const { ids, client } = world
      const gameId = ids.importedFinal
      const final = await client.game(gameId)
      const { reopen: offered } = await client.gameScheduling(gameId)
      expect(offered?.effect).equals('deletePlays')
      expect(offered!.atBats, 'at-bats to delete').above(1)
      await scorerAndMember(world, gameId, async (scorer, member) => {
        await comesTo(
          'the confirmation',
          async () => await asked(scorer.web, 'Confirm reopen'),
          `${QUESTION} ${TOTALS} The imported plays, ${playsLostText(offered!)}, will be deleted. The score is kept.`
        )
        await ctx.checkpoint(
          'reopen-imported-warning',
          { expect: [{ text: 'Keep final' }] },
          scorer.m
        )
        const says = await reopensInto(world, scorer, gameId)
        expect(says).includes(` ${final.awayScore} · `)
        expect(says).includes(` ${final.homeScore} · `)
        await heroComesTo('member', member.web, ['IN PROGRESS', [], null])
        await ctx.checkpoint(
          'imported-followed',
          {
            expect: [{ text: 'IN PROGRESS' }],
            readBack: async () => {
              const { awayScore, homeScore } = await client.game(gameId)
              expect([awayScore, homeScore]).deep.equals([
                final.awayScore,
                final.homeScore
              ])
            }
          },
          member.m
        )
      })
    },
    'not-offered': async ctx => {
      const world = await worldOf(ctx)
      const { ids } = world
      await withPage(ctx, 'member', PHONE, async session => {
        await session.m.openLink({
          link: `${originOf(ctx)}/games/${ids.recordedFinal}`
        })
        await heroComesTo('member', session.web, ['FINAL', [], 'Replay'])
        expect(await offers(session.web, 'Event settings')).equals(false)
        await ctx.checkpoint(
          'member-no-gear',
          { expect: [{ text: 'Replay' }] },
          session.m
        )
      })
      for (const [role, gameId, withdraws] of [
        ['coach', ids.recordedFinal, true],
        ['scorer', ids.inProgressGame, false],
        ['admin', ids.inProgressGame, true]
      ] as const)
        await withPage(ctx, role, PHONE, async session => {
          await openSettings(world, session, gameId)
          await comesTo(
            `${role}'s Withdraw`,
            async () =>
              await session.web.evaluate(
                `Array.from(document.querySelectorAll('[role="button"]')).some(node => /^Withdraw /.test(node.textContent))`
              ),
            withdraws
          )
          expect(await offers(session.web, 'Cancel'), role).equals(true)
          expect(await offers(session.web, 'Reopen game'), role).equals(false)
          await ctx.checkpoint(
            `${role}-not-offered`,
            { expect: [{ text: 'Cancel' }] },
            session.m
          )
        })
    },
    refused: async ctx => {
      await atEachWidth(
        async (window, faults) => {
          await refused(await worldOf(ctx), window, faults)
        },
        [...WIDTHS, PHONE, SHORT]
      )
    }
  }
})
