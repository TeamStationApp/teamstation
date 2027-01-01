/**
 * Turns the conversation checks into harness scenarios. Each check of the
 * chat2 suite is one scenario: it seeds its own `conversation` world, signs
 * the viewer in on the surface it was handed, and runs that check's method
 * through the check, the checks before it in the same method being its
 * setup. A chat2 refusal (`Chat2Blocked`: a fixture part no world has) is
 * the harness's `BlockedError`, with its reason.
 */
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import {
  INIT_SCRIPT_GAP,
  masonGap,
  TEXT_SCALE_GAP
} from '../../../core/masonGap'
import { BlockedError } from '../../../core/result'
import type { HarnessContext, HarnessScenario } from '../../../core/spec'
import {
  Chat2Blocked,
  type Chat2Scenario,
  type Chat2Surface
} from '../../../fixtures/chat2Fixture'
import { withCleanups } from '../../../rigs/chat/cleanups'
import { conversationRun } from './conversationFixture'
import { Scenarios } from './conversationScenarios'
import { conversationUi, isPhysical, type WEB_SURFACES } from './conversationUi'

export type Method =
  Chat2Scenario | 'I1' | 'I2' | 'I3' | 'W1' | 'variants' | 'capture'

export type WebLayout = keyof typeof WEB_SURFACES

/** A check, by its method and its exact name in the method. */
export interface Check {
  method: Method
  check: string
  /** Set when the check cannot run on a harness at all, naming what is missing. */
  blocked?: string
  /** Set when no browser runs the check, saying why, such as the step Mason lacks; a phone still may. */
  webBlocked?: string
  /**
   * Set when the check drives only the API as the fixture's actors: it runs
   * alone, with no app sign-in and none of its method's earlier checks as
   * setup, since each of those is its own scenario on the same surface.
   */
  apiOnly?: true
}

