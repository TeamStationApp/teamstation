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
