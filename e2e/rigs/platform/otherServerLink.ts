import { BlockedError } from '../../core/result'
import type { HarnessContext } from '../../core/spec'

/**
 * The iOS scene specs' navigation: the signed-out app's sign-in screen, a
 * sign-in link naming another server, and typing on the sign-in screen.
 *
 * Each link names another server (the stack's pages stand-in), with a token
 * nobody issued, so the app refuses it without spending it, on a screen
 * unlike the sign-in screen the scenario starts from. Reaching that screen is
 * what proves the link arrived.
 */

export const SIGN_IN = 'Sign in to TeamStation'
export const REFUSED = 'This link is for another server'
/** What the background scenario types: an address on a reserved domain, never sent. */
export const TYPED = 'scene@example.test'
const PLACEHOLDER = 'parent@example.com'
const UNISSUED_TOKEN = 'e2eWrongServerToken0123456789abcdefghij'

/** What the scene specs need from the attached maestro-d device. */
export interface SceneDevice {
  launchApp: (options?: Record<string, unknown>) => Promise<unknown>
  stopApp: (options?: Record<string, unknown>) => Promise<unknown>
  openLink: (options: { link: string }) => Promise<unknown>
  tapOn: (options: Record<string, unknown>) => Promise<unknown>
  inputText: (options: { text: string }) => Promise<unknown>
  pressKey: (options: { key: string }) => Promise<unknown>
  assertVisible: (options: Record<string, unknown>) => Promise<unknown>
  extendedWaitUntil: (options: Record<string, unknown>) => Promise<unknown>
  setOrientation: (options: { orientation: string }) => Promise<unknown>
  hierarchy: () => Promise<HierarchyNode>
}

export interface HierarchyNode {
  type?: string
  children?: HierarchyNode[]
}

export function flatten(node: HierarchyNode): HierarchyNode[] {
  return [node, ...(node.children ?? []).flatMap(flatten)]
}

/**
 * The installed build's app links: the https origin it claims for its
 * universal links, without a trailing slash, and the custom scheme only it
 * claims, as a link's start (`ctx.appLinkOrigin`, `ctx.appLinkScheme`, read
 * from the build's Mason config).
 */
export function appLinksOf(ctx: HarnessContext): {
  origin: string
  scheme: string
} {
  return {
    origin: ctx.appLinkOrigin.replace(/\/$/, ''),
    scheme: ctx.appLinkScheme
  }
}

/** The other server a refused link names: the stack's pages stand-in. */
export function otherServerOf(ctx: HarnessContext): string {
  const pages = ctx.stack.pagesOrigin
  if (pages == null || pages === '') {
    throw new BlockedError('this stack has no pages stand-in')
  }
  return new URL(pages).origin
}

/**
 * The same sign-in link two ways: at the build's app-link origin (`web`) and
 * by the build's own scheme (`scheme`), each naming `otherServer` with a
 * token nobody issued.
 */
export function otherServerLinks(
  links: { origin: string; scheme: string },
  otherServer: string
): { web: string; scheme: string } {
  const path = `signin/${UNISSUED_TOKEN}?server=${encodeURIComponent(otherServer)}`
  return { web: `${links.origin}/${path}`, scheme: `${links.scheme}${path}` }
}

/** Launches the app afresh and waits for its signed-out sign-in screen. */
export async function signInScreen(
  m: SceneDevice,
  appId: string
): Promise<void> {
  await m.launchApp({ appId, stopApp: true })
  await m.extendedWaitUntil({ visible: { text: SIGN_IN }, timeout: 30000 })
}

/** Whether `text` comes on screen within `timeout`. */
async function shows(
  m: SceneDevice,
  text: string,
  timeout: number
): Promise<boolean> {
  try {
    await m.assertVisible({ text, timeout })
    return true
  } catch {
    return false
  }
}

/** Waits for the refusal of a link just opened, answering iOS's `Open` prompt when it asks. */
export async function refused(m: SceneDevice): Promise<void> {
  if (await shows(m, '^Open$', 3000)) await m.tapOn({ text: '^Open$' })
  await m.extendedWaitUntil({ visible: { text: REFUSED }, timeout: 30000 })
}

/**
 * Waits for the keyboard the tap brought up. `tapOn` returns as the field
 * takes focus, and a keystroke sent while the keyboard is still coming up is
 * dropped.
 */
export async function keyboardUp(m: SceneDevice): Promise<void> {
  const end = Date.now() + 10000
  while (
    !flatten(await m.hierarchy()).some(node =>
      (node.type ?? '').endsWith('Keyboard')
    )
  ) {
    if (Date.now() > end) throw new Error('The keyboard did not come up')
    await new Promise(resolve => setTimeout(resolve, 250))
  }
}

/**
 * Types `TYPED` into the e-mail field a character at a time. On a physical
 * phone a burst of automated keystrokes outruns the field and lands out of
 * order. A simulator can still lose a keystroke while the keyboard settles,
 * so the field is checked, and emptied with its clear button and typed again
 * when it does not hold `TYPED`, up to three times. Typing is not what the
 * scenario is about; the field keeping it through the background is.
 */
export async function typeOnSignInScreen(
  m: SceneDevice,
  appId: string
): Promise<void> {
  await signInScreen(m, appId)
  await m.tapOn({ text: PLACEHOLDER })
  await keyboardUp(m)
  for (let attempt = 1; ; attempt++) {
    for (const character of TYPED) await m.inputText({ text: character })
    if (await shows(m, TYPED, 3000)) return
    if (attempt === 3) {
      // The last look: it throws when the field still lacks the address,
      // and ends the typing when the field has caught up after all.
      await m.assertVisible({ text: TYPED, timeout: 1000 })
      return
    }
    await m.tapOn({ id: 'Clear E-mail address' })
    await m.tapOn({ text: PLACEHOLDER })
    await keyboardUp(m)
  }
}
