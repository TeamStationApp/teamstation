import { appendFileSync } from 'node:fs'

import { expect } from 'chai'

import type { ExpectItem } from '../../core/checkpoint'
import type { FixtureManifest } from '../../core/fixtures'
import { isWaitTimeout } from '../../core/masonPage'
import type { HarnessContext, WebSession } from '../../core/spec'
import { type PrivacyApi, privacyApi } from './namePrivacyApi'
import { wheelLabels } from './namePrivacyLogic'

/**
 * The web side of the player name privacy specs: the `name-privacy` world,
 * and one phone-sized browser per person, each signed in through the
 * password form, so a step as another reader is that reader's own page.
 */

/** The phone-sized window the legacy pass used: 402 by 874, with touch. */
export const PHONE_WINDOW = { width: 402, height: 874 }

/** One person's page. */
export interface RolePage {
  session: WebSession
  /** Opens `path` on the stack and waits for `text` on the page. */
  open: (path: string, text: string) => Promise<void>
  /** Opens the page it is on again. */
  reload: () => Promise<void>
  /** Waits for `text` on the page as shown (`innerText`). */
  contains: (text: string) => Promise<void>
  /** `text` is nowhere in the page. */
  absent: (text: string) => Promise<void>
  /** Taps the control `text` names. */
  tap: (text: string) => Promise<void>
  /** States what the page shows now, as a checkpoint named `id`. */
  shot: (id: string, expect: ExpectItem[]) => Promise<void>
  /** On a settings page, opens the wheel on `row`, spins it to `stop` and presses Use. */
  choose: (row: string, stop: number) => Promise<void>
  /** Opens `path`'s settings, chooses `stop` from `row`, and waits for `text`. */
  setOn: (
    path: string,
    row: string,
    stop: number,
    text: string
  ) => Promise<void>
  /** A lineup reads `1. <name>` first; rows wrap between names, so lines are read as one. */
  batsFirst: (name: string) => Promise<void>
}

export interface PrivacyWeb {
  world: FixtureManifest
  ids: Record<string, string>
  api: PrivacyApi
  /** The pages the legacy pass named. */
  routes: {
    league: string
    spring: string
    fall: string
    competing: string
    team: string
    roster: string
    player: string
    box: string
  }
  /** The page of `role`, signed in on first use. */
  as: (role: string) => Promise<RolePage>
  /**
   * Logs the public names, as a teammate, who may read no full name, and
   * the board read them, under `label` in `public-names.log`.
   */
  publicNames: (label: string) => Promise<void>
}

/**
 * Rethrows `error` unless it is a wait that ran out on a page that answers:
 * only that is a check that failed. A read that broke is the test breaking,
 * as it came.
 */
function onlyRanOut(error: unknown): void {
  if (!isWaitTimeout(error) || error.lastError !== undefined) throw error
}

/**
 * Seeds the `name-privacy` world for this scenario, runs it, and closes
 * every page it opened.
 */
