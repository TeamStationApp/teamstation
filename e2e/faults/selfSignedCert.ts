import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { isIPv4 } from 'node:net'

/**
 * A self-signed certificate for one loopback IPv4 address, made in Node with
 * no OpenSSL to run: a P-256 key, ECDSA with SHA-256, the address as its
 * common name and its only subject alternative name, and marked a CA, as
 * `openssl req -x509` marks one, so it is its own trust anchor. The mail
 * capture's STARTTLS offers it, and the stack's server trusts it as
 * `smtp.caFile` (`stackConfig.ts`).
 */

/** One DER element: its tag, its length, its content. */
function der(tag: number, ...content: Buffer[]): Buffer {
  const body = Buffer.concat(content)
  const length = body.length
  let head: Buffer
  if (length < 0x80) head = Buffer.from([tag, length])
  else {
    const bytes: number[] = []
    for (let rest = length; rest > 0; rest >>= 8) bytes.unshift(rest & 0xff)
    head = Buffer.from([tag, 0x80 | bytes.length, ...bytes])
  }
  return Buffer.concat([head, body])
}

const sequence = (...content: Buffer[]): Buffer => der(0x30, ...content)

function oid(dotted: string): Buffer {
  const [first, second, ...rest] = dotted.split('.').map(Number)
  const bytes = [first * 40 + second]
  for (const part of rest) {
    const groups = [part & 0x7f]
    for (let value = part >> 7; value > 0; value >>= 7) {
      groups.unshift((value & 0x7f) | 0x80)
    }
    bytes.push(...groups)
  }
  return der(0x06, Buffer.from(bytes))
}

/** UTCTime: `YYMMDDHHMMSSZ`, as a certificate dated before 2050 has it. */
function utcTime(at: Date): Buffer {
  const iso = at.toISOString()
  const text =
    iso.slice(2, 4) +
    iso.slice(5, 7) +
    iso.slice(8, 10) +
    iso.slice(11, 13) +
    iso.slice(14, 16) +
    iso.slice(17, 19) +
    'Z'
  return der(0x17, Buffer.from(text, 'ascii'))
}

const ECDSA_SHA256 = '1.2.840.10045.4.3.2'

export interface SelfSignedCert {
  /** The certificate, PEM. */
  cert: string
  /** Its private key, PKCS #8 PEM. */
  key: string
}

/**
 * Makes the certificate for `ip`, good from a minute ago for `days`, its
 * serial number drawn from `random`.
 */
export function selfSignedCert(
  ip = '127.0.0.1',
  days = 30,
  now = new Date(),
  random: (size: number) => Buffer = randomBytes
): SelfSignedCert {
  if (!isIPv4(ip)) throw new Error(`${ip} is not an IPv4 address`)
  const { publicKey, privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1'
  })
  const name = sequence(
    der(0x31, sequence(oid('2.5.4.3'), der(0x0c, Buffer.from(ip, 'ascii'))))
  )
  // A positive INTEGER in its fewest bytes: a first byte of 0x40 to 0x7f,
  // never 0 (a leading zero DER forbids, "illegal padding") nor a high bit.
  const serial = random(16)
  serial[0] = (serial[0] & 0x3f) | 0x40
  const extensions = der(
    0xa3,
    sequence(
      // basicConstraints, critical: a CA, as its own trust anchor.
      sequence(
        oid('2.5.29.19'),
        der(0x01, Buffer.from([0xff])),
        der(0x04, sequence(der(0x01, Buffer.from([0xff]))))
      ),
      // subjectAltName: the address alone.
      sequence(
        oid('2.5.29.17'),
        der(0x04, sequence(der(0x87, Buffer.from(ip.split('.').map(Number)))))
      )
    )
  )
  const tbs = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, serial),
    sequence(oid(ECDSA_SHA256)),
    name,
    sequence(
      utcTime(new Date(now.getTime() - 60_000)),
      utcTime(new Date(now.getTime() + days * 86_400_000))
    ),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    extensions
  )
  const signature = sign('sha256', tbs, privateKey)
  const certificate = sequence(
    tbs,
    sequence(oid(ECDSA_SHA256)),
    der(0x03, Buffer.from([0]), signature)
  )
  const lines = certificate.toString('base64').match(/.{1,64}/g) ?? []
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  }
}
