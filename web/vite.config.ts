import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const to = (key: string, port: number) => `http://127.0.0.1:${process.env[key] ?? port}`

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { '/api/agent': to('AGENT_PORT', 4002), '/api': to('CONTROL_PORT', 4001), '/v1': to('GATEWAY_PORT', 4000) } },
})
