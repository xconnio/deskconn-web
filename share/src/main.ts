import { createApp } from 'vue'

import App from './App.vue'
import './style.css'
import { registerSaver } from './lib/download'

createApp(App).mount('#app')
void registerSaver()
