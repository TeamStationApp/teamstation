import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import {
  bytesUri,
  releaseAllUris,
  releaseUri,
  saveFile,
  sweepOpened
} from './chatFiles'
import { allowCopy, canShareMedia, shareClosed, shareMedia } from './chatPhotos'
import { primeChatVideo } from './chatVideoPrime'
import { primeChatVideo as primeOnPhone } from './chatVideoPrime.native'

describe('what a browser opens in one session', () => {
  const held = ['createObjectURL', 'revokeObjectURL'].map(
    name => [name, Object.getOwnPropertyDescriptor(URL, name)] as const
  )
  let revoked: string[] = []
  let made = 0
  beforeEach(async () => {
    URL.createObjectURL = () => `blob:${++made}`
    URL.revokeObjectURL = url => {
      revoked.push(url)
    }
    // What the tests before this one opened goes with the first of them.
    await releaseAllUris()
    revoked = []
  })
  afterEach(() => {
    for (const [name, own] of held)
      if (own == null) Reflect.deleteProperty(URL, name)
      else Object.defineProperty(URL, name, own)
  })
  const bytes = new Uint8Array([1])

  it('lets every address it made go at sign-out, but not a download’s', async () => {
    const one = await bytesUri(bytes, 'image/png', 'one.png')
    const two = await bytesUri(bytes, 'video/mp4', 'two.mp4')
    await releaseUri(one)
    await saveFile(bytes, 'application/pdf', 'plan.pdf')
    await sweepOpened()
    await releaseAllUris()
    expect(revoked).deep.equals([one, two])
    await releaseAllUris()
    expect(revoked).deep.equals([one, two])
    await saveFile(bytes, 'application/pdf', 'plan.pdf', () => false)
    expect(made, 'nothing made for one that may not go').equals(3)
  })

  it('has no share sheet', async () => {
    expect(canShareMedia).equals(false)
    await shareClosed()
    allowCopy(true)
    let failed = false
    await shareMedia({
      attachment: { fileName: 'a', contentType: 'image/png', size: 1 },
      uri: 'blob:1',
      anchor: { x: 0, y: 0, width: 1, height: 1 },
      may: () => true,
      onOpens: () => undefined
    }).catch(() => {
      failed = true
    })
    expect(failed).equals(true)
  })

  it('loads a video’s element in the tap itself', () => {
    const proto = window.HTMLMediaElement.prototype
    const load = Object.getOwnPropertyDescriptor(proto, 'load')!
    let loaded = 0
    Object.defineProperty(proto, 'load', {
      configurable: true,
      value: () => {
        loaded += 1
      }
    })
    try {
      const element = primeChatVideo()
      expect(element?.tagName).equals('VIDEO')
      expect(loaded).equals(1)
    } finally {
      Object.defineProperty(proto, 'load', load)
    }
    expect(primeOnPhone()).equals(undefined)
  })
})
