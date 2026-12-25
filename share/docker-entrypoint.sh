#!/bin/sh
set -e

cat > /usr/share/nginx/html/config.js <<CONFIG
window.__APP_CONFIG__ = {
  WAMP_WT_URL: "${WAMP_WT_URL:-xconn://api.deskconn.com}",
  WAMP_WT_CERT_URL: "${WAMP_WT_CERT_URL:-}",
  WEB_APP_URL: "${WEB_APP_URL:-https://web.deskconn.com}"
};
CONFIG

exec "$@"
