import { mountSite } from '@/site/mount'
import App from './App.vue'

mountSite(App, {
  app: 'files',
  name: 'Files',
  tagline: 'The files on your machines, from anywhere.',
  icon: 'bi-folder2-open',
})
