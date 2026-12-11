import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { AfterRows, listGap } from './listGap'
import { lastLineStart } from './pagedListProps'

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

describe('what follows a list’s rows', function () {
  let root: Root | undefined
  afterEach(async function () {
    await act(async () => root?.unmount())
    root = undefined
    document.body.innerHTML = ''
  })

  async function drawn(): Promise<HTMLElement> {
    const Gap = listGap(theme => theme.spaceLgRem)
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <AfterRows gap={Gap}>
            <Text testID="after">Add</Text>
          </AfterRows>
        </ThemeProvider>
      )
    })
    return host
  }

  it('keeps the list’s own gap below what the list shows', async function () {
    const host = await drawn()
    const after = host.querySelector<HTMLElement>('[data-testid="after"]')
    const box = after!.parentElement!
    expect(getComputedStyle(box).marginTop).equals(
      `${tsBallpark.rem(tsBallpark.spaceLgRem)}px`
    )
  })
})

describe('where a list’s last line starts', function () {
  it('is the last row in a list, and the last line in a grid', function () {
    expect(lastLineStart(5, 1)).equals(4)
    expect(lastLineStart(6, 3)).equals(3)
    expect(lastLineStart(7, 3)).equals(6)
    expect(lastLineStart(8, 3)).equals(6)
  })
})
