import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

// Only the local presenter knows the app port. The regular site and its
// production build keep the embedded demo and never probe a visitor's machine.
export async function present(appPort, personalOnly=false) {
  const root=fileURLToPath(new URL('.',import.meta.url))
  const site=await createServer({
    root, configFile:false, envFile:false, appType:'mpa', logLevel:'error',
    define:{'import.meta.env.KADO_APP_PORT':String(appPort),'import.meta.env.CARDO_PREVIEW':String(personalOnly)},
    server:{host:'127.0.0.1',port:4301,strictPort:true,cors:false,hmr:false,watch:null,
      fs:{strict:true,allow:[root]}}
  })
  try {
    await site.listen()
    return site
  } catch(error) {
    await site.close()
    throw error
  }
}
