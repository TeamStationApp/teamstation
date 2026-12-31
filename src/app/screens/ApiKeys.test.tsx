import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { TeamStationClient } from '../../common/api'
import {
  API_KEY_AREA_LABELS,
  API_KEY_AREAS,
  type ApiKey
} from '../../common/apiKeys'
import { type FrameClock, installFrameClock } from '../../test/frameClock'
import { SceneShownProvider } from '../components/sceneShown'
import { ThemeProvider } from '../theme/ThemeContext'
import { ApiKeysSection } from './ApiKeysSection'
import { NewApiKeyScreen, togglePermission } from './NewApiKeyScreen'

/**
 * Account's API keys section and the Create API key screen, against a fake
 * server holding the account's keys.
 */
let root: Root | undefined
const delay = async (): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, 15))
}
const text = (): string => document.body.textContent ?? ''
const byLabel = (label: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[aria-label]')].find(
    node => node.getAttribute('aria-label') === label
  )
const button = (label: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
    node => (node.getAttribute('aria-label') ?? node.textContent) === label
  ) ?? byLabel(label)
async function press(label: string): Promise<void> {
  const node = button(label)
  expect(node, label).not.equals(undefined)
  await act(async () => {
    node!.click()
    await delay()
  })
}
async function change(label: string, value: string): Promise<void> {
  const input = document.querySelector<HTMLInputElement>(
    `input[aria-label="${label}"]`
  )
  expect(input, label).not.equals(null)
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(input, value)
    input!.dispatchEvent(new window.Event('input', { bubbles: true }))
    await delay()
  })
}
const checked = (label: string): boolean =>
  byLabel(label)?.getAttribute('aria-checked') === 'true'
const disabled = (label: string): boolean =>
  button(label)?.getAttribute('aria-disabled') === 'true'

async function render(element: React.ReactElement): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
    await delay()
  })
}

interface Controls {
  /** The call that fails, and how: a full account unless `failure` says. */
  fail: string
  failure?: { status: number; code: string; message: string }
  hold?: Promise<void>
}

function server(initial: ApiKey[] = []): {
  client: TeamStationClient
  keys: ApiKey[]
  calls: Array<{ method: string; route: string; body?: unknown }>
  controls: Controls
} {
  const keys = [...initial]
  const calls: Array<{ method: string; route: string; body?: unknown }> = []
  const controls: Controls = { fail: '' }
  const fetcher: typeof fetch = async (input, init) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url
    const [route, query] = url.replace('/api/v1', '').split('?')
    const method = init?.method ?? 'GET'
    const body =
      typeof init?.body === 'string'
        ? (JSON.parse(init.body) as unknown)
        : undefined
    calls.push({ method, route, body })
    await controls.hold
    if (controls.fail === `${method} ${route}`)
      return new Response(
        JSON.stringify(
          controls.failure ?? {
            code: 'conflict',
            message: 'An account may hold 20 API keys'
          }
        ),
        { status: controls.failure?.status ?? 409 }
      )
    if (method === 'GET' && route === '/me/api-keys') {
      expect(query).equals(`areas=${API_KEY_AREAS.join(',')}`)
      return new Response(JSON.stringify({ keys }))
    }
    if (method === 'POST' && route === '/me/api-keys') {
      const made: ApiKey = {
        id: `uak_${keys.length + 1}`,
        name: (body as { name: string }).name,
        secret: `tsk_secret${keys.length + 1}xyz`,
        createdAt: '2026-10-28T00:00:00.000Z',
        permissions: (body as { permissions: ApiKey['permissions'] })
          .permissions
      }
      keys.push(made)
      return new Response(JSON.stringify(made), { status: 201 })
    }
    if (method === 'DELETE' && route.startsWith('/me/api-keys/')) {
      const at = keys.findIndex(key => route.endsWith(key.id))
      keys.splice(at, 1)
      return new Response(null, { status: 204 })
    }
    return new Response('{}', { status: 404 })
  }
  return {
    client: new TeamStationClient({ baseUrl: '/api/v1', fetch: fetcher }),
    keys,
    calls,
    controls
  }
}

const agentKey: ApiKey = {
  id: 'uak_agent',
  name: 'Agent',
  secret: 'tsk_AbCdEfGhIjKlMnOp',
  createdAt: '2026-10-27T00:00:00.000Z',
  permissions: ['schedule:read']
}

afterEach(async () => {
  await act(async () => {
    root?.unmount()
    root = undefined
  })
  document.body.replaceChildren()
})

