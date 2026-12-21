import { launchAppFresh, onCloudPhone } from '../../core/cloudPhone'
import type { FixtureAccount } from '../../core/fixtures'
import { BlockedError } from '../../core/result'
import type { HarnessContext, StackControl } from '../../core/spec'
import { tapAboveTabBar } from '../platform/existingPlayerNative'
import { appLink, openInApp, pointAtStack } from './pointAtStack'

/**
 * The password form on Account in the TeamStation app on iOS and Android, as
 * account/password/native-form and account/password/native-preparing reach
 * it. Neither records nor shapes here: the runner reads a spec's imports for
 * steps a cloud phone lacks, and native-form's rows keep cloud phones.
 */

/**
 * The cloud Android phones this run attached. On one, Appium's hideKeyboard
 * sends the app behind the launcher (Device Farm Pixels), so the keyboard is
 * put away by dragging the page, which Screen's keyboardDismissMode="on-drag"
 * answers.
 */
const cloudAndroid = new WeakSet<object>()

/**
 * Taps the field reading `label` once it is in the tree and clear of the
 * floating tab bar: a tap on a field under the bar opened the Schedule tab
 * instead, or landed under the system bar (the Android phones, triage 1–4).
 */
export async function focusField(m: any, label: string): Promise<void> {
  await m.scrollUntilVisible({ element: { text: label }, direction: 'DOWN' })
  await tapAboveTabBar(m, label)
}

/** Whether the screen's tree has a node reading `text`. */
async function onScreen(m: any, text: string): Promise<boolean> {
  const has = (node: any): boolean =>
    node != null &&
    (node.text === text ||
      node.accessibilityText === text ||
      (node.children ?? []).some(has))
  return has(await m.hierarchy())
}

/**
 * Clears a field by its label, types `value`, and puts the keyboard away. A
 * field holding text shows "Clear <label>", which empties it: on the Galaxy
 * S23 `eraseText` left "Example8" in both fields and "abc" went on after it
 * (11 bullets, "✓ At least 8 characters"), so the field's own Clear is
 * used, and `eraseText` only where there is none.
 */
export async function fill(
  m: any,
  label: string,
  value: string
): Promise<void> {
  await focusField(m, label)
  if (await onScreen(m, `Clear ${label}`)) {
    await m.tapOn({ text: `Clear ${label}` })
    await focusField(m, label)
  } else {
    await m.eraseText({ characters: 100 })
  }
  await m.inputText({ text: value })
  if (cloudAndroid.has(m)) {
    await m.swipe({ start: '50%,45%', end: '50%,35%', duration: 400 })
  } else {
    await m.hideKeyboard()
  }
}

function controlOf(ctx: HarnessContext): StackControl {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError(
      'this stack has no control routes to clear the password with'
    )
  return control
}

/**
 * The app signed in as the world's player, an account with no password yet
 * (as the benchmark's was), on Account with its password form open; with
 * `open: false`, on Account with "Set password" in view, not yet tapped.
 */
export async function openPasswordForm(
  ctx: HarnessContext,
  { open = true }: { open?: boolean } = {}
): Promise<{ m: any; player: FixtureAccount }> {
  const control = controlOf(ctx)
  const world = await ctx.fixture('team-with-roster')
  const player = world.accounts.player
  const appId = ctx.app(
    ctx.surface === 'ios-app' ? 'teamstation-ios' : 'teamstation-android'
  )
  const m = await ctx.attach('user', { appId })
  if (ctx.surface === 'android-app' && onCloudPhone(m)) cloudAndroid.add(m)
  await launchAppFresh(m, { appId })
  await pointAtStack(m, ctx.stack.origin, appId)
  await ctx.signIn('player')
  await control.sql('UPDATE users SET password_hash = NULL WHERE id = $1', [
    player.userId
  ])
  await openInApp(m, appId, appLink('account'))
  await m.scrollUntilVisible({
    element: { text: 'Set password' },
    direction: 'DOWN'
  })
  if (open) await m.tapOn({ text: 'Set password' })
  return { m, player }
}

/** The surfaces both password-form specs run on. */
export const PASSWORD_FORM_DEVICES = {
  'ios-app': {
    devices: [
      { role: 'user', needs: ['ios-phone'], simulator: 'allowed' as const }
    ]
  },
  'android-app': {
    devices: [
      {
        role: 'user',
        needs: ['android-phone'],
        simulator: 'allowed' as const
      }
    ]
  }
}
