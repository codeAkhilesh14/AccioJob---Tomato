import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const to = (key: string, port: number) => `http://127.0.0.1:${process.env[key] ?? port}`

export default defineConfig({
  plugins: [react()],
  build: { assetsInlineLimit: 0 }, // the content security policy only allows files from this site
  server: { port: 5173, proxy: { '/api/agent': to('AGENT_PORT', 4002), '/api': to('CONTROL_PORT', 4001), '/v1': to('GATEWAY_PORT', 4000) } },
})
