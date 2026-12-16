import { mountSite } from '@/site/mount'
import App from './App.vue'

mountSite(App, {
  app: 'terminal',
  name: 'Terminal',
  tagline: 'A terminal on your machines, from anywhere.',
  icon: 'bi-terminal',
})
