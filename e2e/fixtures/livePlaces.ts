/** Only the isolated stack's Places stand-in returns this ID for the probe. */
export const PLACES_PROBE = 'Demo provider verification park'
export const STAND_IN_PROBE_ID = 'e2e-places-provider-probe'

export interface LivePlacesFixture {
  address: string
  query: string
  bounds: { south: number; north: number; west: number; east: number }
}
