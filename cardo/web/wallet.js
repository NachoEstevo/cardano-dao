import { icon } from './icons.js';

const isHash = value => typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value);
const isHex = value => typeof value === 'string' && /^(?:[0-9a-f]{2})+$/i.test(value);
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const when = ms => new Date(ms).toLocaleString('en-US', {
  day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short'
});
const short = value => value.slice(0, 8) + '…' + value.slice(-6);
const storageKey = address => 'kado-preprod-v2:' + address;
const fundingKey = hash => 'kado-preprod-owner:' + hash;
const button = (action, label, style = 'primary') =>
  `<button class="btn ${style}" data-wallet="${action}">${label}</button>`;
const explorer = hash => `<a href="https://preprod.cexplorer.io/tx/${hash}" target="_blank" rel="noopener noreferrer" class="link">View on Cexplorer ${icon('up')}</a>`;

export function enableWallet(provider) {
  return provider.supportedExtensions?.some(e=>e.cip===142)
    ? provider.enable({extensions:[{cip:142}]}) : provider.enable();
}

export async function checkNetwork(api, expectedAddress) {
  if (await api.getNetworkId() !== 0) throw new Error('Switch your wallet to Cardano Preprod. Mainnet is unavailable.');
  const network = typeof api.cip142?.getNetworkMagic === 'function' ? api.cip142 : api;
  const hasMagic = typeof network.getNetworkMagic === 'function';
  if (hasMagic && await network.getNetworkMagic() !== 1) throw new Error('Set your wallet to Preprod. Preview and other test networks are unsupported.');
  const address = await api.getChangeAddress();
  if (!isHex(address) || address[1] !== '0' || ![58, 114].includes(address.length))
    throw new Error('Use a compatible Preprod payment address.');
  const addressHex = address.toLowerCase();
  if (expectedAddress && expectedAddress !== addressHex) throw new Error('Your account changed. Disconnect and reconnect your wallet.');
  return { addressHex, hasMagic };
}

export async function post(path, body) {
  const response = await fetch('/api/wallet/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    redirect: 'error', signal: AbortSignal.timeout(path==='checkout' ? 120000 : 60000)
  });
  if (response.status === 404) throw new Error('Start the server with npm run wallet to use your wallet.');
  const result = await response.json();
  if (!response.ok || result.error) throw new Error(result.error || 'Unable to process the transaction.');
  return result;
}

export function checkQuote(tx, action) {
  if (tx.action !== action || !isHash(tx.hash) || !isHex(tx.cbor) || tx.amount !== '3000000' ||
      !/^\d+$/.test(tx.fee) || !Number.isSafeInteger(Number(tx.fee)) || Number(tx.fee) <= 0 || Number(tx.fee) > 1e6 ||
      ![tx.start, tx.deadline].every(Number.isSafeInteger) ||
      tx.start >= tx.deadline || !tx.owner?.startsWith('addr_test1') ||
      (action === 'fund' && (tx.deadline - tx.start !== 600000 || tx.authEnd !== tx.start + 300000)))
    throw new Error('Unable to verify the reserve details. Prepare a new transaction.');
}

function saved(address) {
  try {
    const record = JSON.parse(localStorage.getItem(storageKey(address)));
    if (isHash(record?.funding) && isHash(record?.hash) && Number.isSafeInteger(record.deadline))
      return record;
  } catch { /* Recovery is also possible by entering the public transaction ID. */ }
  return null;
}

// A single outstanding wallet prompt survives navigation within the dashboard.
let account, quote, receipt, busy = '', error = '', manual = '', panel;
function remember(record, ownerAddressHex) {
  receipt = record;
  try {
    localStorage.setItem(storageKey(ownerAddressHex), JSON.stringify(record));
    localStorage.setItem(fundingKey(record.funding), ownerAddressHex);
  }
  catch { error = 'Unable to save the reference. Copy the funding transaction ID before leaving.'; }
}

