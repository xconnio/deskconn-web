<script setup lang="ts">
import { onMounted, ref } from 'vue'

import { SIGN_IN_PATH, finishSignIn, startSignIn } from '../lib/auth'
import { config } from '../lib/connection'
import { messageFor } from '../lib/messages'

defineProps<{ forShare: boolean }>()

// Back from the web app with a code: finish, then reload the page it started on, signed in.
const finishing = location.pathname === SIGN_IN_PATH
const busy = ref(finishing)
const error = ref('')

onMounted(async () => {
  if (!finishing) return
  try {
    location.replace(await finishSignIn())
  } catch (err) {
    error.value = messageFor(err)
    busy.value = false
  }
})

async function start() {
  busy.value = true
  error.value = ''
  try {
    await startSignIn()
  } catch (err) {
    error.value = messageFor(err)
    busy.value = false
  }
}
</script>

<template>
  <section class="card">
    <h1>{{ forShare ? 'Sign in to open this share' : 'Shared with you' }}</h1>
    <p class="muted">
      {{
        forShare
          ? 'It was shared with your Deskconn account, so sign in with the email it was sent to.'
          : 'Sign in to see what’s been shared with your Deskconn account.'
      }}
    </p>

    <button class="primary" type="button" :disabled="busy" @click="start">
      {{ busy ? 'Signing in…' : 'Sign in with Deskconn' }}
    </button>

    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p class="muted small signup">
      No account? <a :href="config.WEB_APP_URL">Create one in Deskconn</a>.
    </p>
  </section>
</template>
