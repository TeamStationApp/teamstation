import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import {
  applyEmulation,
  browserFor,
  browserWindowSize,
  connectToMaestroChromium,
  deviceMetricsResizer,
  type Emulation,
  openAtRequestedSize
} from './browserCdp'
import { browserClassOf } from './goldens'
import { attachDevice, connectDaemon, type MaestroDevice } from './maestro'
import { masonPage } from './masonPage'
import type { WebSession } from './spec'

/**
 * The page types a rig reads through `WebSession.page`, so no test or rig
 * imports puppeteer itself (the `no-infra` rule).
 */
export type { HTTPRequest, HTTPResponse, Page } from 'puppeteer'

/**
 * A Chromium that a local Mason daemon owns and drives, sized for the
 * scenario, through the client the runner hands over. `page` reads what
 * Mason cannot, and is never used to act on the UI.
 */
export async function openWebSession(
  runDir: string,
  size: { width: number; height: number },
  emulation: Emulation = {}
): Promise<WebSession> {
  const device = `web-${randomUUID().slice(0, 8)}`
  const daemon = await connectDaemon(`e2e-${device}`)
  let m: MaestroDevice | undefined
  let connected:
    Awaited<ReturnType<typeof connectToMaestroChromium>> | undefined
  const close = async (): Promise<void> => {
    await connected?.browser.disconnect().catch(() => undefined)
    await m?.detach().catch(() => undefined)
    await daemon.shutdown()
  }
  // A session that fails to open closes what it had opened: a browser or
  // daemon left behind holds the device the next run asks for.
  try {
    const profile = join(runDir, 'browser-profiles', device)
    mkdirSync(profile, { recursive: true })
    const blank = `about:blank#${device}`
    m = await attachDevice(daemon, runDir, {
      device,
      platform: 'web',
      url: blank,
      appId: blank,
      extra: {
        browser: await browserFor(emulation),
        windowSize: browserWindowSize(size, emulation),
        headed: false,
        userDataDir: profile
      }
    })
    connected = await connectToMaestroChromium(
      profile,
      blank,
      emulation.observeNetwork
    )
    const { browser, page } = connected
    await applyEmulation(page, emulation)
    await openAtRequestedSize(page, size, emulation)
    return {
      m,
      page,
      web: masonPage(m),
      deviceClass: browserClassOf(await browser.version(), size),
      resize: deviceMetricsResizer(page, emulation),
      close
    }
  } catch (error) {
    await close().catch(() => undefined)
    throw error
  }
}
