import { CONFIG_DEFAULTS } from './config.defaults'

const runtimeConfig = (window as Window & { __APP_CONFIG__?: Record<string, string> }).__APP_CONFIG__ ?? {}

export const WAMP_WT_URL = runtimeConfig.WAMP_WT_URL ?? import.meta.env.VITE_WAMP_WT_URL ?? CONFIG_DEFAULTS.WAMP_WT_URL
export const WAMP_WT_CERT_URL =
  runtimeConfig.WAMP_WT_CERT_URL ?? import.meta.env.VITE_WAMP_WT_CERT_URL ?? CONFIG_DEFAULTS.WAMP_WT_CERT_URL
export const WAMP_REALM = runtimeConfig.WAMP_REALM ?? import.meta.env.VITE_WAMP_REALM ?? CONFIG_DEFAULTS.WAMP_REALM
export const REGISTRATION_AUTHID =
  runtimeConfig.REGISTRATION_AUTHID ?? import.meta.env.VITE_REGISTRATION_AUTHID ?? CONFIG_DEFAULTS.REGISTRATION_AUTHID
// The share site, which signs in through /share/authorize: the only place that sends its code.
export const SHARE_URL = runtimeConfig.SHARE_URL ?? import.meta.env.VITE_SHARE_URL ?? CONFIG_DEFAULTS.SHARE_URL
// The files site (files/), which signs in through /files/authorize as the share site does.
export const FILES_URL = runtimeConfig.FILES_URL ?? import.meta.env.VITE_FILES_URL ?? CONFIG_DEFAULTS.FILES_URL
// The terminal site (terminal/), likewise through /terminal/authorize.
export const TERMINAL_URL = runtimeConfig.TERMINAL_URL ?? import.meta.env.VITE_TERMINAL_URL ?? CONFIG_DEFAULTS.TERMINAL_URL
// The review site (review/), likewise through /review/authorize.
export const REVIEW_URL = runtimeConfig.REVIEW_URL ?? import.meta.env.VITE_REVIEW_URL ?? CONFIG_DEFAULTS.REVIEW_URL

// Baked in at Docker build time from a GitHub Actions secret (see Dockerfile/docker.yml),
// not part of the runtime __APP_CONFIG__ path used for the vars above.
export const REGISTRATION_PRIVATE_KEY =
  import.meta.env.VITE_REGISTRATION_PRIVATE_KEY ?? CONFIG_DEFAULTS.REGISTRATION_PRIVATE_KEY

// Realm deskconnd serves in standalone mode (deskconnd --standalone), see deskconn's common.StandaloneRealm.
export const STANDALONE_REALM = 'com.deskconn.standalone'
