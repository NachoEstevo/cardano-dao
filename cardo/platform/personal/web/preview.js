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
    const response = await fetch('session?amount=' + encodeURIComponent(amount.value.trim()), {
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

async function inspect(input) {
  const res = await fetch('preprod',{
    method:input?'POST':'GET',
    headers:{'Content-Type':'application/json','X-Kado-Client':'personal'},
    body:input?JSON.stringify(input):undefined,
    redirect:'error', cache:'no-store', signal:AbortSignal.timeout(25000)
  })
  if (res.status === 429) throw Error('Too many checks. Wait a minute and try again.')
  if (!res.headers.get('content-type')?.includes('application/json')) {
    throw Error('The Preprod check is unavailable. Try again later.')
  }
  const result = await res.json()
  if (!res.ok) {
    if (result.code==='chain_unavailable') throw Error('Koios is unavailable. Try again later.')
    throw Error(result.message)
  }
  return result
}

async function network() {
  const info = await (await fetch('health')).json()
  document.querySelector('.logo').href = info.home
  if (!info.preprod) return
  document.querySelector('#preprod').hidden = false
  const tip = document.querySelector('#tip')
  const retry = document.querySelector('#retry-tip')
  async function readBlock() {
    if (retry.disabled) return
    retry.disabled = true
    tip.textContent = 'Checking the latest block…'
    try {
      const {block,time} = await inspect()
      tip.textContent = 'Koios · Block ' + block.toLocaleString('en-US') + ' at ' +
        new Date(time*1000).toISOString().slice(11,19) + ' UTC'
      retry.hidden = true
    } catch (error) {
      tip.textContent = error.name === 'TimeoutError' ? 'The Preprod check timed out.' :
        error.name === 'Error' ? error.message : 'Could not reach the Preprod preview.'
      retry.hidden = false
    } finally {
      retry.disabled = false
    }
  }
  retry.addEventListener('click', readBlock)
  readBlock()
  if (!info.wallet) {
    document.querySelector('#local-guide').hidden = false
    return
  }
  document.querySelector('#lace-preview').hidden = false
  const wallet = document.querySelector('#wallet')
  const fee = document.querySelector('#fee')
  wallet.addEventListener('click',async () => {
    wallet.disabled = true
    fee.textContent = 'Checking Preprod inputs…'
    try {
      if (!window.cardano?.lace) {
        fee.textContent = 'Open this page in a browser with Lace to check test funds.'
        return
      }
      let input
      try {
        const api = await window.cardano.lace.enable()
        const networkId = await api.getNetworkId()
        if (networkId!==0) {
          fee.textContent = 'Choose Preprod in Lace, then reconnect.'
          return
        }
        const owner = await api.getChangeAddress()
        const utxos = await api.getUtxos()
        if (networkId!==await api.getNetworkId() || owner!==await api.getChangeAddress()) throw Error()
        input = {op:'review',revision:0,networkId,owner,utxos}
      } catch {
        fee.textContent = 'Lace could not confirm the selected account. Reconnect and try again.'
        return
      }
      const result = await inspect(input)
      fee.textContent = 'Returning 2 tADA to this wallet would cost about ' +
        (result.fee/1000000).toFixed(6) + ' tADA. Nothing was sent.'
    } catch (error) {
      fee.textContent = error.message
    } finally {
      wallet.disabled = false
    }
  })
}
network().catch(()=>{ document.querySelector('#mode').textContent = 'Local server unavailable' })

// This read is independent of the quote and the Preprod provider.
const example = document.querySelector('#example')
const statement = document.querySelector('#statement')
example.addEventListener('toggle', async () => {
  if (!example.open) return
  statement.textContent = 'Checking the sample records…'
  try {
    const response = await fetch('example', {
      headers:{'X-Kado-Client':'personal'}, cache:'no-store', redirect:'error', signal:AbortSignal.timeout(5000)
    })
    if (!response.ok) throw Error()
    const r = await response.json()
    if (r.source !== 'fixture' || !r.historyMatched) throw Error()
    statement.innerHTML = line('Issuance', cash(r.issueCents)) + line('Gross top-up', cash(r.grossCents)) +
      line('Total test funds', cash(r.issueCents + r.grossCents)) +
      line('Card credit', cash(r.creditedCents)) + line('Test purchase', cash(-r.spentCents)) +
      line('Remaining', cash(r.remainingCents)) +
      '<p class="notice">The IDs, USD amounts, merchant and balance match. No issuer account was contacted.</p>'
  } catch {
    statement.textContent = 'Could not verify the sample statement.'
  }
})
