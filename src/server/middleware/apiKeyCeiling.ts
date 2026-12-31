import type { RequestHandler } from 'express'

import { isImportPermission } from '../../common/apiKeys'
import { forbidden, updateRequired } from '../../common/errors'
import { belowApiPrefix, keyNeedsAt } from '../auth/apiKeyFamilies'
import { keyAllows } from '../auth/sessions'
import {
  isLegacySeasonAddress,
  LEGACY_SEASON_MESSAGE
} from '../routes/legacySeasons'

/**
 * The ceiling on a user API key: the families of `API_KEY_FAMILIES` and, for
 * Import API v1, `IMPORT_FAMILY`, and within them only what the key was given. It runs right after `withActor`,
 * before any route, so a route keeps its own checks and the key can only
 * take rights away. A session, a machine token and Tess pass untouched.
 *
 * Health, the time and the API documents ignore the key: they answer as they
 * would anybody. Every other request a key makes outside its families, under
 * either API or not, is refused: as `updateRequired` when it is a 1.x address
 * (`isLegacySeasonAddress`), else as `forbidden`.
 */
export function withApiKeyCeiling(): RequestHandler {
  return (req, res, next) => {
    const actor = req.actor
    if (actor?.apiKey == null) {
      next()
      return
    }
    const below = belowApiPrefix(req.path)
    const needs = keyNeedsAt(req.method, req.path)
    if (needs === 'keyless') {
      req.actor = undefined
      next()
      return
    }
    const allowed =
      needs === 'anyRead'
        ? [...actor.apiKey.permissions].some(
            held => held.endsWith(':read') && !isImportPermission(held)
          )
        : needs != null && keyAllows(actor, needs)
    if (!allowed) {
      // A 1.x address no family lists, as a key written before divisions
      // still asks for, is told to update as anybody else asking for it is.
      // That only refuses, so it grants the key nothing.
      next(
        below != null &&
          isLegacySeasonAddress({
            method: req.method,
            path: below,
            query: req.query
          })
          ? updateRequired(LEGACY_SEASON_MESSAGE)
          : forbidden('This API key cannot do that')
      )
      return
    }
    next()
  }
}
