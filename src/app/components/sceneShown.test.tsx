import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { SceneShownProvider, useSceneReveals, useSceneSeen } from './sceneShown'

describe('a scene’s reveals', function () {
  let root: Root | undefined
  let reveals = -1
  function Screen(): null {
    reveals = useSceneReveals()
    return null
  }
  const draw = async (shown: boolean): Promise<void> => {
    await act(async () => {
      root!.render(
        <SceneShownProvider value={shown}>
          <Screen />
        </SceneShownProvider>
      )
    })
  }
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
  })

  it('counts each time the screen comes back from under another', async function () {
    root = createRoot(document.createElement('div'))
    await draw(true)
    expect(reveals).equals(0)
    await draw(false)
    expect(reveals).equals(0)
    await draw(false)
    expect(reveals).equals(0)
    await draw(true)
    expect(reveals).equals(1)
    await draw(true)
    expect(reveals).equals(1)
    await draw(false)
    await draw(true)
    expect(reveals).equals(2)
  })
})

describe('whether a scene has been seen', function () {
  let root: Root | undefined
  /** What each draw of the screen was told, since the last look. */
  let seen: boolean[] = []
  function Screen(): null {
    seen.push(useSceneSeen())
    return null
  }
  /** What the screen's last draw was told, drawn covered or on show. */
  const draw = async (shown?: boolean): Promise<boolean | undefined> => {
    seen = []
    root ??= createRoot(document.createElement('div'))
    await act(async () => {
      root!.render(
        shown == null ? (
          <Screen />
        ) : (
          <SceneShownProvider value={shown}>
            <Screen />
          </SceneShownProvider>
        )
      )
    })
    return seen.at(-1)
  }
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
  })

  it('is false beneath another screen, and true from the first draw that shows it', async function () {
    expect(await draw(false)).equals(false)
    expect(await draw(false)).equals(false)
    expect(await draw(true)).equals(true)
    // Not a draw later: what waits for it is in the commit that shows it.
    expect(seen).not.includes(false)
    expect(await draw(false)).equals(true)
    expect(await draw(true)).equals(true)
  })

  it('is true from the start for a screen on show, and outside the stack', async function () {
    expect(await draw(true)).equals(true)
    expect(seen).not.includes(false)
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    expect(await draw()).equals(true)
    expect(seen).not.includes(false)
  })
})
