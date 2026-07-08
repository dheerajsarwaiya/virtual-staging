import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Proxy calibration/catalog calls to the FastAPI backend (started on :8017).
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/calibrate': 'http://localhost:8017',
      '/catalog': 'http://localhost:8017',
      '/health': 'http://localhost:8017',
    },
  },
})
