<script setup lang="ts">
import { computed, ref } from 'vue'

import { SIGN_IN_PATH, currentLogin, signOut, type Login } from './lib/auth'
import { supported } from './lib/connection'
import { parseToken } from './lib/shareCrypto'
import ReceivedList from './views/ReceivedList.vue'
import ShareView from './views/ShareView.vue'
import SignIn from './views/SignIn.vue'

// Three pages, from the URL alone:
//   /#<token>   a public link: the token never reaches a server, not even this site's
//   /s/<id>     a share for named users: they sign in to open it
//   /           what's been shared with the signed-in user
//   /signin     back from signing in through the web app (SignIn.vue)
const signingIn = location.pathname === SIGN_IN_PATH
// A public link's token is taken out of the address bar once read, so it isn't left in the tab's
// URL (open-tab sync, screenshots, copy). The entry's state keeps it for a reload or back/forward.
// The visit the browser recorded on opening the link still has it: nothing a page can do removes that.
const linkToken: string = signingIn ? '' : location.hash.slice(1) || history.state?.shareLink || ''
const token = parseToken(linkToken)
if (token && location.hash) history.replaceState({ shareLink: linkToken }, '', location.pathname)
// A public link pasted into this tab changes only the hash, which doesn't load the page again.
window.addEventListener('hashchange', () => location.reload())
const named = /^\/s\/([A-Za-z0-9_-]{22})\/?$/.exec(location.pathname)?.[1] ?? null
const badLink = !signingIn && !token && location.hash.length > 1

const login = ref<Login | null>(currentLogin())
const needsLogin = computed(() => !token && (signingIn || !login.value))

async function leave() {
  await signOut()
  login.value = null
}
</script>

<template>
  <header class="bar">
    <a class="brand" href="/">Deskconn <span>Share</span></a>
    <button v-if="login && !token" class="link" type="button" @click="leave">Sign out</button>
  </header>

  <main>
    <section v-if="!supported()" class="card">
      <h1>This browser can’t open shares</h1>
      <p>
        Shares come straight from the sender’s computer over WebTransport, which this browser
        doesn’t support. Open the link in a recent Chrome, Edge or Firefox, or in Safari 26 or later.
      </p>
      <p class="muted">Nothing is stored on a server, so there’s no other way to get it.</p>
    </section>

    <section v-else-if="badLink" class="card">
      <h1>This link is incomplete</h1>
      <p>Part of the link is missing or changed. Copy the whole link from the message it came in.</p>
    </section>

    <ShareView v-else-if="token" :access="{ shareId: token.shareId, secret: token.secret }" />

    <SignIn v-else-if="needsLogin" :for-share="!!named" />

    <ShareView v-else-if="named && login" :key="named" :access="{ shareId: named, login }" @signed-out="leave" />

    <ReceivedList v-else-if="login" :login="login" @signed-out="leave" />
  </main>

  <footer class="foot muted">
    Files come directly from the sender’s computer, encrypted end to end. Deskconn never stores them.
  </footer>
</template>
