<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'

import { takeReturnPath } from '@/router/returnPath'
import { errorMessage } from '@/utils/errorMessage'

import SignInCard from './SignInCard.vue'
import { SIGN_IN_PATH, finishSignIn, startSignIn } from './signIn'
import type { Site } from './site'

const props = defineProps<{ site: Site }>()

const router = useRouter()

// Back from the web app with a code: finish, then go where the user was headed.
const finishing = location.pathname === SIGN_IN_PATH
const busy = ref(finishing)
const error = ref('')

onMounted(async () => {
  if (!finishing) return
  try {
    await finishSignIn()
    router.replace(takeReturnPath())
  } catch (e) {
    error.value = errorMessage(e)
    busy.value = false
  }
})

async function start() {
  busy.value = true
  error.value = ''
  try {
    await startSignIn(props.site.app)
  } catch (e) {
    error.value = errorMessage(e)
    busy.value = false
  }
}
</script>

<template>
  <SignInCard :title="`Deskconn ${site.name}`" :tagline="site.tagline" :busy="busy" :error="error" @start="start" />
</template>
