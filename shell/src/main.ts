import { mountSite } from '@/site/mount'
import App from './App.vue'

mountSite(App, {
  app: 'shell',
  name: 'Shell',
  tagline: 'A terminal on your machines, from anywhere.',
  icon: 'bi-terminal',
})
