import { find } from 'geo-tz/dist/find-all'

import { unavailable } from '../../common/errors'
import { isRecord } from '../../common/groupCreation'

/** Whether a stored or fetched time zone is one this server knows. */
export function validZone(value: unknown): value is string {
  if (typeof value !== 'string' || value === '' || value.length > 120)
    return false
  try {
    new Intl.DateTimeFormat('en', { timeZone: value }).format()
    return true
  } catch {
    return false
  }
}

/** Whether these are a latitude and a longitude. */
function validCoordinates(latitude: number, longitude: number): boolean {
  return (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    Math.abs(latitude) <= 90 &&
    Math.abs(longitude) <= 180
  )
}

const KEPT_ANSWERS = 200
const kept = new Map<string, string | null>()

/**
 * The time zone at a place TeamStation holds, from the boundary data alone:
 * no network, and null where the data names none. The last 200 answers are
 * kept, so a place asked about on every read is looked up once.
 */
export function offlineTimezone(
  latitude: number,
  longitude: number,
  lookUp: typeof find = find
): string | null {
  if (!validCoordinates(latitude, longitude)) return null
  const key = `${latitude},${longitude}`
  let zone = kept.get(key)
  if (zone === undefined) zone = lookUp(latitude, longitude).find(validZone)
  // Put back last, so the one asked for longest ago is the one dropped.
  kept.delete(key)
  kept.set(key, zone ?? null)
  if (kept.size > KEPT_ANSWERS) kept.delete(kept.keys().next().value!)
  return zone ?? null
}

/** Google is primary; exact boundary data replaces a nearest-city estimate on failure. */
export async function coordinateTimezone(
  latitude: number,
  longitude: number,
  options: {
    apiKey: string
    baseUrl?: string
    timeoutMs?: number
    fetch?: typeof fetch
  }
): Promise<string> {
  if (!validCoordinates(latitude, longitude))
    throw unavailable('City lookup returned invalid coordinates')
  const url = new URL(
    '/maps/api/timezone/json',
    options.baseUrl ?? 'https://maps.googleapis.com'
  )
  url.searchParams.set('location', `${latitude},${longitude}`)
  url.searchParams.set('timestamp', String(Math.floor(Date.now() / 1000)))
  url.searchParams.set('key', options.apiKey)
  try {
    const response = await (options.fetch ?? fetch)(url, {
      signal: AbortSignal.timeout(options.timeoutMs ?? 3000)
    })
    if (response.ok) {
      const result: unknown = await response.json()
      if (
        isRecord(result) &&
        result.status === 'OK' &&
        validZone(result.timeZoneId)
      )
        return result.timeZoneId
    }
  } catch {
    // Never log the request URL or keep Google's coordinates or response.
  }
  const timezone = find(latitude, longitude).find(validZone)
  if (timezone == null)
    throw unavailable('City time zone lookup is unavailable')
  return timezone
}
