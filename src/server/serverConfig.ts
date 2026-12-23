import { makeConfig } from 'cleaner-config'
import type { Cleaner } from 'cleaners'

import { modelSettingLabel } from '../common/modelSettings'
import {
  asAuthority,
  type Authority,
  hostOf,
  httpOrigin,
  PRIMARY_HOST
} from '../common/primaryUrl'
import { asServerConfig, type ServerConfig } from './serverConfigSchema'

export {
  asServerConfig,
  type LiveSettings,
  type ServerConfig,
  type SmtpSettings
} from './serverConfigSchema'

/**
 * `asServerConfig` for the file a server starts from. It says, once, that a
 * `tess.model` left in the file names nobody's model any more: loading the
 * file drops it from there.
 */
export function loadedConfig(
  say: (line: string) => void
): Cleaner<ServerConfig> {
  let said = false
  return raw => {
    const { tess } = (raw ?? {}) as { tess?: { model?: unknown } | null }
    if (!said && tess?.model !== undefined) {
      said = true
      say(
        `serverConfig.json: tess.model is ignored. Tess's model is the "${modelSettingLabel('tessSlug')}" setting on Node administration.`
      )
    }
    return asServerConfig(raw)
  }
}

function loadServerConfig(): ServerConfig {
  try {
    return makeConfig(loadedConfig(console.error), './serverConfig.json')
  } catch {
    // cleaner-config includes the entire input in validation errors, which
    // can contain OAuth client secrets and other private configuration.
    throw new Error('Invalid server configuration')
  }
}
export const serverConfig: ServerConfig = loadServerConfig()

/**
 * What this server is called: a host, with a port only where it has one.
 *
 * The override when a deployment sets one, and otherwise the name in the
 * source, which is what production runs on. Resolved once, here, so no caller
 * has to remember which of the two it is.
 */
export const primaryAuthority: Authority =
  serverConfig.primaryUrlOverride === ''
    ? PRIMARY_HOST
    : asAuthority(serverConfig.primaryUrlOverride)

/** The same name with the scheme it implies: the origin links are built on. */
export const publicUrl: string = httpOrigin(primaryAuthority)

/**
 * The issuer device event control keys are derived from: the configured
 * `eventControlIssuer`, or else the public origin.
 */
export function eventControlIssuerOf(
  config: Pick<ServerConfig, 'eventControlIssuer'>,
  origin: string
): string {
  return config.eventControlIssuer ?? origin
}

/**
 * Where request traffic connects: the pooler when there is one, and otherwise
 * the database itself. `databaseUrl` stays the database's own address, for
 * what a transaction pool cannot carry and for the name it holds.
 */
export function requestDatabaseUrl(
  config: Pick<ServerConfig, 'databaseUrl' | 'databasePoolUrl'>
): string {
  return config.databasePoolUrl === ''
    ? config.databaseUrl
    : config.databasePoolUrl
}

/** Where a feature reaches Anthropic, and its key. Never sent to a client. */
export interface AnthropicProvider {
  apiKey: string
  baseUrl: string
}

/** Tess's provider, or null when nothing has a key for her. */
export function tessSettings(
  config: Pick<ServerConfig, 'tess' | 'dictation'>
): AnthropicProvider | null {
  const apiKey = config.tess?.apiKey ?? config.dictation?.anthropic?.apiKey
  if (apiKey == null || apiKey === '') return null
  return {
    apiKey,
    baseUrl: config.tess?.baseUrl ?? 'https://api.anthropic.com/v1'
  }
}

/** The recaps' provider, or null when they have no key of their own. */
export function recapSettings(
  config: Pick<ServerConfig, 'recap'>
): AnthropicProvider | null {
  const { recap } = config
  const apiKey = recap?.apiKey?.trim() ?? ''
  return recap == null || apiKey === ''
    ? null
    : { apiKey, baseUrl: recap.baseUrl }
}

/** The same name again with no port, which is what a stream URL names. */
export const primaryHost: string = hostOf(primaryAuthority)
