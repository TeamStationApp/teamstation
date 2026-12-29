import type { MasonPage } from '../../core/masonPage'
import { HarnessError } from '../../core/result'

/** The steps of a Mason browser this rig takes. */
export interface OfflineDevice {
  setNetworkConditions: (conditions: { offline: boolean }) => Promise<unknown>
  blockNetwork: (options: { patterns: string[] }) => Promise<unknown>
  clearNetworkMocks: () => Promise<unknown>
}

/**
 * Cuts the page off from the API, and proves it; or lets it by again, which
 * also takes away any other network mock of the browser. The browser's
 * emulated offline tells the page it is offline, but leaves a connection
 * already open working, and the server goes on answering on it. So the API's
 * requests are blocked as well, and one is sent to see it refused.
 *
 * An open WebSocket is not closed. It goes silent, and what was asked on it
 * meanwhile is answered once the browser is online again.
 */
export async function setOfflineMode(
  m: OfflineDevice,
  web: Pick<MasonPage, 'evaluate'>,
  offline: boolean
): Promise<void> {
  if (!offline) {
    await m.clearNetworkMocks()
    await m.setNetworkConditions({ offline: false })
    return
  }
  await m.blockNetwork({ patterns: ['/api/'] })
  await m.setNetworkConditions({ offline: true })
  const answer = await web.evaluate(
    async () =>
      await fetch('/api/v1/me', { cache: 'no-store' }).then(
        response => `answered ${response.status}`,
        () => 'refused'
      )
  )
  if (answer !== 'refused')
    throw new HarnessError(
      `The page is not cut off from the API: its request was ${answer}`
    )
}
