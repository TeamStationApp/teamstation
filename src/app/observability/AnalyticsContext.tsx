import React, {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState
} from 'react'
import { Platform } from 'react-native'

import { buildInfo } from '../../common/distribution'
import { AnalyticsClient } from '../../common/observability/analyticsClient'
import type { QueueStorage } from '../../common/observability/queue'
import { observeLifecycle } from './lifecycle'

const Context = createContext<AnalyticsClient | undefined>(undefined)
export const useAnalytics = (): AnalyticsClient | undefined =>
  useContext(Context)

/**
 * The app's analytics client. `storage` keeps its unsent events: the
 * device's storage on the phones and the web, and memory on the TV, which
 * has no AsyncStorage. `id` makes each event's id and each session's, which
 * the TV does by a native module of its own. The client is made with the
 * first store and maker it is given.
 */
export function AnalyticsProvider({
  endpoint,
  storage,
  id,
  enabled = true,
  children
}: {
  endpoint: string
  storage: QueueStorage
  id: () => string
  enabled?: boolean
  children: React.ReactNode
}): React.ReactElement {
  const store = useRef(storage)
  const makeId = useRef(id)
  const owner = useRef<
    | {
        endpoint: string
        client: AnalyticsClient
        generation: number
      }
    | undefined
  >(undefined)
  const [client, setClient] = useState<AnalyticsClient>()
  useEffect(() => {
    if (!enabled) return
    if (owner.current?.endpoint !== endpoint) {
      owner.current?.client.close().catch(() => {})
      owner.current = {
        endpoint,
        generation: 0,
        client: new AnalyticsClient({
          endpoint,
          app: Platform.OS === 'web' ? 'TS web' : 'TS',
          version: buildInfo.version + '+' + buildInfo.buildNumber,
          id: makeId.current,
          storage: store.current
        })
      }
    }
    const current = owner.current
    const generation = ++current.generation
    setClient(current.client)
    const stop = observeLifecycle(
      active => {
        current.client.foreground(active)
      },
      () => {
        current.client.flush().catch(() => {})
      }
    )
    return () => {
      stop()
      // StrictMode's setup/cleanup/setup shares one owner and one session.
      queueMicrotask(() => {
        if (current.generation === generation) {
          current.client.close().catch(() => {})
          if (owner.current === current) owner.current = undefined
        }
      })
    }
  }, [endpoint, enabled])
  return (
    <Context.Provider value={enabled ? client : undefined}>
      {children}
    </Context.Provider>
  )
}

export function analyticsError(
  error: unknown
): 'offline' | 'invalid' | 'rate_limited' | 'internal' {
  const code =
    error != null && typeof error === 'object' && 'code' in error
      ? error.code
      : undefined
  return code === 'offline'
    ? 'offline'
    : code === 'rateLimited'
      ? 'rate_limited'
      : ['unauthorized', 'badRequest', 'forbidden', 'gone'].includes(
            String(code)
          )
        ? 'invalid'
        : 'internal'
}

/** Only fixed route names cross the analytics boundary. */
export function analyticsPage(name: string): string {
  if (
    name === 'signIn' ||
    name === 'signInLink' ||
    name === 'oauthApprove' ||
    name === 'oauthNative'
  )
    return 'login'
  if (
    name === 'createGame' ||
    name === 'createGroup' ||
    name === 'createSeason'
  )
    return 'create'
  if (
    name === 'scoreGame' ||
    name === 'scoreOptions' ||
    name === 'practiceSetup' ||
    name === 'practiceGame'
  )
    return 'scoring'
  if (name === 'streaming') return 'stream'
  return name
}
