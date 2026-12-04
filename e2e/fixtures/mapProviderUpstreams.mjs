// Run this fixture on the isolated application host. Set
// TS_E2E_MAP_PROVIDER_TOKEN_FILE to a file containing its fault-control token.
// Forward /__e2e/map-providers from that control, preserving Authorization.
// For the fallback and no-Photon cases point the product's Google Places
// baseUrl at this listener and TS_EVENT_GEOCODER_URL at its /photon/api,
// leaving its web Maps key configured. The unconfigured case uses the same
// Photon URL and omits both keys. The live Austin case uses the real server
// Places credential and Google's default endpoint.
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'

const token = readFileSync(
  process.env.TS_E2E_MAP_PROVIDER_TOKEN_FILE,
  'utf8'
).trim()
if (token === '') throw new Error('A stack fault control token is required')

const harbor = {
  id: 'e2e-harbor-field',
  displayName: { text: 'Harbor Field' },
  formattedAddress: '1 Demo Way, Demo City',
  location: { latitude: 34, longitude: 13 },
  primaryType: 'park'
}
const features = [
  {
    properties: {
      osm_id: 1,
      osm_type: 'way',
      osm_key: 'leisure',
      name: 'Harbor Field',
      city: 'Demo City',
      state: 'Demo Region',
      country: 'US',
      street: 'Demo Way',
      housenumber: '1'
    },
    geometry: { type: 'Point', coordinates: [13, 35] }
  }
]

let mode = 'answer'
let google = 0
let photon = 0
async function serve(req, res) {
  const path = new URL(req.url, 'http://fixture').pathname
  const json = (status, body) => {
    res.writeHead(status, {
      'content-type': 'application/json',
      'cache-control': 'no-store'
    })
    res.end(JSON.stringify(body))
  }
  if (path === '/__e2e/map-providers') {
    if (req.headers.authorization !== 'Bearer ' + token) return json(401, {})
    if (req.method === 'PUT') {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const setting = JSON.parse(Buffer.concat(chunks).toString())
      if (!['answer', 'fail', 'empty'].includes(setting.mode))
        return json(400, {})
      mode = setting.mode
      if (setting.reset === true) {
        google = 0
        photon = 0
      }
    } else if (req.method !== 'GET') return json(405, {})
    return json(200, { google, photon })
  }
  if (req.method === 'POST' && path === '/v1/places:searchText') {
    google++
    if (mode === 'fail') return json(503, { error: 'Places unavailable' })
    return json(200, { places: mode === 'empty' ? [] : [harbor] })
  }
  if (req.method === 'GET' && path === '/photon/api') {
    photon++
    return json(200, { type: 'FeatureCollection', features })
  }
  return json(404, {})
}
const server = createServer((req, res) => {
  serve(req, res).catch(() => {
    res.writeHead(400)
    res.end()
  })
})
server.listen(
  Number(process.env.TS_E2E_MAP_PROVIDER_PORT ?? 19432),
  '127.0.0.1'
)