export async function withPrivacyWeb(
  ctx: HarnessContext,
  run: (web: PrivacyWeb) => Promise<void>
): Promise<void> {
  const world = await ctx.fixture('name-privacy')
  const { ids } = world
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  const api = privacyApi(ctx, world)
  const pages = new Map<string, RolePage>()
  const sessions: WebSession[] = []

  const pageOf = (session: WebSession): RolePage => {
    const { m } = session
    const contains = async (text: string): Promise<void> => {
      await session.web
        .waitFor(
          (wanted: string) => document.body.innerText.includes(wanted),
          { timeout: 30000 },
          text
        )
        .catch(async (error: unknown) => {
          onlyRanOut(error)
          console.error(
            'Missing text',
            text,
            await session.web.evaluate(() => document.body.innerText)
          )
          expect.fail(`The page never showed "${text}": ${String(error)}`)
        })
    }
    const absent = async (text: string): Promise<void> => {
      const shown = await session.web.evaluate(() => document.body.textContent)
      expect(shown).not.includes(text)
    }
    const open = async (path: string, text: string): Promise<void> => {
      await m.openLink({ link: origin + path })
      await contains(text)
    }
    const tap = async (text: string): Promise<void> => {
      await m.tapOn({ text, role: 'button', timeout: 15000 })
    }
    const choose = async (row: string, stop: number): Promise<void> => {
      await m.tapOn({ css: `[aria-label^="Player Name Privacy, ${row}"]` })
      await contains('Show players as')
      await m.tapOn({ css: `[data-testid="player-name-privacy-${stop}"]` })
      // The wheel settles before Use, as a person's would. A tap on a row
      // scrolls the wheel, and react-native-web's ScrollView reports the
      // scroll's end 100 ms later even when the wheel has gone by then; the
      // wheel's handler then sets the row's value again, and the sheet
      // opens again over the saved value (an app race, in the report).
      await session.web.waitFor(
        (wanted: string) =>
          document.querySelector(`[aria-label="${wanted}"]`) != null,
        { timeout: 15000 },
        `Show players as: ${wheelLabels()[stop]}`
      )
      await m.waitForAnimationToEnd()
      await tap('Use')
      await m.waitForAnimationToEnd()
      // The wheel's sheet leaves once its value is saved, which can outlast
      // the animation: wait for it to go, then say it is gone.
      await session.web
        .waitFor(
          (wanted: string) =>
            !String(document.body.textContent).includes(wanted),
          { timeout: 15000 },
          'Show players as'
        )
        .catch(onlyRanOut)
      await absent('Show players as')
    }
    return {
      session,
      open,
      reload: async () => {
        await m.openLink({ link: await session.web.url() })
      },
      contains,
      absent,
      tap,
      shot: async (id, expected) => {
        await m.waitForAnimationToEnd().catch(() => undefined)
        await ctx.checkpoint(id, { expect: expected }, m)
      },
      choose,
      setOn: async (path, row, stop, text) => {
        await open(path, 'Player Name Privacy')
        await choose(row, stop)
        await contains(text)
      },
      batsFirst: async name => {
        await session.web
          .waitFor(
            (wanted: string) =>
              document.body.innerText.replace(/\s+/g, ' ').includes(wanted),
            { timeout: 30000 },
            `1. ${name}`
          )
          .catch(async (error: unknown) => {
            onlyRanOut(error)
            console.error(
              'Missing text',
              `1. ${name}`,
              await session.web.evaluate(() => document.body.innerText)
            )
            expect.fail(`The page never showed "1. ${name}": ${String(error)}`)
          })
      }
    }
  }

  const web: PrivacyWeb = {
    world,
    ids,
    api,
    routes: {
      league: `/groups/league/${ids.league}/settings`,
      spring: `/groups/division/${ids.spring}/settings`,
      fall: `/groups/division/${ids.fall}/settings`,
      competing: `/groups/division/${ids.tournament}/settings`,
      team: `/groups/team/${ids.hawks}/settings`,
      roster: `/teams/${ids.hawks}?tab=team`,
      player: `/players/${ids.alex}`,
      box: `/games/${ids.game}?tab=boxScore`
    },
    as: async role => {
      const known = pages.get(role)
      if (known != null) return known
      const session = await ctx.browser(PHONE_WINDOW, { touch: PHONE_WINDOW })
      sessions.push(session)
      await session.m.openLink({ link: `${origin}/` })
      await ctx.signIn(role, session.m)
      const made = pageOf(session)
      pages.set(role, made)
      return made
    },
    publicNames: async label => {
      appendFileSync(ctx.artifact('public-names.log'), `# ${label}\n`)
      const teammate = '-H "authorization: Bearer $TEAMMATE"'
      await api.logged(
        'public-names.log',
        `curl -s ${teammate} "$BASE/players/$ALEX?forTeam=$HAWKS"`,
        `/players/${ids.alex}?forTeam=${ids.hawks}`,
        'teammate'
      )
      await api.logged(
        'public-names.log',
        `curl -s ${teammate} "$BASE/teams/$HAWKS/roster"`,
        `/teams/${ids.hawks}/roster`,
        'teammate'
      )
      await api.logged(
        'public-names.log',
        'curl -s "$BASE/scoreboard/$GAME"',
        `/scoreboard/${ids.game}`
      )
    }
  }
  try {
    await run(web)
  } finally {
    for (const session of sessions) await session.close().catch(() => undefined)
  }
}
