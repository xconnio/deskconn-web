<script setup lang="ts">
import { ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { SHARE_URL } from '../config'
import { authService } from '../services/authService'
import { useAuthStore } from '../stores/auth'
import { errorMessage } from '../utils/errorMessage'

// Signs the share site (share.deskconn.com) in, as OAuth's authorization code with PKCE: it sent
// sha256 of a secret only it holds, and gets back a one-time code it redeems with that secret and
// its key. The code goes only to SHARE_URL, never to an address from the link, in the fragment so
// no server logs it: a link someone else made gets them nothing.
const route = useRoute()
const authStore = useAuthStore()
const error = ref('')

const challenge = String(route.query.challenge ?? '')
const state = String(route.query.state ?? '')
const valid = /^[A-Za-z0-9_-]{43}$/.test(challenge) && /^[A-Za-z0-9_-]{16,64}$/.test(state)
if (!valid) error.value = 'This sign-in link is incomplete. Start again from Deskconn Share.'

watch(
  () => authStore.session,
  async (session) => {
    if (!session || !valid || error.value) return
    try {
      const result = await authService.authorizeShareLogin(session, challenge)
      const back = new URLSearchParams({ code: result.args[0].code, state })
      location.replace(`${SHARE_URL}/signin#${back}`)
    } catch (e: unknown) {
      error.value = errorMessage(e)
    }
  },
  { immediate: true },
)
</script>

<template>
  <div class="row justify-content-center align-items-center min-vh-100 m-0">
    <div class="col-12 col-sm-10 col-md-6 col-lg-4">
      <div class="card shadow-lg border-0 fade-in-up">
        <div class="card-body p-4 p-md-5 text-center">
          <h3 class="card-title fw-bold mb-3">Deskconn Share</h3>
          <div v-if="error" class="alert alert-danger" role="alert">{{ error }}</div>
          <p v-else>Signing you in to Deskconn Share…</p>
        </div>
      </div>
    </div>
  </div>
</template>
