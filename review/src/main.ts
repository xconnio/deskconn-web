import { mountSite } from '@/site/mount'
import App from './App.vue'

mountSite(App, {
  app: 'review',
  name: 'Review',
  tagline: 'Read, review and edit the code on your machines, from anywhere.',
  icon: 'bi-file-diff',
})
