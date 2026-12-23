import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  CONTEXT_TOKENS_MAX,
  CONTEXT_TOKENS_MIN,
  defaultModelSettings
} from '../../common/modelSettings'
import { contextLimits } from './compaction'
import { MAX_TOKENS } from './messagesApi'
import { instructions, sitemapText } from './prompt'
import { TOOLS } from './tools'

describe('Tess context budgets', () => {
  it('compacts above three quarters of the size it is given, and reserves the answer', () => {
    for (const [size, compactAbove] of [
      [CONTEXT_TOKENS_MIN, 75_000],
      [defaultModelSettings.tessContextTokens, 150_000],
      [CONTEXT_TOKENS_MAX, 750_000]
    ])
      expect(contextLimits(size)).deep.equals({
        compactAbove,
        inputCeiling: size - MAX_TOKENS
      })
  })

  it('leaves room for a conversation at the smallest size', () => {
    // What every request carries before a word is said. JSON and code run to
    // about three characters a token, prose to more, so this counts high.
    const carried = instructions() + sitemapText() + JSON.stringify(TOOLS)
    const { compactAbove } = contextLimits(CONTEXT_TOKENS_MIN)
    expect(carried.length / 3).lessThan(compactAbove - 15_000)
  })
})
