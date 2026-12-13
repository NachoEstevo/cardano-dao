// URLs identify a page, never a person, account ID, filter or transaction.
export function readRoute(hash) {
  const match=/^#(personal|business)(?:\/([a-z]+))?$/.exec(hash)
  if(!match) return null
  const page=match[2]
  return {
    kind:match[1]==='business'?'company':'personal',
    page:page? page[0].toUpperCase()+page.slice(1) : null
  }
}

export function screenHash(kind,view) {
  return (kind==='company'?'#business/':'#personal/')+view.toLowerCase()
}

export function accountFor(spaces,preferred,route) {
  return spaces.find(s=>s.id===preferred && (!route || route.kind===s.kind)) ??
    spaces.find(s=>s.kind===route?.kind) ?? spaces.find(s=>s.kind==='personal')
}
