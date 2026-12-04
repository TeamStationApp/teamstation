import { X509Certificate } from 'node:crypto'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { selfSignedCert } from './selfSignedCert'

describe('selfSignedCert', function () {
  it('makes a certificate for the address, its own issuer', function () {
    const x509 = new X509Certificate(selfSignedCert('127.0.0.1').cert)
    expect(x509.checkIP('127.0.0.1')).equals('127.0.0.1')
    expect(x509.subject).equals(x509.issuer)
    expect(x509.ca).equals(true)
  })

  it('keeps its serial number a positive integer in its fewest bytes, whatever the random bytes', function () {
    // Leading zero bytes, or a high first bit, would make an INTEGER that
    // DER forbids ("illegal padding") or a negative serial.
    for (const fill of [0x00, 0x7f, 0x80, 0xff]) {
      const x509 = new X509Certificate(
        selfSignedCert('127.0.0.1', 30, new Date(), size =>
          Buffer.alloc(size, fill)
        ).cert
      )
      expect(x509.serialNumber).matches(/^[1-7][0-9A-F]{31}$/)
    }
  })

  it('refuses an address that is not IPv4', function () {
    expect(() => selfSignedCert('::1')).throws('::1 is not an IPv4 address')
  })
})