describe('API key permissions on Create API key', () => {
  it('checks read with write, clears both with read, and leaves read when write goes', () => {
    expect(togglePermission([], 'schedule', 'write')).deep.equals([
      'schedule:read',
      'schedule:write'
    ])
    expect(
      togglePermission(['schedule:read', 'schedule:write'], 'schedule', 'read')
    ).deep.equals([])
    expect(
      togglePermission(['schedule:read', 'schedule:write'], 'schedule', 'write')
    ).deep.equals(['schedule:read'])
    expect(togglePermission([], 'team', 'read')).deep.equals(['team:read'])
    expect(togglePermission(['account:read'], 'team', 'write')).deep.equals([
      'account:read',
      'team:read',
      'team:write'
    ])
  })
})

describe('Account’s API keys', () => {
  it('shows only Create API key, with its chevron, when there are none', async () => {
    const { client } = server()
    let created = 0
    await render(
      <ApiKeysSection
        client={client}
        onCreate={() => {
          created++
        }}
      />
    )
    expect(text()).includes('API KEYS')
    expect(text()).includes('Create API key')
    expect(text()).includes('key')
    expect(text()).includes('chevron_right')
    expect(text()).not.includes('Delete')
    await press('Create API key')
    expect(created).equals(1)
  })

  it('lists a key by name and its first eight characters, copies it, and keeps Create below', async () => {
    const { client } = server([agentKey])
    const copied: string[] = []
    await render(
      <ApiKeysSection
        client={client}
        onCreate={() => undefined}
        copy={value => {
          copied.push(value)
        }}
      />
    )
    expect(text()).includes('Agent')
    expect(text()).includes('tsk_AbCd…')
    expect(text()).not.includes('tsk_AbCdE')
    expect(text().indexOf('Agent')).lessThan(text().indexOf('Create API key'))
    expect(button('Delete Agent')).not.equals(undefined)
    await press('Copy Agent')
    expect(copied).deep.equals(['tsk_AbCdEfGhIjKlMnOp'])
    expect(text()).includes('Copied the secret of Agent')
  })

  it('reads its keys once mounted out of sight, and again each time it is shown', async () => {
    const { client, calls } = server([agentKey])
    const reads = (): number =>
      calls.filter(
        call => call.method === 'GET' && call.route === '/me/api-keys'
      ).length
    const section = (shown: boolean): React.ReactElement => (
      <ThemeProvider>
        <SceneShownProvider value={shown}>
          <ApiKeysSection client={client} copy={() => undefined} />
        </SceneShownProvider>
      </ThemeProvider>
    )
    // Account beneath Create API key, opened by its address.
    await render(section(false))
    expect(reads()).equals(1)
    expect(text()).includes('Agent')
    // Back reveals it: read again, for a key made meanwhile.
    await act(async () => {
      root!.render(section(true))
      await delay()
    })
    expect(reads()).equals(2)
    // Covered again: nothing more.
    await act(async () => {
      root!.render(section(false))
      await delay()
    })
    expect(reads()).equals(2)
  })

  it('lists every key when one holds a permission this build does not know', async () => {
    const { client } = server([
      {
        ...agentKey,
        permissions: ['parking:write'] as unknown as ApiKey['permissions']
      },
      { ...agentKey, id: 'uak_second', name: 'Second' }
    ])
    await render(<ApiKeysSection client={client} copy={() => undefined} />)
    expect(text()).includes('Agent')
    expect(text()).includes('Second')
    expect(button('Delete Agent')).not.equals(undefined)
  })

  it('deletes a key only once the sheet is confirmed', async () => {
    const { client, keys, calls } = server([agentKey])
    await render(<ApiKeysSection client={client} copy={() => undefined} />)
    await press('Copy Agent')
    await press('Delete Agent')
    expect(text()).includes('Delete Agent?')
    expect(text()).includes('Anything using this key stops working.')
    await press('Cancel')
    expect(text()).not.includes('Delete Agent?')
    expect(keys).has.length(1)
    expect(calls.filter(call => call.method === 'DELETE')).deep.equals([])
    await press('Delete Agent')
    const sheetDelete = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].filter(node => node.textContent === 'Delete')
    await act(async () => {
      sheetDelete[sheetDelete.length - 1].click()
      await delay()
    })
    expect(keys).deep.equals([])
    expect(text()).not.includes('Agent')
    expect(text()).not.includes('Copied')
    expect(calls.filter(call => call.method === 'DELETE')).deep.equals([
      { method: 'DELETE', route: '/me/api-keys/uak_agent', body: undefined }
    ])
  })

  it('says when the keys cannot be read, and cannot copy a key the server cannot open', async () => {
    const failing = server()
    failing.controls.fail = 'GET /me/api-keys'
    await render(<ApiKeysSection client={failing.client} />)
    expect(text()).includes('An account may hold 20 API keys')
    await act(async () => {
      root?.unmount()
      root = undefined
    })
    const { client } = server([{ ...agentKey, secret: null }])
    const copied: string[] = []
    await render(
      <ApiKeysSection
        client={client}
        copy={value => {
          copied.push(value)
        }}
      />
    )
    expect(text()).includes('Cannot be shown')
    await press('Copy Agent')
    expect(copied).deep.equals([])
  })
})

