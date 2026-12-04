import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import path from 'path'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, path.resolve(__dirname, '..'), ['VITE_', 'NEXT_PUBLIC_', 'CARTO_'])
  return {
    envDir: '../',
    plugins: [react(), tailwindcss()],
    define: {
      'process.env.VITE_MAP_API_KEY': JSON.stringify(env.VITE_MAP_API_KEY || ''),
      'process.env.NEXT_PUBLIC_MAP_KEY': JSON.stringify(env.NEXT_PUBLIC_MAP_KEY || ''),
      'process.env.VITE_STADIA_API_KEY': JSON.stringify(env.VITE_STADIA_API_KEY || ''),
      'process.env.VITE_DARK_MAP_URL': JSON.stringify(env.VITE_DARK_MAP_URL || ''),
      'process.env.CARTO_API_KEY': JSON.stringify(env.CARTO_API_KEY || env.VITE_CARTO_API_KEY || ''),
      'process.env.VITE_CARTO_API_KEY': JSON.stringify(env.VITE_CARTO_API_KEY || env.CARTO_API_KEY || ''),
    },
    server: {
      port: 5173,
      proxy: {
        '/api': {
          target: 'http://127.0.0.1:8080',
          changeOrigin: true,
        },
        '/ws': {
          target: 'ws://127.0.0.1:8080',
          ws: true,
        },
      },
    },
  }
})

