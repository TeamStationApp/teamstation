/**
 * Points a leased phone's develop app at a server for its next fresh
 * launch, by the develop build's server link, then launches it fresh, so
 * the launch a test exercises is the ordinary one, talking to that server.
 * The phone is a device leased through Mason and attached by the run: the
 * link goes through the attached device, and nothing here runs a local
 * device tool. A stable build claims neither scheme, so the link reaches
 * only a develop build.
 */
export type AppPlatform = 'ios' | 'android'

/** What a leased phone needs from Mason. */
export interface ServerDevice {
  launchApp: (options: { appId: string; stopApp?: boolean }) => Promise<unknown>
  stopApp: (options: { appId: string }) => Promise<unknown>
  openLink: (options: { link: string }) => Promise<unknown>
  tapOn: (options: Record<string, unknown>) => Promise<unknown>
  assertVisible: (options: Record<string, unknown>) => Promise<unknown>
  hierarchy: () => Promise<unknown>
}

export const PHONE_SCHEME = 'teamstation-develop'

/** The link that keeps `origin` for the next launch (`clear` with none). */
export function serverLink(origin: string | null): string {
  return origin == null
    ? `${PHONE_SCHEME}://server?clear=1`
    : `${PHONE_SCHEME}://server?origin=${encodeURIComponent(origin)}`
}

/** `text` as a pattern that matches it literally. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** The host the app says it kept, which the link's message names. */
function hostOf(origin: string | null): string {
  return origin == null ? 'this build' : new URL(origin).host
}

/** A develop build's own link to a page of the app: `groups/league/x/scheduler`. */
export function appLink(path: string): string {
  return `${PHONE_SCHEME}://${path.replace(/^\/+/, '')}`
}

interface HierarchyNode {
  type?: string
  text?: string
  children?: HierarchyNode[]
}

/** Whether the hierarchy shows the system's `Open` button, as iOS asks before a link opens its app. */
export function showsOpen(root: unknown): boolean {
  const walk = (node: HierarchyNode | undefined): boolean =>
    node != null &&
    ((node.text === 'Open' &&
      (node.type == null || /button/i.test(node.type))) ||
      (node.children ?? []).some(walk))
  return root != null && typeof root === 'object' && walk(root)
}

/** Taps the system's `Open` only when the screen shows it. */
async function openWhenAsked(
  device: Pick<ServerDevice, 'tapOn' | 'hierarchy'>
): Promise<void> {
  if (showsOpen(await device.hierarchy()))
    await device.tapOn({ text: '^Open$' })
}

interface OpenInAppOptions {
  platform: AppPlatform
  appId: string
  link: string
  device: Pick<ServerDevice, 'stopApp' | 'openLink' | 'tapOn' | 'hierarchy'>
  sleep?: (ms: number) => Promise<void>
}

const realSleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Opens `link` in a leased phone's app from a stopped app, so the launch
 * reads it: the app routes only the link it was launched with. The leased
 * device delivers it; iOS may first ask whether to open the app, and its
 * `Open` is tapped only when it is shown.
 */
export async function openInApp(options: OpenInAppOptions): Promise<void> {
  const { platform, appId, link, device } = options
  await device.stopApp({ appId })
  await device.openLink({ link })
  if (platform !== 'ios') return
  // iOS draws its question a moment after the link is handed over.
  await (options.sleep ?? realSleep)(2500)
  await openWhenAsked(device)
}

export async function setServer(options: {
  platform: AppPlatform
  appId: string
  /** `https://<host>`, or null to go back to the build's own server. */
  origin: string | null
  /** The leased phone, attached through Mason. */
  device: ServerDevice
}): Promise<void> {
  const { platform, appId, origin, device } = options
  await device.stopApp({ appId })
  await device.openLink({ link: serverLink(origin) })
  const text = `.*${escapeRegExp(hostOf(origin))}.*Restart TeamStation.*`
  if (platform === 'ios') {
    // A trusted link goes straight to the app. Observe its acknowledgement
    // immediately, before looking for a system prompt that never appeared.
    try {
      await device.assertVisible({ text, timeout: 10000 })
    } catch {
      await openWhenAsked(device)
      await device.assertVisible({ text })
    }
  } else {
    await device.assertVisible({ text })
  }
  // A fresh launch, the ordinary one, now talking to the server kept.
  await device.launchApp({ appId, stopApp: true })
}
