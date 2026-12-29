// Signing a request to a DigitalOcean Space over the S3 protocol.
import { createHash, createHmac } from 'node:crypto'

const sha256 = text => createHash('sha256').update(text).digest('hex')
const hmac = (key, text) => createHmac('sha256', key).update(text).digest()

/** The time as Signature Version 4 writes it, its day and the scope a key signs for. */
const signedAt = (now, region) => {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '')
  const day = stamp.slice(0, 8)
  return { stamp, day, scope: `${day}/${region}/s3/aws4_request` }
}

/** The signature of a canonical request, by a key made for its day and region. */
const signatureOf = ({ canonical, stamp, day, scope, secretKey, region }) => {
  const toSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256(canonical)].join(
    '\n'
  )
  const key = ['s3', 'aws4_request'].reduce(
    hmac,
    hmac(hmac(`AWS4${secretKey}`, day), region)
  )
  return createHmac('sha256', key).update(toSign).digest('hex')
}

/** An AWS Signature Version 4 header set for one request. */
export function signRequest({
  method,
  url,
  body = '',
  accessKey,
  secretKey,
  region,
  now = new Date(),
  headers = {}
}) {
  const { stamp, day, scope } = signedAt(now, region)
  const payload = sha256(body)
  const signed = {
    host: url.host,
    'x-amz-content-sha256': payload,
    'x-amz-date': stamp,
    ...headers
  }
  const names = Object.keys(signed).sort()
  const query = [...url.searchParams.entries()]
    .map(
      ([key, value]) =>
        `${encodeURIComponent(key)}=${encodeURIComponent(value)}`
    )
    .sort()
    .join('&')
  const canonical = [
    method,
    url.pathname,
    query,
    names.map(name => `${name}:${signed[name]}\n`).join(''),
    names.join(';'),
    payload
  ].join('\n')
  const signature = signatureOf({
    canonical,
    stamp,
    day,
    scope,
    secretKey,
    region
  })
  const { host, ...sent } = signed
  return {
    ...sent,
    Authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`
  }
}

/**
 * A URL anyone may use for one request, `method` on `url`, for `seconds`: the
 * signature is in its query, and it covers no body, so a PUT sends any.
 */
export function presignRequest({
  method,
  url,
  seconds,
  accessKey,
  secretKey,
  region,
  now = new Date()
}) {
  const { stamp, day, scope } = signedAt(now, region)
  const query = Object.entries({
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${accessKey}/${scope}`,
    'X-Amz-Date': stamp,
    'X-Amz-Expires': String(seconds),
    'X-Amz-SignedHeaders': 'host'
  })
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&')
  const canonical = [
    method,
    url.pathname,
    query,
    `host:${url.host}\n`,
    'host',
    'UNSIGNED-PAYLOAD'
  ].join('\n')
  const signature = signatureOf({
    canonical,
    stamp,
    day,
    scope,
    secretKey,
    region
  })
  return `${url.origin}${url.pathname}?${query}&X-Amz-Signature=${signature}`
}
