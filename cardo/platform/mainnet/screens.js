import { screens } from '../../landing/a-sala-oscura/src/tour.js'

// Keep the public asset list identical at build and serve time.
export const screenFiles=Object.entries(screens).flatMap(([area,pages])=>
  pages.flatMap(page=>['','-mobile'].map(size=>'screens/'+area+'-'+page.toLowerCase()+size+'.jpg')))
