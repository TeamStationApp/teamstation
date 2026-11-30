import type { DoApi } from './doApi'
import type { Droplet, Size, Volume } from './gpu'

/**
 * An in-memory DigitalOcean, enough for the GPU commands: it answers the
 * paths they call from the state below and records every call made.
 */
export interface FakeState {
  sizes: Size[]
  images: Array<{ slug: string | null; regions: string[] }>
  droplets: Droplet[]
  volumes: Volume[]
  tags: string[]
  firewalls: Array<{
    id: string
    name: string
    inbound_rules: unknown[]
    outbound_rules: unknown[]
    tags: string[]
  }>
  keys: Array<{ id: number; public_key: string }>
}

export interface Call {
  method: string
  path: string
  body?: unknown
}

export const RTX4000: Size = {
  slug: 'gpu-4000adax1-20gb',
  price_hourly: 0.76,
  regions: ['tor1'],
  available: true,
  gpu_info: { model: 'nvidia_rtx4000_ada', count: 1 }
}

export function fakeState(): FakeState {
  return {
    sizes: [
      RTX4000,
      {
        slug: 's-1vcpu-1gb',
        price_hourly: 0.009,
        regions: ['tor1'],
        available: true
      }
    ],
    images: [{ slug: 'gpu-h100x1-base', regions: ['tor1', 'sfo3'] }],
    droplets: [],
    volumes: [],
    tags: [],
    firewalls: [],
    keys: [{ id: 7, public_key: 'ssh-ed25519 AAAAmilk paul@milk' }]
  }
}

export function fakeDo(state: FakeState): { api: DoApi; calls: Call[] } {
  const calls: Call[] = []
  let nextId = 100

  function answer(method: string, path: string, body?: any): any {
    calls.push({ method, path, body })
    const route = path.split('?')[0]
    if (method === 'GET' && route === '/sizes') return { sizes: state.sizes }
    if (method === 'GET' && route === '/images') return { images: state.images }
    if (method === 'GET' && route === '/droplets') {
      return {
        droplets: state.droplets.filter(one =>
          one.tags.includes('autodirector')
        )
      }
    }
    if (method === 'GET' && route === '/volumes')
      return { volumes: state.volumes }
    if (method === 'GET' && route === '/tags') {
      return { tags: state.tags.map(name => ({ name })) }
    }
    if (method === 'POST' && route === '/tags') {
      state.tags.push(body.name)
      return { tag: { name: body.name } }
    }
    if (route.startsWith('/tags/') && route.endsWith('/resources')) {
      const tag = route.split('/')[2]
      if (!state.tags.includes(tag)) throw new Error(`no tag ${tag}`)
      for (const { resource_id: id } of body.resources) {
        const volume = state.volumes.find(one => one.id === id)
        if (volume == null) throw new Error(`no volume ${id}`)
        const others = (volume.tags ?? []).filter(one => one !== tag)
        volume.tags = method === 'POST' ? [...others, tag] : others
      }
      return undefined
    }
    if (method === 'GET' && route === '/firewalls') {
      return { firewalls: state.firewalls }
    }
    if (method === 'GET' && route === '/account/keys') {
      return { ssh_keys: state.keys }
    }
    if (method === 'POST' && route === '/volumes') {
      const volume = {
        id: `vol-${nextId++}`,
        name: body.name,
        region: { slug: body.region },
        droplet_ids: [],
        tags: body.tags
      }
      state.volumes.push(volume)
      return { volume }
    }
    if (method === 'POST' && route === '/firewalls') {
      const firewall = { id: `fw-${nextId++}`, ...body }
      state.firewalls.push(firewall)
      return { firewall }
    }
    if (method === 'PUT' && route.startsWith('/firewalls/')) {
      const id = route.split('/')[2]
      const at = state.firewalls.findIndex(one => one.id === id)
      state.firewalls[at] = { id, ...body }
      return { firewall: state.firewalls[at] }
    }
    if (method === 'POST' && route === '/account/keys') {
      const key = { id: nextId++, public_key: body.public_key }
      state.keys.push(key)
      return { ssh_key: key }
    }
    if (method === 'POST' && route === '/droplets') {
      const droplet: Droplet = {
        id: nextId++,
        name: body.name,
        created_at: '2026-11-28T20:00:00Z',
        size_slug: body.size,
        tags: body.tags,
        region: { slug: body.region },
        status: 'new'
      }
      state.droplets.push(droplet)
      return { droplet }
    }
    if (method === 'DELETE' && route.startsWith('/droplets/')) {
      const id = Number(route.split('/')[2])
      state.droplets = state.droplets.filter(one => one.id !== id)
      return undefined
    }
    throw new Error(`fake DigitalOcean has no ${method} ${route}`)
  }

  return {
    calls,
    api: {
      get: async <T>(path: string) => answer('GET', path) as T,
      post: async <T>(path: string, body: unknown) =>
        answer('POST', path, body) as T,
      put: async <T>(path: string, body: unknown) =>
        answer('PUT', path, body) as T,
      del: async (path: string, body?: unknown) => {
        answer('DELETE', path, body)
      }
    }
  }
}

export function droplet(overrides: Partial<Droplet> = {}): Droplet {
  return {
    id: 1,
    name: 'autodirector-4000adax1-1',
    created_at: '2026-11-28T18:00:00Z',
    size_slug: 'gpu-4000adax1-20gb',
    tags: ['autodirector'],
    region: { slug: 'tor1' },
    status: 'active',
    networks: { v4: [{ ip_address: '203.0.113.9', type: 'public' }] },
    ...overrides
  }
}
