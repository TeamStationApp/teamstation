import { expect } from 'chai'

import type { ExpectItem } from '../../core/checkpoint'
import type { FixtureManifest } from '../../core/fixtures'
import type { HarnessContext } from '../../core/spec'
import { appLink, openInApp } from '../app/pointAtStack'
import { turnWheel, wheelAt } from '../iosWheel'
import { tapAboveTabBar } from '../platform/existingPlayerNative'
import { type PrivacyApi, privacyApi } from './namePrivacyApi'
import {
  buttonPoint,
  screenTexts,
  type UiNode,
  wheelLabels
} from './namePrivacyLogic'
import { signOutFromAccount } from './signOutPhone'

/**
 * The phone side of the player name privacy specs: the `name-privacy` world,
 * the app the runner pointed at the stack, signed out of anyone an earlier
 * run left in it and signed in as the scenario's person through the
 * password form. Every step is a maestro-d command on the device the runner
 * leased; pages are opened by the develop build's own links.
 */

/** What a signed-out app shows, and a signed-in one does not. */
const SIGNED_OUT = 'Sign in to TeamStation'
/** Time for the scoring screen to take a pitch: saved, and the deck ready. */
const PITCH_TAKEN_MS = 2000

export interface PrivacyPhone {
  world: FixtureManifest
  ids: Record<string, string>
  api: PrivacyApi
  phone: any
  platform: 'ios' | 'android'
  appId: string
  /** The app's pages the legacy pass named, as link paths. */
  paths: { team: string; roster: string; score: string }
  /** Opens `path` in the app and scrolls until `text` is on screen. */
  open: (path: string, text: string) => Promise<void>
  show: (text: string, timeout?: number) => Promise<void>
  tap: (text: string) => Promise<void>
  /** Taps the settings row, clear of the tab bar, and waits for its wheel. */
  openWheel: () => Promise<void>
  /**
   * Scores a pitch by its deck button's own name ("Ball"), once that button
   * is drawn and enabled, and waits for the play to be taken.
   */
  pitch: (label: string) => Promise<void>
  /** Every text on the screen now. */
  texts: () => Promise<string[]>
  /** One wheel stop: on iOS the system wheel turned to its label; on Android its row. */
  spin: (stop: number) => Promise<void>
  /**
   * From the team's settings showing `from`, opens the wheel, spins it
   * through `stops`, presses Use and waits for `label`.
   */
  choose: (from: string, stops: number[], label: string) => Promise<void>
  /** States what the screen shows now, as a checkpoint named `id`. */
  shot: (id: string, expect: ExpectItem[]) => Promise<void>
  /** Signs the app out, and the world's `role` in in its place. */
  as: (role: string) => Promise<void>
}

/** Signs the app out of whoever an earlier run left in it. */
async function signedOut(
  phone: any,
  appId: string,
  open: (path: string) => Promise<void>
): Promise<void> {
  await phone.launchApp({ appId, stopApp: true })
  const out: boolean = await phone
    .assertVisible({ text: SIGNED_OUT, timeout: 12_000 })
    .then(() => true)
    .catch(() => false)
  if (out) return
  await open('account')
  await signOutFromAccount(phone)
  await phone.assertVisible({ text: SIGNED_OUT, timeout: 15_000 })
}

/**
 * Seeds the `name-privacy` world, signs `role` in on the scenario's phone
 * and runs the scenario.
 */
export async function withPrivacyPhone(
  ctx: HarnessContext,
  role: string,
  run: (app: PrivacyPhone) => Promise<void>
): Promise<void> {
  const world = await ctx.fixture('name-privacy')
  const { ids } = world
  const platform = ctx.surface === 'ios-app' ? 'ios' : 'android'
  const appId = ctx.app(
    platform === 'ios' ? 'teamstation-ios' : 'teamstation-android'
  )
  const phone = await ctx.attach('phone', { platform, appId })
  const show = async (text: string, timeout = 30000): Promise<void> => {
    await phone.assertVisible({ text, timeout })
  }
  const tap = async (text: string): Promise<void> => {
    await phone.tapOn({ text, timeout: 20000 })
  }
  /**
   * A pitch's button by its point, not its text: Undo's button repeats the
   * last play's word, and a text match can take a pitch back instead.
   * maestro-d's cloud Android driver answers `waitForAnimationToEnd` at
   * once, so a pitch tapped while the last is being taken is lost: each
   * waits for the button to be enabled, and the next waits a beat.
   */
  const pitch = async (label: string): Promise<void> => {
    let point: string | undefined
    for (let read = 0; read < 30 && point == null; read++) {
      point = buttonPoint((await phone.hierarchy()) as UiNode, label)
      if (point == null) await new Promise(resolve => setTimeout(resolve, 500))
    }
    if (point == null)
      expect.fail(`No enabled ${label} button on the scoring deck`)
    await phone.tapOnPoint({ point })
    await new Promise(resolve => setTimeout(resolve, PITCH_TAKEN_MS))
  }
  const openWheel = async (): Promise<void> => {
    await tapAboveTabBar(phone, 'Player Name Privacy.*')
    await show('Show players as')
  }
  const labels = wheelLabels()
  const spin = async (stop: number): Promise<void> => {
    // On Android the same words also sit behind the dialog, so the row is
    // tapped by its test id.
    if (platform === 'ios')
      await turnWheel(
        phone,
        async () => await wheelAt(phone),
        labels[stop],
        labels
      )
    else
      await phone.tapOn({ id: `player-name-privacy-${stop}`, timeout: 20000 })
  }
  const open = async (path: string, text: string): Promise<void> => {
    await openInApp(phone, appId, appLink(path))
    await phone.scrollUntilVisible({ element: { text }, timeout: 30000 })
    await show(text)
  }
  const paths = {
    team: `groups/team/${ids.hawks}/settings`,
    roster: `teams/${ids.hawks}?tab=team`,
    score: `games/${ids.game}/score`
  }
  const as = async (who: string): Promise<void> => {
    await signedOut(phone, appId, async path => {
      await openInApp(phone, appId, appLink(path))
    })
    await ctx.signIn(who, phone)
  }
  await as(role)
  await run({
    world,
    ids,
    api: privacyApi(ctx, world),
    phone,
    platform,
    appId,
    paths,
    open,
    show,
    tap,
    openWheel,
    pitch,
    texts: async () => screenTexts((await phone.hierarchy()) as UiNode),
    spin,
    choose: async (from, stops, label) => {
      await open(paths.team, from)
      await openWheel()
      for (const stop of stops) await spin(stop)
      await tap('Use')
      await show(label)
    },
    shot: async (id, expected) => {
      await phone.waitForAnimationToEnd()
      await ctx.checkpoint(id, { expect: expected }, phone)
    },
    as
  })
}
