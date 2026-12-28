import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  asHighlightLinkBody,
  gameInviteUrl,
  highlightLinkUrl,
  isGameCode
} from './shareLinks'

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

describe('the links that share a game', () => {
  it('takes six characters of the alphabet, each of them, in either case', () => {
    expect(BASE58).lengthOf(58)
    for (const character of BASE58)
      expect(isGameCode(character.repeat(6)), character).equals(true)
    expect(isGameCode('aB3xYz')).equals(true)
    expect(isGameCode('Ab3XyZ')).equals(true)
  })

  it('refuses any other length and any other character', () => {
    for (const code of ['', 'aB3xY', 'aB3xYz7', 'aB3xYz\n', ' aB3xYz'])
      expect(isGameCode(code), JSON.stringify(code)).equals(false)
    for (const character of ['0', 'O', 'I', 'l', ' ', '-', '_', 'é', '\n'])
      for (const code of [`aB3xY${character}`, `${character}B3xYz`])
        expect(isGameCode(code), JSON.stringify(code)).equals(false)
  })

  it('takes a play by its index as the column holds it, and no other number', () => {
    for (const atBatIndex of [0, 4, 0x7fffffff])
      expect(
        asHighlightLinkBody({ videoId: 'vid_one', atBatIndex })
      ).deep.equals({ videoId: 'vid_one', atBatIndex })
    for (const atBatIndex of [-1, 1.5, 0x80000000, Number.NaN, '4', undefined])
      expect(
        () => asHighlightLinkBody({ videoId: 'vid_one', atBatIndex }),
        String(atBatIndex)
      ).throws(TypeError)
  })

  it('puts the code and the key on the origin exactly as given', () => {
    const key = '1aB3xYz7KmN4pQr8StU2vW'
    for (const origin of [
      'https://app.example.test',
      'https://app.example.test/'
    ])
      expect([
        gameInviteUrl(origin, 'aB3xYz'),
        highlightLinkUrl(origin, key)
      ]).deep.equals([
        'https://app.example.test/i/aB3xYz',
        `https://app.example.test/h/${key}`
      ])
  })
})
