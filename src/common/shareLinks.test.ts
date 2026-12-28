import { expect } from 'chai'
import { describe, it } from 'mocha'

import { gameInviteUrl, highlightLinkUrl, isGameCode } from './shareLinks'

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
