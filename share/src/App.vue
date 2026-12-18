<script setup lang="ts">
import { computed, ref } from 'vue'

import { SIGN_IN_PATH, currentLogin, signOut, type Login } from './lib/auth'
import { supported } from './lib/connection'
import { parseToken } from './lib/shareCrypto'
import MyShares from './views/MyShares.vue'
import ReceivedList from './views/ReceivedList.vue'
import ShareView from './views/ShareView.vue'
import SignIn from './views/SignIn.vue'

// The pages, from the URL alone:
//   /#<token>   a public link: the token never reaches a server, not even this site's
//   /s/<id>     a share for named users: they sign in to open it
//   /           what's been shared with the signed-in user
//   /mine       what the signed-in user shares, to revoke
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

// The two lists, in the address bar too: a reload, or signing in, comes back to the one on show.
const showMine = ref(/^\/mine\/?$/.test(location.pathname))
function show(mine: boolean) {
  showMine.value = mine
  history.replaceState(null, '', mine ? '/mine' : '/')
}
// The sign-in page is the other sites', with nothing around it.
const signin = computed(() => supported() && !badLink && needsLogin.value)
const home = computed(() => supported() && !badLink && !token && !named && !needsLogin.value)

async function leave() {
  await signOut()
  login.value = null
}
</script>

<template>
  <div class="page" :class="{ home, signin }">
    <header v-if="!signin" class="bar">
      <a class="brand" href="/">Deskconn <span>Share</span></a>
      <template v-if="login && !token">
        <span class="user" :title="login.email">{{ login.email }}</span>
        <button class="signout" type="button" @click="leave">Sign out</button>
      </template>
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

      <template v-else-if="login">
        <h1 class="title">Shares</h1>
        <nav class="tabs" aria-label="Shares">
          <button type="button" :aria-current="showMine ? undefined : 'page'" @click="show(false)">Shared with you</button>
          <button type="button" :aria-current="showMine ? 'page' : undefined" @click="show(true)">My shares</button>
        </nav>
        <KeepAlive>
          <component :is="showMine ? MyShares : ReceivedList" :login="login" @signed-out="leave" />
        </KeepAlive>
      </template>
    </main>

    <footer v-if="!signin" class="foot muted">
      Files come directly from the sender’s computer, encrypted end to end. Deskconn never stores them.
    </footer>
  </div>
</template>
