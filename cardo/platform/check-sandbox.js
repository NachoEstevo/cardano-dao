import { sandboxClient } from './izipay.js'

try {
  const client = sandboxClient({key:process.env.IZIPAY_SANDBOX_KEY,secret:process.env.IZIPAY_SANDBOX_SECRET})
  console.log('Sandbox tariff in cents and basis points', await client.pricing())
} catch {
  console.error('Sandbox pricing unavailable. Check the dedicated test key and signing secret.')
  process.exitCode=1
}
