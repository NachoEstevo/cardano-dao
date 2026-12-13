export const offers = Object.freeze([
  { id:'cursor', name:'Cursor', priceCents:2000 },
  { id:'linear', name:'Linear', priceCents:1000 },
  { id:'dropbox', name:'Dropbox', priceCents:1200 }
].map(Object.freeze));

export function listedPrice(id,amount) {
  return offers.some(item=>item.id===id && item.priceCents===amount);
}