// A change address can rotate after funding. A saved address is just a hint:
// only send it to the local builder if this wallet still identifies it as its own.
async function recoveryAddress(funding) {
  let original = account.recoveryChoice;
  if (!original) {
    try { original = localStorage.getItem(fundingKey(funding)); } catch { /* Manual lookup still works. */ }
  }
  if (!original || original === account.addressHex) return account.addressHex;
  if (!(await previousAddresses()).includes(original))
    throw new Error('Connect the account that funded this reserve. Your wallet does not recognize the original address.');
  return original;
}

async function previousAddresses() {
  const used = await account.api.getUsedAddresses?.() || [];
  return [...new Set(used.filter(address => isHex(address) && address[1] === '0' &&
    [58, 114].includes(address.length)).map(address => address.toLowerCase()))]
    .filter(address => address !== account.addressHex);
}

function recoveryOptions() {
  if (!account.previous) return '<button type="button" class="btn plain" data-wallet="addresses">Find previous addresses</button>';
  if (!account.previous.length) return '<small>This account has no other addresses.</small>';
  const choice = account.recoveryChoice;
  return `<fieldset><legend>Original reserve address</legend>
    <label class="wallet-check"><input type="radio" name="owner" value="" ${choice ? '' : 'checked'}>Use the saved or current address</label>
    ${account.previous.map(address => `<label class="wallet-check"><input type="radio" name="owner" value="${address}" ${choice === address ? 'checked' : ''}><code>${address}</code></label>`).join('')}
  </fieldset>`;
}

function connections() {
  return Object.values(window.cardano || {}).filter(p => typeof p?.enable === 'function');
}

function connectionView(wallets) {
  return `<h1>Try a reserve</h1>
    <p>Reserve <b>3 tADA</b> for ten minutes from preparation. You can reclaim the funds to your wallet after expiry. This demo does not charge automatically.</p>
    <div class="reserve-summary"><span>${icon('wallet')} 3 tADA</span><span>${icon('clock')} 10 minutes</span></div>
    ${wallets.length ? `<h2>Connect your wallet</h2><div class="wallet-actions">${wallets.map((p,i) =>
      button('connect:'+i, 'Connect ' + escape(p.name || 'wallet ' + (i+1)))).join('')}</div>` :
      `<h2>No wallet detected</h2><p>Open Cardo in a browser with a CIP-30 wallet extension and select Preprod.</p>
      <div class="wallet-actions">${button('refresh','Check again','secondary')}<button class="link" data-action="proof">View a previous demo ${icon('arrow')}</button></div>`}
    <small>Use a test wallet with at least 10 tADA in ADA-only outputs at the change address. Your simulated card balance stays the same.</small>`;
}

