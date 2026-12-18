<script setup lang="ts">
// The sign-in page of every site: files/ and terminal/ (SignInView.vue), and share/, which has
// neither Bootstrap nor the app's theme, so it's styled here in full.
defineProps<{ title: string; tagline: string; busy: boolean; error: string }>()
const emit = defineEmits<{ start: [] }>()
</script>

<template>
  <div class="signin-page">
    <section class="signin-card">
      <h1 class="signin-title">{{ title }}</h1>
      <p class="signin-tagline">{{ tagline }}</p>
      <p v-if="error" class="signin-error" role="alert">{{ error }}</p>
      <button class="signin-btn" type="button" :disabled="busy" @click="emit('start')">
        {{ busy ? 'Signing in…' : 'Sign in with Deskconn' }}
      </button>
    </section>
  </div>
</template>

<style scoped>
.signin-page {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #fff;
}

.signin-card {
  width: calc(100% - 56px);
  padding: 24px;
  border-radius: 16px;
  background: #fff;
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.176);
  color: #212529;
  text-align: center;
  animation: signin-in 0.2s cubic-bezier(0.23, 1, 0.32, 1);
}

@media (min-width: 576px) {
  .signin-card {
    width: calc((100% - 32px) * 10 / 12 - 24px);
  }
}

@media (min-width: 768px) {
  .signin-card {
    width: calc(50% - 24px);
    padding: 48px;
  }
}

@media (min-width: 992px) {
  .signin-card {
    width: calc(100% / 3 - 24px);
  }
}

.signin-title {
  margin: 0 0 8px;
  color: inherit;
  /* Bootstrap's h3: 1.75rem from 1200px up. */
  font-size: min(1.3rem + 0.6vw, 1.75rem);
  font-weight: 700;
  letter-spacing: -0.025em;
  line-height: 1.2;
}

.signin-tagline {
  margin: 0 0 24px;
  color: rgba(33, 37, 41, 0.75);
}

.signin-error {
  margin: 0 0 16px;
  padding: 16px;
  border: 1px solid #f1aeb5;
  border-radius: 6px;
  background: #f8d7da;
  color: #58151c;
}

.signin-btn {
  width: 100%;
  padding: 12px 24px;
  border: 1px solid #111827;
  border-radius: 8px;
  background: #111827;
  color: #fff;
  font: inherit;
  font-size: 1.25rem;
  font-weight: 700;
  line-height: 1.5;
  cursor: pointer;
  transition:
    background-color 0.2s ease,
    box-shadow 0.2s ease,
    transform 0.2s ease;
}

.signin-btn:disabled {
  opacity: 0.65;
  cursor: default;
}

.signin-btn:focus-visible {
  outline: 2px solid #2563eb;
  outline-offset: 2px;
}

@media (hover: hover) {
  .signin-btn:not(:disabled):hover {
    background: #1f2937;
    box-shadow: 0 4px 6px -1px rgba(17, 24, 39, 0.2);
    transform: translateY(-1px);
  }
}

@keyframes signin-in {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
}

@media (prefers-reduced-motion: reduce) {
  .signin-card {
    animation: none;
  }

  .signin-btn:not(:disabled):hover {
    transform: none;
  }
}
</style>
