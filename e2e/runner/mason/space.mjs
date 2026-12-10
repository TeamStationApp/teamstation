// Signing a request to a DigitalOcean Space over the S3 protocol.
import { createHash, createHmac } from 'node:crypto'

/** The region the runner's Spaces are in unless a request names another. */
export const REGION = 'sfo3'

const sha256 = text => createHash('sha256').update(text).digest('hex')
const hmac = (key, text) => createHmac('sha256', key).update(text).digest()

/** An AWS Signature Version 4 header set for one request. */
export function signRequest({
  method,
  url,
  body = '',
  accessKey,
  secretKey,
  region = REGION,
  now = new Date(),
  headers = {}
}) {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '')
  const day = stamp.slice(0, 8)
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
  const scope = `${day}/${region}/s3/aws4_request`
  const toSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256(canonical)].join(
    '\n'
  )
  const key = ['s3', 'aws4_request'].reduce(
    hmac,
    hmac(hmac(`AWS4${secretKey}`, day), region)
  )
  const signature = createHmac('sha256', key).update(toSign).digest('hex')
  const { host, ...sent } = signed
  return {
    ...sent,
    Authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`
  }
}