function connectedView() {
  const connected = `<div class="wallet-account"><b>${escape(account.name)}</b><code>${short(account.addressHex)}</code>
    ${button('disconnect','Disconnect','plain')}</div>`;
  if (quote) {
    const fund = quote.action === 'fund';
    const fee = (Number(quote.fee) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 6 });
    return connected + `<h1>${fund ? 'Review the reserve' : 'Review the reclaim transaction'}</h1>
      <div class="pair">Amount <b>3 tADA</b></div>
      <div class="pair">Network fee <b>${fee} tADA</b></div>
      <div class="pair">Reclaimable from <b>${when(quote.deadline)}</b></div>
      ${fund ? `<small>Sign by ${when(quote.authEnd)}. A separate output returns another 5 tADA to your address for collateral.</small>` :
        '<small>To reclaim funds, provide an output from your wallet for up to 5 tADA in collateral, plus the network fee.</small>'}
      <details><summary>Transaction details</summary>
        <small>Account holder</small><code>${escape(quote.owner)}</code>
        <small>Original address in hex</small><code>${escape(quote.ownerAddressHex)}</code>
        <small>Operator</small><code>${escape(quote.operator)}</code>
        <small>Verifier</small><code>${escape(quote.attestor)}</code>
        <small>Transaction ID</small><code>${quote.hash}</code>
        ${fund ? '' : '<small>Funding transaction ID</small><code>'+quote.funding+'</code>'}
      </details>
      ${fund ? `<p>${quote.editor ? '<b>Editor · Lithic Sandbox</b> · You authorize a simulated US$20 renewal within the first five minutes.' : 'Reserve and reclaim funds separately from Lithic payments.'} The operator and verifier can collect together before expiry. After that, you can reclaim any remaining funds.</p>` : ''}
      <p>Check the amount and fee in your wallet. Signing sends the transaction to Preprod.</p>
      ${account.hasMagic ? '' : '<label class="wallet-check"><input type="checkbox" id="preprod-confirm">I selected Preprod in my wallet.</label>'}
      <div class="wallet-actions">${button('sign','Sign and submit '+icon('arrow'))}${button('cancel','Cancel','secondary')}</div>`;
  }
  const last = receipt && `<div class="wallet-receipt">
    <b>${receipt.uncertain ? 'Submission unverified' : receipt.action === 'fund' ? 'Reserve submitted' : 'Reclaim transaction submitted'}</b>
    <small role="status">${escape(receipt.observation || (receipt.uncertain ? 'Check the transaction in the explorer before submitting again.' : 'Waiting for network confirmation.'))}</small>
    <small>Funding transaction ID · save it to reclaim your tADA</small><code>${receipt.funding}</code>
    ${receipt.hash !== receipt.funding ? '<small>Reclaim transaction ID</small><code>'+receipt.hash+'</code>' : ''}
    ${explorer(receipt.hash)}<small>Reclaim any remaining funds from ${when(receipt.deadline)}</small>
    ${button('status','Check reserve on Preprod','secondary')}
  </div>`;
  return connected + `<h1>Your test reserve</h1>
    <p>The contract reserves 3 tADA for ten minutes from preparation. Use at least 10 tADA for the reserve, collateral, and fees. Payments are manual.</p>
    ${last || ''}<div class="wallet-actions">${button('fund', receipt ? 'Prepare another reserve' : 'Prepare a 3 tADA reserve', receipt ? 'secondary' : 'primary')}</div>
    <details><summary>Try Editor with Lithic Sandbox</summary>
      <p>This demo uses the Cardo operator’s test wallet. A simulated US$20 renewal allows the operator to release 3 tADA in a separate test.</p>
      ${button('editor','Prepare with Editor permission','secondary')}</details>
    <form class="wallet-reclaim"><h2>Reclaim after expiry</h2>
    <small>Use the original account. If your address changed and this browser did not save it, look it up in your wallet. Cardo sends only the address you select to prepare the reclaim transaction.</small>
    <label class="price">Funding transaction ID<input name="funding" required autocomplete="off" spellcheck="false" maxlength="64" pattern="[a-fA-F0-9]{64}" placeholder="64 hex characters" value="${escape(manual || receipt?.funding || '')}"></label>
    ${recoveryOptions()}
    <button class="btn dark" type="submit">Prepare reclaim transaction</button></form>`;
}

function draw() {
  if (!panel?.isConnected) return;
  const wallets = connections();
  panel.innerHTML = `<div class="recognized">${icon('shield')} Cardano Preprod · Reserve V2</div>
    ${account ? connectedView() : connectionView(wallets)}
    <div class="wallet-notice" role="status"></div>`;
  panel.querySelector('.wallet-notice').textContent = busy || error;
  panel.querySelectorAll('input,button').forEach(node => { node.disabled = !!busy; });
  panel.onclick = event => {
    const action = event.target.closest('[data-wallet]')?.dataset.wallet;
    if (action === 'addresses') manual = panel.querySelector('[name=funding]').value.trim();
    if (action) return run(action, wallets);
  };
  panel.onsubmit = event => {
    event.preventDefault();
    manual = event.target.elements.funding.value.trim().toLowerCase();
    account.recoveryChoice = event.target.elements.owner?.value || '';
    return run('reclaim', wallets);
  };
}

