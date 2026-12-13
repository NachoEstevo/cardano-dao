import { cash, line } from '/ui.js'
import { icon } from '/icons.js'

const form = document.querySelector('#personal-estimate')
const amount = form.elements.amount
const breakdown = document.querySelector('#breakdown')
const price = document.querySelector('#price')
const button = document.querySelector('#refresh')
button.insertAdjacentHTML('afterbegin', icon('reset'))
let expiry
function clear() {
  clearTimeout(expiry)
  breakdown.replaceChildren()
  price.textContent = 'Update the estimate to see the new price.'
}

async function update() {
  if (button.disabled) return
  clear()
  button.disabled = amount.readOnly = true
  form.setAttribute('aria-busy', 'true')
  price.textContent = 'Checking the ADA price with NEAR 1Click…'
  try {
    const response = await fetch('/session?amount=' + encodeURIComponent(amount.value.trim()), {
      headers:{'X-Kado-Client':'personal'}, cache:'no-store', redirect:'error', signal:AbortSignal.timeout(12000)
    })
    const result = await response.json()
    if (!response.ok) {
      price.textContent = result.message
      return
    }
    const {terms:t, quote} = result
    breakdown.innerHTML = line('Issuance fee', cash(t.issue)) + line('First top-up', cash(t.gross)) +
      line('Total cost', cash(t.deposit)) + line('Card balance after fees', cash(t.net))
    if (!quote) {
      price.textContent = result.error === 'untrusted_quote'
        ? 'NEAR 1Click price could not be verified. Only sample fees are shown.'
        : 'NEAR 1Click is unavailable. Only sample fees are shown.'
      return
    }
    const remaining = Date.parse(quote.expiresAt) - Date.now()
    const expired = () => { price.textContent = 'Estimate expired. Update it for a current ADA price.' }
    if (!(remaining > 0)) return expired()
    price.textContent = 'NEAR 1Click estimates up to ' + quote.maxAda + ' ADA for ' + quote.output +
      ' USDT on Polygon. Network fees excluded. Valid until ' +
      new Date(quote.expiresAt).toLocaleTimeString('en-US') + '.'
    expiry = setTimeout(expired, remaining)
  } catch {
    price.textContent = 'Unable to reach the price preview. Check the local server and try again.'
  } finally {
    button.disabled = amount.readOnly = false
    form.setAttribute('aria-busy', 'false')
  }
}
amount.addEventListener('input', clear)
form.addEventListener('submit', event => { event.preventDefault(); update() })
update()
