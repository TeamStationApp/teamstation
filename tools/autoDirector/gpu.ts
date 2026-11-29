import type { DoApi } from './doApi'

/**
 * Hourly GPU Droplets for the auto-director, started and destroyed from the
 * Mac.
 *
 * A GPU Droplet bills by the hour whether or not anything runs on it, and a
 * powered-off one still bills, so the only safe state for one nobody is using
 * is destroyed. Every Droplet is therefore born with an expiry in its tags,
 * and `reap` — run at the start and end of every session — destroys whatever
 * has outlived it. What must survive a Droplet, the downloaded corpus, lives
 * on a volume instead, which costs a tenth as much and is never touched here.
 */

export const REGION = 'tor1'
export const TAG = 'autodirector'
export const EXPIRES_PREFIX = 'autodirector-expires-'
export const VOLUME_NAME = 'autodirector-corpus'
export const VOLUME_GB = 300
export const FIREWALL_NAME = 'autodirector'
/** The NVIDIA image DigitalOcean builds for every NVIDIA GPU size. */
export const IMAGE_SLUG = 'gpu-h100x1-base'
export const MAX_HOURS = 24

export interface Size {
  slug: string
  price_hourly: number
  regions: string[]
  available: boolean
  gpu_info?: { model?: string; count?: number }
}

export interface Droplet {
  id: number
  name: string
  created_at: string
  size_slug: string
  tags: string[]
  status: string
  networks?: { v4?: Array<{ ip_address: string; type: string }> }
}

interface Volume {
  id: string
  name: string
  region: { slug: string }
}

interface Firewall {
  id: string
  name: string
  inbound_rules: unknown[]
  outbound_rules: unknown[]
  tags: string[]
}

export async function gpuSize(api: DoApi, slug: string): Promise<Size> {
  const { sizes } = await api.get<{ sizes: Size[] }>('/sizes?per_page=200')
  const size = sizes.find(one => one.slug === slug)
  if (size?.gpu_info == null) {
    const offered = sizes
      .filter(one => one.gpu_info != null)
      .map(one => one.slug)
      .join(', ')
    throw new Error(`${slug} is not a GPU size this account has (${offered})`)
  }
  if (!size.available || !size.regions.includes(REGION)) {
    throw new Error(`${slug} is not available in ${REGION} right now`)
  }
  return size
}

export async function gpuImage(api: DoApi): Promise<string> {
  const { images } = await api.get<{
    images: Array<{ slug: string | null; regions: string[] }>
  }>('/images?type=distribution&per_page=200')
  const image = images.find(one => one.slug === IMAGE_SLUG)
  if (image == null || !image.regions.includes(REGION)) {
    throw new Error(`the image ${IMAGE_SLUG} is not offered in ${REGION}`)
  }
  return IMAGE_SLUG
}

export async function listDroplets(api: DoApi): Promise<Droplet[]> {
  const { droplets } = await api.get<{ droplets: Droplet[] }>(
    `/droplets?tag_name=${TAG}&per_page=200`
  )
  return droplets
}

/** When a Droplet must be gone by, from its tag; null for one with none. */
export function expiresAt(droplet: Droplet): Date | null {
  const tag = droplet.tags.find(one => one.startsWith(EXPIRES_PREFIX))
  if (tag == null) return null
  const seconds = Number(tag.slice(EXPIRES_PREFIX.length))
  return Number.isFinite(seconds) ? new Date(seconds * 1000) : null
}

export function publicIp(droplet: Droplet): string | undefined {
  return droplet.networks?.v4?.find(one => one.type === 'public')?.ip_address
}

/** The volume, created on first use; it outlives every Droplet. */
export async function ensureVolume(api: DoApi): Promise<Volume> {
  const { volumes } = await api.get<{ volumes: Volume[] }>(
    `/volumes?name=${VOLUME_NAME}&region=${REGION}`
  )
  if (volumes.length > 0) return volumes[0]
  const { volume } = await api.post<{ volume: Volume }>('/volumes', {
    name: VOLUME_NAME,
    region: REGION,
    size_gigabytes: VOLUME_GB,
    filesystem_type: 'ext4',
    description: 'auto-director corpus, kept between GPU Droplets',
    tags: [TAG]
  })
  return volume
}

/**
 * The firewall for every tagged Droplet: SSH from the caller's address only,
 * anything outbound. The address is refreshed on every `up`, because the Mac's
 * public address is the one thing here that can change between sessions.
 */
export async function ensureFirewall(
  api: DoApi,
  callerIp: string
): Promise<Firewall> {
  const spec = {
    name: FIREWALL_NAME,
    inbound_rules: [
      {
        protocol: 'tcp',
        ports: '22',
        sources: { addresses: [`${callerIp}/32`] }
      }
    ],
    outbound_rules: ['tcp', 'udp', 'icmp'].map(protocol => ({
      protocol,
      ports: protocol === 'icmp' ? undefined : 'all',
      destinations: { addresses: ['0.0.0.0/0', '::/0'] }
    })),
    tags: [TAG]
  }
  const { firewalls } = await api.get<{ firewalls: Firewall[] }>(
    '/firewalls?per_page=200'
  )
  const found = firewalls.find(one => one.name === FIREWALL_NAME)
  if (found == null) {
    return (await api.post<{ firewall: Firewall }>('/firewalls', spec)).firewall
  }
  return (await api.put<{ firewall: Firewall }>(`/firewalls/${found.id}`, spec))
    .firewall
}

