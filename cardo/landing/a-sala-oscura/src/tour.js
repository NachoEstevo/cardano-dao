// Recorded screens are separate from the signed-in application.
export const screens = {
  personal: ['Cards', 'Funding', 'Transactions', 'Help'],
  business: ['Overview', 'Cards', 'People', 'Requests', 'Transactions', 'Treasury', 'Activity', 'Help']
}

export function initTour({ live = false } = {}) {
  const dialog = document.createElement('dialog')
  dialog.className = 'screen-tour'
  dialog.setAttribute('aria-labelledby', 'tour-title')
  dialog.innerHTML = `
    <div class="tour-head">
      <h2 id="tour-title">Cardo screens</h2>
      <form method="dialog"><button aria-label="Close screens">Close</button></form>
    </div>
    <div class="tour-pages">
      <button aria-label="Previous screen">←</button>
      <select aria-label="Choose a screen"></select>
      <button aria-label="Next screen">→</button>
    </div>
    <p>Recorded trial with sample data. <a href="https://github.com/NachoEstevo/cardano-dao#try-the-complete-card-flow">Run the interactive app</a></p>
    <picture><source media="(max-width: 660px)"><img alt=""></picture>`
  document.body.append(dialog)
  const select = dialog.querySelector('select')
  const image = dialog.querySelector('img')
  for (const [area, pages] of Object.entries(screens)) {
    const group = document.createElement('optgroup')
    group.label = area === 'personal' ? 'Personal' : 'Business'
    for (const name of pages) {
      group.append(new Option(group.label + ' · ' + name, area + '-' + name.toLowerCase()))
    }
    select.append(group)
  }
  function sync() {
    const slug = location.hash.slice('#screens/'.length)
    select.value = slug
    if (!location.hash.startsWith('#screens/') || select.selectedIndex < 0) {
      dialog.close()
      return
    }
    image.alt = select.selectedOptions[0].text + ' from the Cardo trial'
    if (live) {
      const link = dialog.querySelector('a')
      const personal = slug.startsWith('personal-')
      link.href = personal ? '/app#card' : '/app#teams'
      link.textContent = personal ? 'Open Cards' : 'Open Overview'
    }
    dialog.querySelector('source').srcset = './screens/' + slug + '-mobile.jpg'
    image.src = './screens/' + slug + '.jpg'
    if (!dialog.open) dialog.showModal()
    dialog.scrollTop = 0
  }
  function choose() {
    history.replaceState(history.state, '', '#screens/' + select.value)
    sync()
  }
  select.addEventListener('change', choose)
  dialog.querySelectorAll('.tour-pages button').forEach((button, i) => {
    button.addEventListener('click', () => {
      select.selectedIndex = (select.selectedIndex + (i ? 1 : -1) + select.length) % select.length
      choose()
    })
  })
  dialog.addEventListener('close', () => {
    if (location.hash.startsWith('#screens/')) history.replaceState(history.state, '', location.pathname + location.search)
  })
  for (const link of document.querySelectorAll('a[href^="#screens/"]')) link.setAttribute('aria-haspopup', 'dialog')
  window.addEventListener('hashchange', sync)
  sync()
}
