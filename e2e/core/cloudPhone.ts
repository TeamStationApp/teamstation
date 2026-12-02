/**
 * Cloud phones: AWS Device Farm's, leased through the hub that holds its
 * credentials. Device Farm's managed Appium refuses a launch that clears the
 * app's state, and a cloud phone comes to a run with the app freshly
 * installed, so the first fresh launch of a scenario on one needs no clear.
 *
 * Rigs launch fresh through `launchAppFresh` and never name the clear
 * themselves: the devops runner's scanner (`cloud.mjs` `scanSource`) keeps
 * any spec off the cloud whose source, or a rig it imports, names it, and it
 * does not read e2e/core, where the harness's own steps are defined.
 */

/** The devices the harness attached for a role the runner leased in the cloud. */
const cloudPhones = new WeakSet<object>()
/** The cloud phones a scenario has launched fresh once already. */
const launchedFresh = new WeakSet<object>()

/** A Device Farm device's hub id: `df-<hex>`, followed by `@<hub machine>` across the mesh. */
const DEVICE_FARM_ID = /^df-[0-9a-f]+(?:@|$)/i

/** Whether a hub device id names a Device Farm phone. */
export function isCloudDeviceId(id: string): boolean {
  return DEVICE_FARM_ID.test(id)
}

/** Marks a device the harness attached as a cloud phone. */
export function markCloudPhone(device: object): void {
  cloudPhones.add(device)
}

/** Whether the harness attached `device` for a role leased in the cloud. */
export function onCloudPhone(device: unknown): boolean {
  return device != null && typeof device === 'object' && cloudPhones.has(device)
}

/**
 * Launches the app with its state cleared, as `launchApp` with the clear
 * set, except on a cloud phone's first fresh launch, where the install is
 * new and Device Farm would refuse the clear: there it launches as it is.
 * A later fresh launch on the same cloud phone needs a real clear, so it
 * asks for one, and Device Farm's refusal is reported as that. Options
 * that turn the clear off are passed through untouched.
 */
export async function launchAppFresh(
  device: any,
  options: Record<string, unknown> = {}
): Promise<void> {
  if (options.clearState === false) {
    await device.launchApp(options)
    return
  }
  if (onCloudPhone(device) && !launchedFresh.has(device)) {
    launchedFresh.add(device)
    const asInstalled = { ...options }
    delete asInstalled.clearState
    await device.launchApp(asInstalled)
    await inFrontAfterCloudLaunch(device, options.appId)
    return
  }
  try {
    await device.launchApp({ ...options, clearState: true })
  } catch (error) {
    if (!onCloudPhone(device)) throw error
    throw new Error(
      `A second fresh launch on a cloud phone must clear the app, which Device Farm refuses: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    )
  }
}

/**
 * After a launch on a cloud phone, the app it launched must be in front: a
 * Device Farm launch has left the launcher there. One more launch, without
 * a stop or a clear, brings it up; still behind, the launch fails naming
 * what is in front, rather than the scenario's first step failing later.
 */
async function inFrontAfterCloudLaunch(
  device: any,
  appId: unknown
): Promise<void> {
  if (typeof appId !== 'string') return
  if (!(await keepAppInFront(device, appId))) return
  const front = await foregroundApp(device)
  if (front != null && front !== appId) {
    throw new Error(
      `${appId} did not come to the front after its launch on a cloud phone: ${front} is in front`
    )
  }
}

/**
 * Whether `device` is a cloud phone running Android. On one, Appium's
 * hideKeyboard sent the app behind the launcher even with the keyboard up
 * (Device Farm Pixels), so the harness never hides the keyboard there: the
 * form is sent with the keyboard's action key or its button instead.
 */
export async function onCloudAndroid(device: any): Promise<boolean> {
  if (!onCloudPhone(device) || typeof device.platformInfo !== 'function') {
    return false
  }
  try {
    const info = await device.platformInfo()
    return String(info?.platform ?? '').toLowerCase() === 'android'
  } catch {
    return false
  }
}

/** The app the device says is in front, or undefined when it cannot say. */
export async function foregroundApp(device: any): Promise<string | undefined> {
  if (typeof device.state !== 'function') return undefined
  try {
    const state = (await device.state()) as { foregroundApp?: unknown }
    return typeof state?.foregroundApp === 'string' &&
      state.foregroundApp !== ''
      ? state.foregroundApp
      : undefined
  } catch {
    return undefined
  }
}

/**
 * On a cloud phone, brings `appId` back in front when something sent it
 * behind (the launcher): launches it without stopping or clearing it, so
 * the screen it was on comes back. Answers whether it had to. A device that
 * is not in the cloud, or cannot say what is in front, is left alone.
 */
export async function keepAppInFront(
  device: any,
  appId: string | undefined
): Promise<boolean> {
  if (appId == null || !onCloudPhone(device)) return false
  const front = await foregroundApp(device)
  if (front == null || front === appId) return false
  await device.launchApp({ appId, stopApp: false })
  return true
}
