import { expect } from 'chai'
import { describe, it } from 'mocha'

import { phoneMasks, SEED_VARYING, seedGolden } from './seedMasks'

const screen = {
  children: [
    { text: 'Team Settings' },
    { text: 'Sox 3c153cb6', accessibilityText: 'Sox 3c153cb6' },
    { accessibilityText: 'Sox 3c153cb6, Home' },
    { text: 'S3' },
    { text: 'AM' },
    { id: 'emblem', children: [{ text: 'AJ' }] },
    { id: 'emblem' },
    { text: 'Ridgeview Owls 3c153cb6' }
  ]
}

describe('seed masks', function () {
  it('masks every node naming the nonce, each varying text and id, once per place it is drawn', function () {
    expect(
      phoneMasks(screen, {
        nonce: '3c153cb6',
        texts: ['S3'],
        ids: ['emblem']
      })
    ).deep.equals([
      { text: '.*3c153cb6.*', index: '0' },
      { text: '.*3c153cb6.*', index: '1' },
      { text: '.*3c153cb6.*', index: '2' },
      { text: 'S3', index: '0' },
      { id: 'emblem', index: '0' },
      { id: 'emblem', index: '1' }
    ])
  })

  it('asks for no mask where nothing varying is drawn, and escapes what it matches', function () {
    expect(phoneMasks({ text: 'Add Player' }, { nonce: 'a1b2' })).deep.equals(
      []
    )
    expect(
      phoneMasks(
        { children: [{ text: 'A.B' }, { text: 'AxB' }] },
        {
          nonce: 'zz',
          texts: ['A.B']
        }
      )
    ).deep.equals([{ text: 'A\\.B', index: '0' }])
  })

  it('reads a phone from its hierarchy, and marks a browser page for one CSS mask', async function () {
    const phone = { hierarchy: async () => screen }
    expect(
      (await seedGolden(phone, { nonce: '3c153cb6' })).mask
    ).to.have.length(3)
    const scripts: string[] = []
    const web = {
      m: {
        evalBrowserScript: async ({ script }: { script: string }) => {
          scripts.push(script)
        }
      }
    }
    expect(
      await seedGolden(
        undefined,
        { nonce: '3c153cb6', texts: ['S3'] },
        web as never
      )
    ).deep.equals({ mask: [{ css: `[${SEED_VARYING}]`, every: true }] })
    expect(scripts[0]).includes('"3c153cb6"').and.includes('["S3"]')
  })
})