describe('Create API key', () => {
  it('shows the name, R and W, and a row for each area, every circle off, and starts disabled', async () => {
    const { client } = server()
    await render(
      <NewApiKeyScreen client={client} onCreated={() => undefined} />
    )
    expect(document.querySelector('input[aria-label="Name"]')).not.equals(null)
    expect(
      [...document.querySelectorAll('[role="checkbox"]')].map(node =>
        node.getAttribute('aria-label')
      )
    ).deep.equals(
      API_KEY_AREAS.flatMap(area => {
        const { title } = API_KEY_AREA_LABELS[area]
        return [`${title} read`, `${title} write`]
      })
    )
    for (const area of API_KEY_AREAS) {
      const { title, subtext } = API_KEY_AREA_LABELS[area]
      expect(checked(`${title} read`), title).equals(false)
      expect(checked(`${title} write`), title).equals(false)
      if (subtext != null) expect(text()).includes(subtext)
    }
    expect(text()).includes('R')
    expect(text()).includes('W')
    expect(disabled('Create API key')).equals(true)
  })

  it('toggles the circles by the rules, and enables the pill only with a name and a circle', async () => {
    const { client } = server()
    await render(
      <NewApiKeyScreen client={client} onCreated={() => undefined} />
    )
    await press('Schedule write')
    expect(checked('Schedule write')).equals(true)
    expect(checked('Schedule read')).equals(true)
    expect(disabled('Create API key')).equals(true)
    await change('Name', '   ')
    expect(disabled('Create API key')).equals(true)
    await change('Name', 'Agent')
    expect(disabled('Create API key')).equals(false)
    await press('Schedule write')
    expect(checked('Schedule write')).equals(false)
    expect(checked('Schedule read')).equals(true)
    await press('Schedule write')
    await press('Schedule read')
    expect(checked('Schedule write')).equals(false)
    expect(checked('Schedule read')).equals(false)
    expect(disabled('Create API key')).equals(true)
  })

  // The test page asks for reduced motion (`scoringDomSetup.cjs`), so what
  // moves here moves with it on.
  describe('its circles', () => {
    let clock: FrameClock | undefined
    afterEach(() => {
      clock?.restore()
      clock = undefined
    })
    const circle = (label: string): { fill: number; border: string } => {
      const { style } = byLabel(label)!.firstElementChild as HTMLElement
      const alpha = /^rgba\(.*,\s*([\d.]+)\)$/.exec(style.backgroundColor)
      return {
        // Whole when the colour is written without an opacity.
        fill:
          alpha != null
            ? Number(alpha[1])
            : style.backgroundColor === 'transparent'
              ? 0
              : 1,
        // Reanimated writes each side; the shorthand then reads as nothing.
        border: style.borderTopColor
      }
    }
    const tap = async (label: string): Promise<void> => {
      await act(async () => {
        button(label)!.click()
      })
    }
    const step = async (ms: number): Promise<void> => {
      await act(async () => {
        clock!.advance(ms)
      })
    }
    const read = 'Venues and fields read'
    const write = 'Venues and fields write'

    it('fill together, and empty the same way, a little faster', async () => {
      const { client } = server()
      clock = installFrameClock()
      await render(
        <NewApiKeyScreen client={client} onCreated={() => undefined} />
      )
      await step(32)
      const off = circle(read)
      expect(off.fill).equals(0)

      // One tap on write turns both on.
      await tap(write)
      await step(64)
      const rising = circle(read)
      expect(rising.fill).greaterThan(0)
      expect(rising.fill).lessThan(1)
      expect(off.border).not.equals('')
      expect(rising.border).not.equals(off.border)
      expect(circle(write)).deep.equals(rising)
      await step(160)
      const on = circle(read)
      expect(on.fill).equals(1)
      expect(on.border).not.equals(rising.border)
      expect(circle(write)).deep.equals(on)
      expect(circle('Sponsors read')).deep.equals(off)

      // Read off empties both, through the colours between.
      await tap(read)
      await step(64)
      const falling = circle(read)
      expect(falling.fill).greaterThan(0)
      expect(falling.fill).lessThan(1)
      expect(circle(write)).deep.equals(falling)
      await step(80)
      expect(circle(read)).deep.equals(off)
      expect(circle(write)).deep.equals(off)
    })

    it('turn round from where they are when tapped again', async () => {
      const { client } = server()
      clock = installFrameClock()
      await render(
        <NewApiKeyScreen client={client} onCreated={() => undefined} />
      )
      await step(32)
      await tap(read)
      await step(48)
      const { fill } = circle(read)
      expect(fill).greaterThan(0)
      expect(fill).lessThan(1)
      await tap(read)
      await step(16)
      const turned = circle(read).fill
      expect(turned).greaterThan(0)
      expect(turned).at.most(fill)
      await step(160)
      expect(circle(read).fill).equals(0)
    })
  })

  it('makes the key from the pill, and returns to Account', async () => {
    const { client, calls, keys, controls } = server()
    let returned = 0
    await render(
      <NewApiKeyScreen
        client={client}
        onCreated={() => {
          returned++
        }}
      />
    )
    await change('Name', '  Agent  ')
    await press('Game events write')
    let release = (): void => undefined
    controls.hold = new Promise<void>(resolve => {
      release = resolve
    })
    await press('Create API key')
    // In flight: the pill waits.
    expect(
      document
        .querySelector('[data-testid="create-api-key"]')
        ?.getAttribute('aria-disabled')
    ).equals('true')
    await act(async () => {
      release()
      await delay()
    })
    expect(returned).equals(1)
    expect(keys.map(key => key.name)).deep.equals(['Agent'])
    expect(calls.filter(call => call.method === 'POST')).deep.equals([
      {
        method: 'POST',
        route: '/me/api-keys',
        body: {
          name: 'Agent',
          permissions: ['gameEvents:read', 'gameEvents:write']
        }
      }
    ])
  })

  it('offers Import games last, off, and says why when the account may not give it', async () => {
    const { client, controls } = server()
    controls.fail = 'POST /me/api-keys'
    controls.failure = {
      status: 403,
      code: 'forbidden',
      message:
        'Only someone who scores a team’s games can give a key Import games'
    }
    const notices: Array<[string, string | undefined]> = []
    await render(
      <NewApiKeyScreen
        client={client}
        onCreated={() => undefined}
        onNotice={(message, tone) => {
          notices.push([message, tone])
        }}
      />
    )
    expect(
      [...document.querySelectorAll('[role="checkbox"]')]
        .slice(-2)
        .map(node => node.getAttribute('aria-label'))
    ).deep.equals(['Import games read', 'Import games write'])
    await change('Name', 'Importer')
    // Every other circle on leaves this one off.
    for (const area of API_KEY_AREAS)
      if (area !== 'import')
        await press(`${API_KEY_AREA_LABELS[area].title} write`)
    expect(checked('Import games read')).equals(false)
    expect(checked('Import games write')).equals(false)
    await press('Import games write')
    expect(checked('Import games read')).equals(true)
    await press('Create API key')
    expect(notices).deep.equals([
      [
        'Only someone who scores a team’s games can give a key Import games',
        'error'
      ]
    ])
  })

  it('stays, and says why, when the key cannot be made', async () => {
    const { client, controls } = server()
    controls.fail = 'POST /me/api-keys'
    let returned = 0
    const notices: Array<[string, string | undefined]> = []
    await render(
      <NewApiKeyScreen
        client={client}
        onCreated={() => {
          returned++
        }}
        onNotice={(message, tone) => {
          notices.push([message, tone])
        }}
      />
    )
    await change('Name', 'Agent')
    await press('Team details read')
    const pill = button('Create API key')!
    const above = (): Element[] => [...pill.parentElement!.children]
    const before = above()
    await press('Create API key')
    expect(returned).equals(0)
    // In the shell's toast, so nothing on the screen moves the button.
    expect(notices).deep.equals([['An account may hold 20 API keys', 'error']])
    expect(text()).not.includes('An account may hold 20 API keys')
    expect(above()).deep.equals(before)
    expect(disabled('Create API key')).equals(false)
  })
})
