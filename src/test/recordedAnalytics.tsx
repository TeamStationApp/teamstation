import React from 'react'

import {
  AnalyticsProvider,
  useAnalytics
} from '../app/observability/AnalyticsContext'
import type { AnalyticsClient } from '../common/observability/analyticsClient'
import type { EventRecord } from '../common/observability/contract'

export interface RecordedAnalytics {
  /** Draws `element` with an analytics client whose events are kept here. */
  within: (element: React.ReactElement) => React.ReactElement
  /** The name, method and error class of every event sent so far. */
  sent: () => Promise<Array<{ E: string; mt?: unknown; ec?: unknown }>>
  /** Puts the page's own `fetch` back. */
  stop: () => void
}

/** Keeps what the screen under test tells analytics, sending it nowhere. */
export function recordAnalytics(): RecordedAnalytics {
  const rows: EventRecord[] = []
  const kept = new Map<string, string>()
  const own = globalThis.fetch
  let client: AnalyticsClient | undefined
  globalThis.fetch = (async (_url, options: RequestInit) => {
    rows.push(...JSON.parse(options.body as string))
    return { status: 202 }
  }) as typeof fetch
  const storage = {
    getItem: async (key: string) => kept.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      kept.set(key, value)
    }
  }
  function Probe(): null {
    client = useAnalytics()
    return null
  }
  return {
    within: element => (
      <AnalyticsProvider endpoint="/api/analytics/events" storage={storage}>
        <Probe />
        {element}
      </AnalyticsProvider>
    ),
    sent: async () => {
      await client?.flush()
      return rows.map(({ E, P: { mt, ec } }) => ({
        E,
        ...(mt === undefined ? {} : { mt }),
        ...(ec === undefined ? {} : { ec })
      }))
    },
    stop: () => {
      globalThis.fetch = own
    }
  }
}
