import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Where the API runs. API_ORIGIN moves it (another port, or a server elsewhere); default is the local one.
const api = process.env.API_ORIGIN ?? 'http://localhost:3001'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // One origin for the demo: Vite serves the app and forwards the API and
    // generated files to Express, so a tunnel only needs this one port.
    proxy: {
      '/api': api,
      '/files': api,
    },
  },
})
