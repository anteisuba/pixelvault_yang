// Reuse the app's tag editor offline. No user library or media enters Vite.
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

const result = await build({
  configFile: false,
  publicDir: false,
  logLevel: 'silent',
  plugins: [react()],
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    write: false,
    lib: {
      entry: fileURLToPath(new URL('./offline-nai.jsx', import.meta.url)),
      name: 'TagDesk',
      formats: ['iife'],
    },
  },
})
const assets = [result].flat().flatMap((r) => r.output)
const js = assets.find((v) => v.type === 'chunk').code
const css = assets.find((v) => v.fileName.endsWith('.css')).source
process.stdout.write(JSON.stringify({ js, css }))