/** Every check of the chat2 suite, by the scenario name it runs as. */
export const CHECKS: Record<string, Check> = {
  'list-identity-and-reachability': {
    method: 'E1',
    check: 'E1 list identity, blank preview and row reachability'
  },
  'list-pin-and-preview-keep-unread': {
    method: 'E1',
    check: 'E1 personal list pin and preview delivery does not mark read'
  },
  'avatar-photo-and-initials': {
    method: 'E1',
    check: 'E1 actual isolated photo plus missing/broken initials'
  },
  'compact-header-and-glass-scroll': {
    method: 'E2',
    check: 'E2 compact header, group/DM and glass scroll composition'
  },
  'multiline-composer-and-keyboard': {
    method: 'E2',
    check: 'E2 multiline composer, keyboard and small viewport'
  },
  'reply-focuses-before-typing': {
    method: 'E3',
    check:
      'E3 explicit Reply focuses before typing; cancellation keeps draft/file'
  },
  'failed-reply-retries-once': {
    method: 'E3',
    check: 'E3 failed reply retains owned send; retry delivers once'
  },
  'reply-gesture-focuses-target': {
    method: 'E3',
    check: 'E3 platform-supported explicit reply gesture focuses same target'
  },
  'hero-membership-and-mute': {
    method: 'E4',
    check: 'E4 hero, fixed membership exclusions and same-user mute'
  },
  'preference-failure-keeps-state': {
    method: 'E4',
    check: 'E4 preference failure is visible and preserves current state'
  },
  'spotlight-actions-and-dismissal': {
    method: 'E5',
    check: 'E5 incoming/outgoing/long/file spotlight actions and dismissal'
  },
  'tall-source-preview-bounded': {
    method: 'E5',
    check:
      'E5 partially scrolled tall source keeps selected preview bounded and reader unchanged'
  },
  'held-movement-cancels-reaction-and-pin-usable': {
    method: 'E5',
    check:
      'E5 movement before hold cancels; reaction and personal pin remain usable'
  },
  'copy-pin-and-own-delete': {
    method: 'E5',
    check: 'E5 actual Copy, personal pin and allowed fresh own Delete'
  },
  'keyboard-open-controls-reachable': {
    method: 'E5',
    check:
      'E5 keyboard-open short band keeps controls reachable and does not scroll reader'
  },
  'floating-pins-clear-target': {
    method: 'E6',
    check:
      'E6 personal floating pins, verified clear target and same-user state'
  },
  'pin-deletion-hides-removed-text': {
    method: 'E6',
    check: 'E6 fresh disposable pin deletion does not expose removed text'
  },
  'outside-page-pin-retry-keeps-draft': {
    method: 'E6',
    check:
      'E6 outside-page pin failure, actual Retry and cancellation preserve draft'
  },
  'one-then-zero-pins-restore-preferences': {
    method: 'E6',
    check: 'E6 one then zero personal pins and exact preference restoration'
  },
  'duplicate-name-member-choice': {
    method: 'E7',
    check: 'E7 duplicate-name current member choices and caret return'
  },
  'chooser-cancel-and-failed-send': {
    method: 'E7',
    check: 'E7 chooser cancel, token edit and failed send ownership'
  },
  'read-only-and-locked-history': {
    method: 'E8',
    check:
      'E8 actual read-only and isolated locked history, with ordinary identity lifecycle'
  },
  'keyboard-file-drop-and-delivery': {
    method: 'E8',
    check:
      'E8 preserved keyboard, branded actual file drag/drop and encrypted delivery'
  },
  'former-member-adult-and-size-denials': {
    method: 'E8',
    check:
      'E8 real former-member, included-adult and attachment-size API denials',
    apiOnly: true
  },
  'browser-without-webassembly': {
    method: 'E8',
    check: 'E8 actual browser without WebAssembly retains native distinction',
    webBlocked: INIT_SCRIPT_GAP
  },
  'middle-top-and-end-reader': {
    method: 'E9',
    check: 'E9 middle/top-zero/end reader with multiline reply/file retained'
  },
  'shared-chrome-returns-to-chat': {
    method: 'E9',
    check: 'E9 ordinary shared chrome routes return to selected chat'
  },
  'three-targets-and-badge-jumps': {
    method: 'E10',
    check:
      'E10 three new distinct attention targets, dedup and repeated badge jumps'
  },
  'cold-workspace-deferred-original': {
    method: 'E11',
    check:
      'E11 real cold workspace, deferred old-original request and completed classification'
  },
  'edit-and-delete-reduce-count': {
    method: 'E11',
    check:
      'E11 visible edit/delete reduce complete count; failed original discovery remains retryable'
  },
  'back-cancels-unresolved-verification': {
    method: 'E11',
    check:
      'E11 Back cancels unresolved verification without consuming unseen; empty history terminates'
  },
  'empty-older-page-keeps-reader': {
    method: 'E11',
    check:
      'E11 injected terminal empty older page preserves actual reader compensation'
  },
  'account-switch-clears-reader': {
    method: 'E11',
    check:
      'E11 real public account switch clears old reader, draft and attention'
  },
  'legacy-identity-and-history': {
    method: 'I1',
    check: 'I1 preserved installed legacy identity and encrypted history',
    // Parked on 2026-12-09. The stack can serve the pinned baseline web build
    // (`ctx.stack.builds`), and the identity-full-width world makes a legacy
    // (gumbo-id) account, but I1 reads two inputs nothing makes yet.
    blocked:
      'parked: I1 needs a browser profile written by the baseline build for a legacy (gumbo-id) viewer, and a description of what that build wrote there (its chat identity and encrypted history: a text, a reply with numeric mentions, and a photo); neither exists yet'
  },
  'full-width-account-key-rotation': {
    method: 'I2',
    // The identity-full-width world's fresh viewer and legacy peer, laid
    // over the conversation fixture by `conversationRun`.
    check:
      'I2 full-width account with mixed replies, mentions, files and linked-device rotation'
  },
  'isolated-platform-persistence': {
    method: 'I3',
    check:
      'I3 isolated real platform persistence and injected adapter write refusal'
  },
  'web-continuity-after-sign-out': {
    method: 'W1',
    check:
      'W1 current installed post-lifecycle account, history, identity and persistence',
    blocked:
      'needs an earlier run’s reviewed post-lifecycle continuation plan (the revoked original web device, its baseline, revocation evidence and review), which no world or stack writes'
  },
  'light-sweep': { method: 'variants', check: 'E12 light changed-state sweep' },
  'dark-sweep': { method: 'variants', check: 'E12 dark changed-state sweep' },
  'large-text-sweep': {
    method: 'variants',
    check: 'E12 large-text changed-state sweep',
    webBlocked: TEXT_SCALE_GAP
  },
  'reduced-transparency-sweep': {
    method: 'variants',
    check: 'E12 reduced-transparency changed-state sweep',
    webBlocked: 'Reduce Transparency is neither supported nor tested'
  },
  'composition-capture': { method: 'capture', check: '' }
}

