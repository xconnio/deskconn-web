<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { FILES_URL, REVIEW_URL, SHARE_URL, TERMINAL_URL } from '../config'
import { rememberReturnPath } from '../router/returnPath'
import { authService } from '../services/authService'
import { useAuthStore } from '../stores/auth'
import { errorMessage } from '../utils/errorMessage'

// Signs a site of ours in: the share site (share.deskconn.com), the files site
// (files.deskconn.com), the terminal site (terminal.deskconn.com) or the review site
// (review.deskconn.com), as OAuth's authorization code with PKCE. It sent sha256 of a secret only it holds, and gets back a one-time code it redeems with that secret and its key. The code goes only
// to the site's configured address, never to one from the link, in the fragment so no server logs
// it: a link someone else made gets them nothing. Only on a click, naming the account: a page that
// opens this link can't sign the site in unnoticed, or as the wrong user.
const props = defineProps<{ app: 'share' | 'files' | 'terminal' | 'review' }>()

const SITES = {
  share: {
    name: 'Deskconn Share',
    url: SHARE_URL,
    access: 'It will see the files and secrets shared with this account, and can list and revoke the ones you share.',
  },
  files: {
    name: 'Deskconn Files',
    url: FILES_URL,
    access: 'It will be able to open and change the files on this account’s machines, and nothing else.',
  },
  terminal: {
    name: 'Deskconn Terminal',
    url: TERMINAL_URL,
    access: 'It will be able to run any command on this account’s machines, as you do in their terminals.',
  },
  review: {
    name: 'Deskconn Review',
    url: REVIEW_URL,
    access: 'It will be able to open, edit and create files on this account’s machines, and see their git changes, and nothing else.',
  },
}
const site = computed(() => SITES[props.app])

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()
const busy = ref(false)

const challenge = String(route.query.challenge ?? '')
const state = String(route.query.state ?? '')
const valid = /^[A-Za-z0-9_-]{43}$/.test(challenge) && /^[A-Za-z0-9_-]{16,64}$/.test(state)
// Computed: a fresh load (always, coming from the site) learns it's standalone only once
// autoLogin() has read the stored login.
const requestError = ref('')
const error = computed(() => {
  if (!valid) return `This sign-in link is incomplete. Start again from ${site.value.name}.`
  // A standalone login has no Deskconn account to sign the site in with.
  if (authStore.standalone) {
    return 'You are signed in to a standalone machine. Sign in with a Deskconn account instead.'
  }
  return requestError.value
})

const handleContinue = async () => {
  const session = authStore.session
  if (!session || !valid) return
  busy.value = true
  requestError.value = ''
  try {
    const result = await authService.authorizeSiteSignIn(session, challenge, props.app)
    const back = new URLSearchParams({ code: result.args[0].code, state })
    location.replace(`${site.value.url}/signin#${back}`)
  } catch (e: unknown) {
    requestError.value = errorMessage(e)
    busy.value = false
  }
}

const handleOtherAccount = async () => {
  busy.value = true
  try {
    await authStore.logout()
  } finally {
    rememberReturnPath(route.fullPath)
    router.push('/login')
  }
}
</script>

<template>
  <div class="row justify-content-center align-items-center min-vh-100 m-0">
    <div class="col-12 col-sm-10 col-md-6 col-lg-4">
      <div class="card shadow-lg border-0 fade-in-up">
        <div class="card-body p-4 p-md-5 text-center">
          <h3 class="card-title fw-bold mb-3">{{ site.name }}</h3>
          <div v-if="error" class="alert alert-danger" role="alert">{{ error }}</div>
          <template v-else>
            <p>
              Sign in to {{ site.name }} as
              <strong>{{ authStore.user?.email ?? authStore.user?.name }}</strong
              >?
            </p>
            <p class="text-muted small">
              {{ site.access }} Close this tab if you didn't start this sign-in yourself.
            </p>
          </template>
          <!-- Kept under an error the link survives: Continue can be tried again. -->
          <div v-if="valid" class="d-grid gap-2 mt-4">
            <button
              v-if="!authStore.standalone"
              class="btn btn-primary btn-lg"
              :disabled="!authStore.session || busy"
              @click="handleContinue"
            >
              {{ authStore.session ? (error ? 'Try again' : 'Continue') : 'Connecting…' }}
            </button>
            <button class="btn btn-outline-secondary" :disabled="busy" @click="handleOtherAccount">
              Use another account
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
