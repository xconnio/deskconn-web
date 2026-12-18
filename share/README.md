# share.deskconn.com

The site behind share links (`share.deskconn.com`): it downloads what someone shared from their
computer with Deskconn. Files come straight from the sender's machine, encrypted end to end;
nothing is stored on a server. The protocol is in deskconn-services' `docs/shares.md`.

It's its own app, built and deployed apart from the web app, but it lives here to share its
`package.json` and some of its code. It's on another origin, so it keeps its own login key. It
signs in through the web app, as OAuth's authorization code with PKCE: it sends the user to the
web app's `/share/authorize` with sha256 of a secret only its tab holds; signed in there, the web
app sends a one-time code back to `/signin` here (always to its configured `SHARE_URL`, never to
an address from the link); this site redeems the code with the secret and its public key. The key
never travels in a link, and a code is no use to anyone but the tab that asked for it.

| URL | What it is |
|---|---|
| `/#<token>` | A public link. The token (share ID + secret) stays in the fragment, so it never reaches a server, this site's included. |
| `/s/<id>` | A share for named users: they sign in through the web app to open it. |
| `/` | What's been shared with the signed-in user. |
| `/mine` | What the signed-in user shares, each with a button to revoke it. Needs a router and share service that let `user:share` call `share.list` and `share.revoke`; before that it links to the web app's Settings. |

A shared folder is browsed live, as the web app's Files app browses a machine:

- **One folder at a time.** Its entries stream in as the sender's computer reads the folder, so a
  folder of any size opens at once; they're shown 300 at a time and sorted once all have arrived.
- **Thumbnails** of images, videos and PDFs come from the sender's computer as it makes them (the
  same thumbnail cache the Files app uses there).
- **Previews**: images open full size and step through the folder's other images (arrows or
  ← →); video and audio play from the sender's computer by byte range, through the service
  worker, so they start at once and seek. A shared file that's an image, video or audio has a
  Preview button too. Images over 100 MB are downloaded instead.
- **Saving** a file streams it to disk as it arrives. Nothing is zipped or stored.

Only the shared folder is reachable: the computer refuses any path outside it, through a symlink,
or into `~/.ssh`, `~/.gnupg` or `~/.deskconn`, whether listing, previewing or saving.

Browsing doesn't use up a download; a thumbnail, a preview or a saved file does (each shows the
file). The visit may then preview and save as many of the share's files as it likes for 4 hours:
it's one download.

A secret is on the page, each value of its `KEY=value` lines on its own. Those `desk share --hide`
names (`--hide-all`: every one), comments beside them, and a secret without keys are hidden until
shown, and can be copied while hidden.

The preview code is the web app's: file types from `src/utils/fileTypes.ts`, the range-request
proxy from `src/swStream.ts` (both service workers use it) and `src/utils/mediaStream.ts`.

It needs WebTransport (recent Chrome, Edge or Firefox; Safari 26+). Other browsers get a page
saying so; there's no fallback, since the bytes come from the sender's machine through the router.

## Development

From the repository root:

```sh
npm run share:dev     # against a router on localhost:8082 (see the Makefile for certificates)
npm run share:test    # key vectors, the share stream (reads, streamed listings, thumbnails) against a fake machine
npm run share:build   # into dist-share/
```

The dev server runs on port 5174, beside the web app's 5173. `npm test` runs these tests too.

## Deploying

share.deskconn.com is the `deskconn-share` Vercel project (`share/vercel.json`), deployed by
`.github/workflows/deploy-share.yml`. To host it yourself:

`make build-docker-share` builds an nginx image (`share/Dockerfile`, from the repository root). It writes `config.js` from these variables when it starts:

| Variable | Default |
|---|---|
| `WAMP_WT_URL` | `https://api.deskconn.com:8082/wamp` |
| `WAMP_WT_CERT_URL` | empty: the router's certificate is trusted normally |
| `WEB_APP_URL` | `https://web.deskconn.com`, linked for creating an account |

The page sends no referrer and loads nothing from other origins (see `nginx.conf`): thumbnails
are `data:` URLs, image previews `blob:` URLs, and video and audio come from its own service worker.
