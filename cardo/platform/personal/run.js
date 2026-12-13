// The read-only process never loads issuer credentials, journals or signing UI.
const [mode, ...extra] = process.argv.slice(2)
if (extra.length || ![undefined,'--preprod','--sandbox'].includes(mode)) {
  console.error('Choose the read-only preview, --preprod or --sandbox.')
  process.exitCode = 1
} else if (mode === '--sandbox') {
  await import('./sandbox.js')
} else {
  await import('./start-preview.js')
}
