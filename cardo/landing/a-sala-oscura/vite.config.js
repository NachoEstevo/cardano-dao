import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const { VITE_CARDO_ORIGIN: origin } = loadEnv(mode, process.cwd(), 'VITE_CARDO_ORIGIN')
  if (mode !== 'hosted' && origin) {
    const url = new URL(origin)
    if (url.protocol !== 'https:' || url.origin !== origin || url.hostname.length > 253 ||
        !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(url.hostname)) {
      throw Error('VITE_CARDO_ORIGIN must be the HTTPS origin of the Cardo trial, without a trailing slash')
    }
  }
  return {}
})
