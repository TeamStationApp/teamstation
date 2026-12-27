import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import { mount, settle, unmount } from '../../test/gameFormDom'
import { onPlatform } from '../../test/motionDom'
import { useUntilDrawn } from './useUntilDrawn'

let load: (covers: boolean) => void
let drawn: boolean[] = []

function Cover(): null {
  const [covers, setCovers] = React.useState(true)
  load = setCovers
  drawn.push(useUntilDrawn(covers))
  return null
}

describe('useUntilDrawn', function () {
  let web: (() => void) | undefined
  afterEach(async function () {
    web?.()
    web = undefined
    await unmount()
    drawn = []
  })
  /** What it answered since `change`, once it has settled. */
  const after = async (change: () => void): Promise<boolean[]> => {
    drawn = []
    await React.act(async () => {
      change()
    })
    await settle(100)
    return drawn
  }

  it('holds the cover on a phone until the screen beneath has been drawn', async function () {
    await mount(<Cover />)
    web = onPlatform('ios')
    const answers = await after(() => {
      load(false)
    })
    expect(answers[0]).equals(true)
    expect(answers.at(-1)).equals(false)
  })

  it('keeps it when the screen loads again meanwhile, and holds it the next time too', async function () {
    await mount(<Cover />)
    web = onPlatform('ios')
    drawn = []
    await React.act(async () => {
      load(false)
    })
    expect(
      new Set(
        await after(() => {
          load(true)
        })
      )
    ).deep.equals(new Set([true]))
    const answers = await after(() => {
      load(false)
    })
    expect([answers[0], answers.at(-1)]).deep.equals([true, false])
  })

  it('lets it go in a browser in the render that loaded the screen', async function () {
    await mount(<Cover />)
    const answers = await after(() => {
      load(false)
    })
    expect(new Set(answers)).deep.equals(new Set([false]))
  })
})