/** The avatar check on a stack with no Space, where the world keeps no pictures. */
const NO_AVATAR_PICTURES =
  'needs people whose profile picture is stored on the stack’s Space, one with none and one whose picture is broken (the avatar probe), which no world uploads'

/** The avatar check where the stack's Space refused the world's pictures, by its reason. */
const avatarPicturesRefused = (failure: string): string =>
  `needs people whose profile picture is stored on the stack’s Space, one with none and one whose picture is broken (the avatar probe), and the stack’s Space refused the world’s pictures: ${failure}`

/** Why a phone cannot run a sweep, or undefined when it can. */
function sweepGap(name: string, surface: Chat2Surface): string | undefined {
  if (surface === 'android')
    return masonGap(
      'appearance-recipes',
      'no Android bench phone is marked for appearance changes, and none is set and read back yet'
    )
  if (surface === 'ios' && name === 'reduced-transparency-sweep')
    return masonGap(
      'reduced-transparency',
      'Mason sets no Reduce Transparency on an iPhone (mason#149)'
    )
  return undefined
}

/**
 * The checks of `name`'s method it does not run, each with why: one blocked
 * on this surface, every other one for an API check, and on a phone every
 * other sweep, since each puts the phone back and is none's setup.
 */
export function skippedChecks(
  name: string,
  native: boolean
): Map<string, string> {
  const check = CHECKS[name]
  const alone = native && check.method === 'variants'
  const blocked = (other: Check): boolean =>
    other.blocked != null || (!native && other.webBlocked != null)
  return new Map(
    Object.values(CHECKS)
      .filter(
        other =>
          other.method === check.method &&
          (blocked(other) || check.apiOnly === true || alone) &&
          other.check !== check.check
      )
      .map((other): [string, string] => [
        other.check,
        blocked(other)
          ? 'blocked check'
          : alone
            ? 'a sweep of its own'
            : 'not setup for an API check'
      ])
  )
}

function chat2Surface(ctx: HarnessContext, layout: WebLayout): Chat2Surface {
  if (ctx.surface === 'ios-app') return 'ios'
  if (ctx.surface === 'android-app') return 'android'
  if (ctx.surface === 'web-chromium') return layout
  throw new BlockedError(`the conversation checks do not run on ${ctx.surface}`)
}

