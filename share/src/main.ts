import { createApp } from 'vue'

import 'bootstrap-icons/font/bootstrap-icons.css'

import App from './App.vue'
import './style.css'
import { registerSaver } from './lib/download'

createApp(App).mount('#app')
void registerSaver()
