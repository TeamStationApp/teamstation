import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { listGap } from './listGap'

describe('a list’s gap between rows', function () {
  let root: Root | undefined
  afterEach(async function () {
    await act(async () => root?.unmount())
    root = undefined
    document.body.innerHTML = ''
  })

  it('is as tall as the theme’s size for it, and nothing else', async function () {
    const Gap = listGap(theme => theme.spaceMdRem)
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <Gap />
        </ThemeProvider>
      )
    })
    const gap =
      host.querySelector<HTMLElement>('div div') ?? host.firstElementChild
    const style = getComputedStyle(gap as HTMLElement)
    expect(style.height).equals(`${tsBallpark.rem(tsBallpark.spaceMdRem)}px`)
    expect(gap?.textContent).equals('')
  })
})