async function run(action, wallets) {
  if (busy) return;
  const confirmed = panel.querySelector('#preprod-confirm')?.checked;
  error = '';
  busy = 'Preparing transaction…';
  try {
    if (action === 'refresh') return;
    if (action === 'cancel') { quote = null; return; }
    if (action === 'disconnect') { account = quote = receipt = null; manual = ''; return; }
    if (action.startsWith('connect:')) {
      const wallet = wallets[Number(action.split(':')[1])];
      busy = 'Approve the connection in your wallet.';
      draw();
      const api = await enableWallet(wallet);
      account = { api, name: wallet.name || 'Wallet', ...await checkNetwork(api) };
      receipt = saved(account.addressHex);
      return;
    }
    const { api, addressHex } = account;
    if (action === 'status' && receipt) {
      busy = 'Checking Preprod…';
      draw();
      const r = await post('status', { funding: receipt.funding });
      receipt.observation = ({
        PENDING: 'The indexer has not found the funding transaction yet.',
        STALE: 'The indexer is behind. Check again in a few seconds.',
        SPENT: 'The reserve has been spent. Check the destination in the explorer.',
        UNSPENT: 'The indexer found an unspent reserve. Funding confirmations: ' + r.depth + '.'
      })[r.state];
      return;
    }
    if (action === 'sign' && !account.hasMagic && !confirmed) throw new Error('Confirm Preprod before signing.');
    draw();
    const network = await checkNetwork(api, addressHex);
    if (account.hasMagic && !network.hasMagic) throw new Error('Unable to verify the network. Reconnect your wallet.');
    if (action === 'addresses') {
      account.previous = await previousAddresses();
      return;
    }
    const editor = action === 'editor';
    if (editor) action = 'fund';
    if (action === 'fund' || action === 'reclaim') {
      const funding = action === 'reclaim' ? manual : undefined;
      if (action === 'reclaim' && !isHash(funding)) throw new Error('The funding transaction ID must have 64 hex characters.');
      const ownerAddressHex = funding ? await recoveryAddress(funding) : addressHex;
      const tx = await post('prepare', { addressHex: ownerAddressHex, action, funding, editor: editor || undefined });
      if (Boolean(tx.editor) !== editor) throw new Error('The permission does not match your selection.');
      checkQuote(tx, action);
      quote = { ...tx, funding, ownerAddressHex };
      return;
    }
    if (action !== 'sign' || !quote) return;
    const { cbor, hash, deadline, ownerAddressHex } = quote;
    if (quote.action === 'fund' && Date.now() >= quote.authEnd) {
      quote = null;
      throw new Error('The prepared transaction expired. Prepare a new reserve.');
    }
    busy = 'Review the transaction in your wallet.';
    draw();
    const witness = await api.signTx(cbor, true);
    if (!isHex(witness)) throw new Error('The wallet did not return a valid signature.');
    const { signed } = await post('assemble', { cbor, witness, hash });
    if (!isHex(signed)) throw new Error('Unable to assemble the transaction.');
    await checkNetwork(api, addressHex);
    const record = { action: quote.action, funding: quote.funding || hash, hash, deadline };
    remember({ ...record, uncertain: true }, ownerAddressHex);
    quote = null;
    manual = '';
    busy = 'Submitting to Preprod…';
    draw();
    try {
      const result = await api.submitTx(signed);
      if (result.toLowerCase() !== hash.toLowerCase()) throw new Error();
      remember({ ...record, uncertain: false }, ownerAddressHex);
    } catch {
      error = 'Unable to verify submission. Look up the transaction ID before trying again.';
    }
  } catch (e) {
    error = e?.code === 2 && action === 'sign' ? 'Signature canceled. The transaction was not submitted.' :
      e?.code === -3 ? 'The wallet declined the request.' :
      e?.message || 'Unable to complete the transaction. Check your wallet and network.';
  } finally {
    busy = '';
    draw();
  }
}

export function renderWallet(root) {
  panel = root;
  draw();
}