/** The account's id for this public key, adding the key when it is missing. */
export async function sshKeyId(
  api: DoApi,
  publicKey: string,
  keyName: string
): Promise<number> {
  const wanted = publicKey.trim().split(/\s+/).slice(0, 2).join(' ')
  const { ssh_keys: keys } = await api.get<{
    ssh_keys: Array<{ id: number; public_key: string }>
  }>('/account/keys?per_page=200')
  const found = keys.find(
    one => one.public_key.trim().split(/\s+/).slice(0, 2).join(' ') === wanted
  )
  if (found != null) return found.id
  const { ssh_key: added } = await api.post<{ ssh_key: { id: number } }>(
    '/account/keys',
    { name: keyName, public_key: wanted }
  )
  return added.id
}

export interface UpOptions {
  sizeSlug: string
  hours: number
  callerIp: string
  publicKey: string
  keyName: string
  userData: string
  now?: Date
}

export async function up(api: DoApi, options: UpOptions): Promise<Droplet> {
  const { sizeSlug, hours, callerIp, publicKey, keyName, userData } = options
  if (!(hours > 0 && hours <= MAX_HOURS)) {
    throw new Error(`--hours must be more than 0 and at most ${MAX_HOURS}`)
  }
  const now = options.now ?? new Date()
  const size = await gpuSize(api, sizeSlug)
  const running = (await listDroplets(api)).filter(
    one => one.size_slug === size.slug
  )
  if (running.length > 0) {
    throw new Error(
      `${running.map(one => one.name).join(', ')} is already running on ${size.slug}; ` +
        'use it, or `gpu down` it first'
    )
  }
  const image = await gpuImage(api)
  const volume = await ensureVolume(api)
  await ensureFirewall(api, callerIp)
  const keyId = await sshKeyId(api, publicKey, keyName)
  const expires = Math.floor(now.getTime() / 1000 + hours * 3600)
  const name = `autodirector-${size.slug.split('-')[1]}-${Math.floor(now.getTime() / 1000)}`
  const { droplet } = await api.post<{ droplet: Droplet }>('/droplets', {
    name,
    region: REGION,
    size: size.slug,
    image,
    ssh_keys: [keyId],
    volumes: [volume.id],
    tags: [TAG, `${EXPIRES_PREFIX}${expires}`],
    user_data: userData,
    monitoring: true
  })
  return droplet
}

export interface StatusRow {
  name: string
  size: string
  status: string
  ip: string
  hoursUp: number
  costSoFar: number
  expiresAt: string
}

export async function status(
  api: DoApi,
  now = new Date()
): Promise<StatusRow[]> {
  const droplets = await listDroplets(api)
  if (droplets.length === 0) return []
  const { sizes } = await api.get<{ sizes: Size[] }>('/sizes?per_page=200')
  const hourly = new Map(sizes.map(one => [one.slug, one.price_hourly]))
  return droplets.map(droplet => {
    const hoursUp =
      (now.getTime() - new Date(droplet.created_at).getTime()) / 3600000
    // DigitalOcean bills each started hour, so a minute in is an hour's cost.
    const billed = Math.max(1, Math.ceil(hoursUp))
    return {
      name: droplet.name,
      size: droplet.size_slug,
      status: droplet.status,
      ip: publicIp(droplet) ?? '',
      hoursUp: Math.round(hoursUp * 100) / 100,
      costSoFar:
        Math.round(billed * (hourly.get(droplet.size_slug) ?? 0) * 100) / 100,
      expiresAt: expiresAt(droplet)?.toISOString() ?? 'none'
    }
  })
}

export async function findDroplet(api: DoApi, name: string): Promise<Droplet> {
  const droplet = (await listDroplets(api)).find(one => one.name === name)
  if (droplet == null) throw new Error(`no ${TAG} Droplet is named ${name}`)
  return droplet
}

/** Destroys one tagged Droplet. The volume stays. */
export async function down(api: DoApi, name: string): Promise<Droplet> {
  const droplet = await findDroplet(api, name)
  await api.del(`/droplets/${droplet.id}`)
  return droplet
}

/** Destroys every tagged Droplet whose expiry has passed, and only those. */
export async function reap(api: DoApi, now = new Date()): Promise<string[]> {
  const reaped: string[] = []
  for (const droplet of await listDroplets(api)) {
    const expiry = expiresAt(droplet)
    if (!droplet.tags.includes(TAG) || expiry == null) continue
    if (expiry.getTime() > now.getTime()) continue
    await api.del(`/droplets/${droplet.id}`)
    reaped.push(droplet.name)
  }
  return reaped
}