/** The scenario that runs `name`'s check on the surface, in the browser at `layout`. */
export function checkScenario(
  name: string,
  layout: WebLayout = 'web-wide'
): HarnessScenario {
  const check = CHECKS[name]
  if (check == null) throw new Error('No conversation check ' + name)
  return async ctx => {
    if (check.blocked != null) throw new BlockedError(check.blocked)
    const surface = chat2Surface(ctx, layout)
    const native = surface === 'ios' || surface === 'android'
    if (!native && check.webBlocked != null)
      throw new BlockedError(check.webBlocked)
    const gap =
      check.method === 'variants' ? sweepGap(name, surface) : undefined
    if (gap != null) throw new BlockedError(gap)
    // I3 opens the chat crypto bench, which a web bundle holds only when
    // built with TS_CHAT_BENCH=1: the stack's own commit so built, and served.
    if (check.method === 'I3' && !native) {
      await ctx.stack.builds.build('bench', { webEnv: { TS_CHAT_BENCH: '1' } })
      await ctx.stack.builds.serve({ web: 'bench' })
    }
    const phone = native ? ctx.attached('phone') : undefined
    const appId = native
      ? ctx.app(surface === 'ios' ? 'teamstation-ios' : 'teamstation-android')
      : // A page has no app id; the web build is the stack's own.
        ctx.stack.origin
    const run = await conversationRun(
      ctx,
      surface,
      appId,
      phone == null ? false : await isPhysical(phone),
      // Only E11 pays for its cold multi-page history; I2 lays its own world over the fixture.
      { historyStress: check.method === 'E11', method: check.method }
    )
    // Every resource opened is closed, each even when an earlier step threw:
    // the engines though the UI never opened, the session though the
    // observations could not be written. The scenario's own failure is what
    // it reports; a cleanup failing after it is only logged.
    let opened: Awaited<ReturnType<typeof conversationUi>> | undefined
    let scenarios: Scenarios | undefined
    await withCleanups(async () => {
      try {
        if (name === 'avatar-photo-and-initials' && run.f.avatarProbe == null)
          throw new BlockedError(
            run.picturesFailure == null
              ? NO_AVATAR_PICTURES
              : avatarPicturesRefused(run.picturesFailure)
          )
        opened = await conversationUi(ctx, run.f, surface, check.method)
        if (opened.web != null) run.observe(opened.web.network)
        scenarios = new Scenarios(run.f, opened.ui, check.method)
        scenarios.ownAccess = run.access
        scenarios.artifact = ctx.artifact
        if (check.check !== '') scenarios.stopAfter = check.check
        scenarios.skipChecks = skippedChecks(name, native)
        if (check.method === 'capture') await scenarios.capture()
        else if (check.method === 'variants') await scenarios.variants()
        else if (check.method === 'W1') await scenarios.W1()
        else if (check.method === 'I3') await scenarios.run('I3')
        else {
          if (check.apiOnly !== true) await scenarios.signIn()
          await scenarios.run(check.method)
        }
        if (check.check !== '')
          assert.equal(
            scenarios.stoppedAfter,
            check.check,
            'The scenario’s check must have run'
          )
      } catch (error) {
        if (error instanceof Chat2Blocked)
          throw new BlockedError(error.message, { cause: error })
        throw error
      }
    }, [
      () => scenarios?.close(),
      () => {
        run.close()
      },
      () => {
        if (opened != null)
          writeFileSync(
            ctx.artifact('conversation-observations.json'),
            JSON.stringify(
              {
                steps: opened.ui.steps,
                observations: scenarios?.observations ?? []
              },
              null,
              2
            )
          )
      },
      async () => await opened?.close()
    ])
  }
}

/** The named checks as scenarios, in the browser at the wide desktop size. */
export function checkScenarios(
  names: string[]
): Record<string, HarnessScenario> {
  return Object.fromEntries(names.map(name => [name, checkScenario(name)]))
}

/** The named checks at the phone-width (`-narrow`) and touch (`-touch`) browser sizes. */
export function phoneWidthScenarios(
  names: string[]
): Record<string, HarnessScenario> {
  return Object.fromEntries(
    names.flatMap(name => [
      [name + '-narrow', checkScenario(name, 'web-narrow')],
      [name + '-touch', checkScenario(name, 'web-touch')]
    ])
  )
}
