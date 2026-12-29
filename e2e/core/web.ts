/**
 * The page types a rig reads through `WebSession.page`, so no test or rig
 * imports puppeteer itself (the `no-infra` rule).
 */
export type { HTTPRequest, HTTPResponse, Page } from 'puppeteer'
