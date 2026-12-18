<script setup lang="ts">
import { onMounted, ref } from 'vue'

import SignInCard from '@/site/SignInCard.vue'

import { SIGN_IN_PATH, finishSignIn, startSignIn } from '../lib/auth'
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
  <SignInCard
    :title="forShare ? 'Sign in to open this share' : 'Deskconn Share'"
    :tagline="
      forShare ? 'Sign in with the email it was sent to.' : 'What’s been shared with you, and what you share.'
    "
    :busy="busy"
    :error="error"
    @start="start"
  />
</template>
