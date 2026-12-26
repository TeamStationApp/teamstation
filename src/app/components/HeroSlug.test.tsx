import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import {
  heroSlugCopy,
  heroSlugLines,
  heroSlugNode
} from '../../test/heroSlugTesting'
import { ThemeProvider } from '../theme/ThemeContext'
import { HeroSlug, type HeroSlugProps } from './HeroSlug'

const TEAM = 'demohawks-0a1b2c3d4'
const PERSON = 'moob-0a1b2c3d'

let root: Root | undefined
const wait = async (ms = 30): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}
async function draw(props: HeroSlugProps): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <HeroSlug {...props} />
      </ThemeProvider>
    )
  })
  await wait()
}
const press = async (): Promise<void> => {
  await act(async () => {
    heroSlugCopy()!.click()
  })
  await wait()
}
/** The button's icon now, which leaves out one still fading away. */
const icon = (): string =>
  [...heroSlugCopy()!.firstElementChild!.children]
    .filter(node => node.getAttribute('aria-hidden') !== 'true')
    // The check is drawn, the other two are letters of the icon font.
    .map(node =>
      node.querySelector('svg') == null ? node.textContent : 'check'
    )
    .join('')
/** What a screen reader is told. */
const said = (): string =>
  document.querySelector('[aria-live="polite"]')?.textContent ?? ''

const own = {
  clipboard: Object.getOwnPropertyDescriptor(navigator, 'clipboard'),
  command: Object.getOwnPropertyDescriptor(document, 'execCommand')
}
/** A browser that writes the clipboard itself, or by a selection, or neither. */
function clipboard(way: 'writes' | 'selects' | 'neither'): string[] {
  const copied: string[] = []
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        if (way !== 'writes') throw new Error('Denied')
        copied.push(text)
      }
    }
  })
  Object.defineProperty(document, 'execCommand', {
    configurable: true,
    value: () => {
      if (way !== 'selects') return false
      copied.push(document.querySelector('textarea')!.value)
      return true
    }
  })
  return copied
}

describe('a hero card’s slug', function () {
  this.timeout(8000)

  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()
    for (const [on, name, was] of [
      [navigator, 'clipboard', own.clipboard],
      [document, 'execCommand', own.command]
    ] as const)
      if (was != null) Object.defineProperty(on, name, was)
      else Reflect.deleteProperty(on, name)
  })

  it('stands before its button for a team, at the right, and after it for a person', async () => {
    await draw({ of: 'group', name: 'Demo Hawks', slug: TEAM })
    expect(heroSlugLines()).deep.equals([
      { slug: TEAM, copy: 'Copy the slug of Demo Hawks', first: 'slug' }
    ])
    const row = (): CSSStyleDeclaration =>
      getComputedStyle(
        heroSlugCopy()!
          .closest('[data-testid="hero-slug-line"]')!
          .querySelector('[aria-live="polite"]')!.parentElement!
      )
    expect(row().justifyContent).equals('flex-end')
    await draw({ of: 'person', name: 'Mookie Betts', slug: PERSON })
    expect(heroSlugLines()).deep.equals([
      { slug: PERSON, copy: 'Copy the slug of Mookie Betts', first: 'copy' }
    ])
    expect(row().justifyContent).not.equals('flex-end')
  })

  it('is in a fixed-width font, whole and selectable', async () => {
    const long = `${'a'.repeat(25)}-0a1b2c3d4`
    await draw({ of: 'group', name: 'Demo Hawks', slug: long })
    const style = getComputedStyle(heroSlugNode()!)
    expect(style.fontFamily).matches(/mono|menlo|courier/i)
    expect(style.userSelect).equals('text')
    expect(style.textOverflow).not.equals('ellipsis')
    expect(heroSlugNode()!.textContent).equals(long)
  })

  it('labels its button without a name it does not know', async () => {
    await draw({ of: 'person', name: '', slug: PERSON })
    expect(heroSlugLines()[0].copy).equals('Copy the slug')
  })

  it('copies the slug, and says so for two seconds', async () => {
    const copied = clipboard('writes')
    await draw({ of: 'group', name: 'Demo Hawks', slug: TEAM })
    expect(icon()).equals('content_copy')
    expect(said()).equals('')
    await press()
    expect(copied).deep.equals([TEAM])
    expect(icon()).equals('check')
    expect(said()).equals('Slug copied')
    await wait(1500)
    expect(icon()).equals('check')
    await wait(700)
    expect(icon()).equals('content_copy')
    expect(said()).equals('')
  })

  it('starts the two seconds again on another press', async () => {
    const copied = clipboard('writes')
    await draw({ of: 'group', name: 'Demo Hawks', slug: TEAM })
    await press()
    await wait(1300)
    await press()
    expect(copied).deep.equals([TEAM, TEAM])
    await wait(1300)
    expect(icon()).equals('check')
    await wait(900)
    expect(icon()).equals('content_copy')
  })

  it('shows the check when the browser copies only a selection', async () => {
    const copied = clipboard('selects')
    await draw({ of: 'person', name: 'Mookie Betts', slug: PERSON })
    await press()
    expect(copied).deep.equals([PERSON])
    expect(icon()).equals('check')
    expect(said()).equals('Slug copied')
  })

  it('shows a cross, and says so, when nothing can be copied', async () => {
    const copied = clipboard('neither')
    await draw({ of: 'person', name: 'Mookie Betts', slug: PERSON })
    await press()
    expect(copied).deep.equals([])
    expect(icon()).equals('close')
    expect(said()).equals('The slug could not be copied')
    await wait(2200)
    expect(icon()).equals('content_copy')
  })

  it('says nothing of a copy that ends after it has gone', async () => {
    clipboard('writes')
    await draw({ of: 'group', name: 'Demo Hawks', slug: TEAM })
    await act(async () => {
      heroSlugCopy()!.click()
      root!.unmount()
    })
    root = undefined
    await wait()
    expect(said()).equals('')
  })

  it('keeps its place for a slug that comes late, and copies nothing before', async () => {
    await draw({ of: 'person', name: 'Mookie Betts', room: true })
    expect(heroSlugLines()).deep.equals([
      { slug: null, copy: null, first: 'copy' }
    ])
    const line = document.querySelector('[data-testid="hero-slug-line"]')
    await draw({ of: 'person', name: 'Mookie Betts', room: true, slug: PERSON })
    expect(document.querySelector('[data-testid="hero-slug-line"]')).equals(
      line
    )
    expect(heroSlugLines()).deep.equals([
      { slug: PERSON, copy: 'Copy the slug of Mookie Betts', first: 'copy' }
    ])
  })

  it('has no line for a slug that never comes, and opens and closes one with a slug', async () => {
    await draw({ of: 'group', name: 'Demo Hawks' })
    expect(heroSlugLines()).deep.equals([])
    await draw({ of: 'group', name: 'Demo Hawks', slug: TEAM })
    expect(heroSlugLines()).length(1)
    await draw({ of: 'group', name: 'Demo Hawks' })
    await wait(600)
    expect(heroSlugLines()).deep.equals([])
  })
})
