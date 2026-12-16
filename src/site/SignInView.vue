<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'

import { takeReturnPath } from '@/router/returnPath'
import { errorMessage } from '@/utils/errorMessage'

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
  <div class="row justify-content-center align-items-center flex-grow-1 w-100 m-0 px-3 px-md-0">
    <div class="col-12 col-sm-10 col-md-6 col-lg-4">
      <div class="card shadow-lg border-0 fade-in-up">
        <div class="card-body p-4 p-md-5 text-center">
          <h3 class="card-title fw-bold mb-2">Deskconn {{ site.name }}</h3>
          <p class="text-muted mb-4">{{ site.tagline }}</p>
          <div v-if="error" class="alert alert-danger" role="alert">{{ error }}</div>
          <div class="d-grid">
            <button class="btn btn-primary btn-lg" :disabled="busy" @click="start">
              {{ busy ? 'Signing in…' : 'Sign in with Deskconn' }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
