// The landing and the welcome screen share the same one-shot valley scene.
(() => {
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  const unit = n => Math.min(1, Math.max(0, n))
  const smooth = t => t * t * (3 - 2 * t)
  const launchAt = 3.38
  const duration = 4.94
  let visited = false

  // Create the halftone fade once, so the grain stays still as the letters lift.
  function typeMask() {
    const tile = document.createElement('canvas')
    tile.width = 16
    tile.height = 256
    const ink = tile.getContext('2d')
    if (!ink) return ''
    const bayer = [0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5]
    for (let i = 0; i < tile.height; i += 4) {
      const cover = unit((.96 - i / tile.height) / .48)
      for (let j = 0; j < tile.width; j += 4) {
        if (bayer[i % 16 + j / 4] >= cover * 16) continue
        const s = cover < .2 ? 2 : cover < .52 ? 3 : 4
        ink.fillRect(j,i,s,s)
      }
    }
    return 'url(' + tile.toDataURL() + ')'
  }

  // Near pollen crosses the frame faster than distant dust. A last gust
  // lifts off the flower bank as the card appears.
  function pollen(w, h) {
    const sheet = document.createElement('canvas')
    sheet.className = 'pollen'
    sheet.setAttribute('aria-hidden', 'true')
    const resolution = Math.min(1.5, window.devicePixelRatio || 1, Math.sqrt(1600000 / (w * h)))
    sheet.width = Math.ceil(w * resolution)
    sheet.height = Math.ceil(h * resolution)
    const ctx = sheet.getContext('2d')
    if (!ctx) return
    ctx.scale(resolution, resolution)

    const random = Math.random
    const dust = Array.from({length:Math.min(920, Math.ceil(w * h / 1050))}, (_, i) => ({
      x:random() * w, y:random() * h, depth:[.5, .85, 1.4][i % 3],
      size:.46 + random(), phase:random() * Math.PI * 2
    }))
    const seeds = Array.from({length:Math.min(390, Math.ceil(w * .47))}, () => ({
      delay:random() * .48, phase:random() * Math.PI * 2,
      x:random() - .5, vx:random() * 1.25 - .62, vy:.16 + random() * .65, size:.52 + random() * 1.3
    }))
    function fleck(x,y,r,light) {
      ctx.globalAlpha = light
      ctx.fillStyle = r > .85 ? '#ffdc9e' : '#eaf6ff'
      ctx.fillRect(Math.round(x),Math.round(y),r * 2,r * 2)
    }
    function draw(time,rise,pose) {
      ctx.clearRect(0,0,w,h)
      const edge = h * (1 - time / .84)
      if (edge > -85) {
        ctx.globalAlpha = 1
        ctx.fillStyle = '#163f51'
        if (edge > 0) ctx.fillRect(0,0,w,edge)
        for (let i = 0; i < 80; i += 4) {
          for (let x = 0; x < w; x += 4) {
            if ((x * 17 + i * 23 + (x ^ i)) % 83 > i) ctx.fillRect(x,edge + i,4,4)
          }
        }
      }
      const strength = unit(time * 3) * unit((duration - time) / 1.18) * (.82 - .46 * rise)
      for (const p of dust) {
        const breeze = Math.sin(p.phase + time * 1.8)
        const x = (p.x + (time * 17 + breeze * 9) * p.depth + w) % w
        const y = (p.y + (rise * h * .54 - time * 23) * p.depth + h) % h
        fleck(x,y,p.size * p.depth,strength * (.68 + .32 * breeze))
      }
      if (time < launchAt) return
      for (const p of seeds) {
        const age = time - launchAt - p.delay
        if (age < 0 || age > 1.06) continue
        const x = pose.x + pose.width * (p.x + age * p.vx)
        const y = pose.bank + pose.width * (.025 * Math.sin(p.phase) - age * (p.vy - .4 * age))
        fleck(x,y,p.size,.93 * unit(age * 7) * (1 - age / 1.06))
      }
    }
    return { sheet, draw }
  }

  // Measure the boundary between bright grass and dark flowers just once
  // per crop. These are coordinates for clipping the moving card. The
  // illustration itself stays untouched.
  function flowerLine(photo) {
    const w = photo.naturalWidth, h = photo.naturalHeight
    const strip = document.createElement('canvas')
    const y0 = Math.floor(h * .77)
    strip.width = w
    strip.height = Math.floor(h * .14)
    const ctx = strip.getContext('2d')
    if (!ctx) return
    ctx.drawImage(photo,0,-y0)
    const pixels = ctx.getImageData(0,0,w,strip.height).data
    // Trace shaded foliage, violet petals and the ochre stems near the base.
    const rim = []
    for (let x = 0; x < w; x++) {
      let y = 0, shade = 0
      for (; y < strip.height; y++) {
        const p = (y * w + x) * 4
        const r = pixels[p], g = pixels[p+1], b = pixels[p+2]
        const stem = y0 + y > h * .852 && r < 198 && g < 162 && b < 128
        shade = stem || (r < 124 && g < 138) || (b > g && g < 176) ? shade + 1 : Math.max(0,shade - 1)
        if (shade >= 7) break
      }
      rim.push(y0 + y - 6)
    }
    // Keep the fine tips but reject isolated patches of shade on the hillside.
    const sample = rim.slice()
    for (let i = 11; i < w - 11; i++) {
      const mid = sample.slice(i - 11,i + 12).sort((a,b) => a - b)[11]
      rim[i] = Math.max(mid - 6,Math.min(mid + 6,sample[i]))
    }
    for (let i = 1; i < w; i++) rim[i] = Math.min(rim[i],rim[i-1] + 2)
    for (let i = w - 2; i >= 0; i--) rim[i] = Math.min(rim[i],rim[i+1] + 2)
    return rim
  }

  function cardFlight(hero,view) {
    const dock = hero.nextElementSibling.querySelector('.card-mount')
    const card = dock.querySelector('cardo-card')
    const photo = view.querySelector('img')
    const picture = view.querySelector('picture')
    const [portrait,tablet] = picture.querySelectorAll('source')
    // Match the browser's picture selection. The bank is measured as a
    // fraction of each illustration, the card relative to the visible frame.
    const crops = [
      { source:portrait, query:matchMedia(portrait.media), bank:.825, width:.67, type:.88, limit:1.15 },
      { source:tablet, query:matchMedia(tablet.media), bank:.842, width:.49, type:1.21, limit:1.08 },
      { source:photo, bank:.857, width:.36, type:1.62, limit:1.02 }
    ]
    let pose, edge, measuredSrc
    function measure() {
      const scene = hero.getBoundingClientRect()
      const art = view.getBoundingClientRect()
      const slot = dock.getBoundingClientRect()
      const left = slot.left - scene.left, top = slot.top - scene.top
      const endX = left + slot.width / 2, endY = top + slot.height / 2
      const crop = crops.find(c => !c.query || c.query.matches)
      const wide = crop.source === photo
      view.style.setProperty('--type-height',Math.min(crop.limit,art.height / art.width * crop.type))
      const width = Math.min(560,slot.width * 1.25,art.width * crop.width,art.height * (wide ? .55 : .57))
      const offset = art.top - scene.top
      const bank = offset + art.height * crop.bank
      const x = art.width / 2
      let lip = bank
      if (photo.complete && photo.naturalWidth && measuredSrc !== photo.currentSrc) {
        measuredSrc = photo.currentSrc
        edge = flowerLine(photo)
      }
      const points = []
      if (edge && photo.currentSrc === new URL(wide ? photo.src : crop.source.srcset, document.baseURI).href) {
        const sx = picture.offsetWidth / edge.length, sy = art.height / photo.naturalHeight
        const first = Math.max(0,Math.floor(edge.length / 2 - width * .62 / sx))
        for (let i = first; i < edge.length - first; i += 2) {
          const px = x + (i - edge.length / 2) * sx, py = offset + edge[i] * sy
          if (Math.abs(px - x) < width * .54) lip = Math.min(lip,py)
          points.push((px - left).toFixed(1) + 'px ' + (py - top).toFixed(1) + 'px')
        }
      }
      const limit = (bank - top).toFixed(1) + 'px'
      const line = points.length ? points.join(',') : '-100vw ' + limit + ',100vw ' + limit
      dock.style.setProperty('--bank','polygon(-200vw -300vh,' + line + ',200vw -300vh)')
      const clearY = lip - width * .434
      const height = Math.min(scene.height,window.innerHeight)
      const clearAt = Math.max(height * .14,clearY - height * .42)
      pose = {
        width, height:scene.height, bank, x, y:bank - width * .138,
        fadeAt:wide && art.width >= 960 ? .5 : .09,
        clearY, clearAt, endX, endY, scale:width / slot.width,
        distance:endY - height * .51, rest:height * .51
      }
      return pose
    }
    function place(x,y,scale) {
      const dx = x - pose.endX, dy = y - pose.endY
      card.style.transform = `translate3d(${dx}px,${dy}px,0) scale(${scale})`
    }
    function scroll() {
      const distance = Math.max(0,window.scrollY)
      // Fade the caption before the card crosses it.
      const fade = motion.matches ? 0 : smooth(unit((distance / pose.height - pose.fadeAt) / .2))
      if (pose.fade !== fade) {
        pose.fade = fade
        hero.style.setProperty('--caption-opacity',1 - fade)
        hero.style.setProperty('--caption-state',fade === 1 ? 'hidden' : 'visible')
      }
      if (motion.matches || distance >= pose.distance) {
        dock.classList.remove('behind')
        card.style.removeProperty('transform')
        card.style.removeProperty('--glide')
        return
      }
      // Switch depth only when both bottom corners clear the flowers. On
      // the way back the same point restores the mask before it can be seen.
      const reveal = unit(distance / pose.clearAt)
      const down = unit((distance - pose.clearAt) / (pose.distance - pose.clearAt))
      const glide = Math.sin(Math.PI * (reveal + down) * .5)
      dock.classList.toggle('behind',reveal < 1)
      card.style.setProperty('--shade',(.26 * (1 - reveal)).toFixed(3))
      card.style.setProperty('--glide',glide.toFixed(4))
      const y = reveal < 1 ? pose.y + (pose.clearY - pose.y) * smooth(reveal)
        : distance + pose.clearY - pose.clearAt + (pose.rest - pose.clearY + pose.clearAt) * smooth(down)
      const slide = smooth(unit((down - .13) * 1.36))
      place(pose.x + (pose.endX - pose.x) * slide,y,pose.scale + (1 - pose.scale) * smooth(down))
    }
    function launch(progress) {
      const {width,x,y,scale} = pose
      const depth = (1 - progress) ** 3
      dock.classList.add('behind')
      card.style.setProperty('--launch',depth)
      place(x - width * .075 * depth,y + width * .38 * depth,scale * (1 - depth * .74))
    }
    function settle() {
      card.style.removeProperty('--launch')
      scroll()
    }
    return { measure, scroll, launch, settle }
  }

  class CardoAscent extends HTMLElement {
    connectedCallback() {
      const hero = this.parentElement
      const photo = this.querySelector('img')
      const flight = cardFlight(hero,this)
      const events = new AbortController()
      const on = (target, event, fn) => target.addEventListener(event, fn, {signal:events.signal})
      this.style.setProperty('--type-dots',typeMask())
      let pose = flight.measure()
      let frame, wind, timeout
      const finish = () => {
        clearTimeout(timeout)
        cancelAnimationFrame(frame)
        wind?.sheet.remove()
        wind = null
        this.style.removeProperty('--camera')
        hero.classList.remove('playing','preparing','revealing','emerging')
        flight.settle()
      }
      const playing = () => hero.classList.contains('playing')
      const skip = () => { if (playing()) finish() }
      const play = () => {
        const w = this.clientWidth, h = pose.height
        const lift = this.clientHeight * .32
        const pan = w * .135
        wind = pollen(w,h)
        if (wind) hero.append(wind.sheet)
        hero.classList.remove('preparing')
        const began = performance.now()
        const advance = now => {
          const t = Math.max(0,(now - began) / 1000)
          if (t >= duration) return finish()
          const rise = smooth(unit((t - .14) / 3.15))
          const left = 1 - rise
          const scale = 1 + 1.64 * left
          this.style.setProperty('--camera', `translate3d(${-pan * left}px,${-lift * left}px,0) scale(${scale})`)
          if (t >= 2.7) hero.classList.add('revealing')
          if (t >= launchAt) {
            hero.classList.add('emerging')
            flight.launch(unit((t - launchAt) / 1.42))
          }
          wind?.draw(t,rise,pose)
          frame = requestAnimationFrame(advance)
        }
        advance(began)
      }
      const auto = !visited && !location.hash && !window.scrollY && !motion.matches && !navigator.connection?.saveData
      visited = true
      if (auto) {
        hero.classList.add('playing','preparing')
        timeout = setTimeout(finish, 1100)
      } else flight.scroll()

      const reflow = () => {
        pose = flight.measure()
        if (!playing()) flight.scroll()
      }
      on(hero,'click',skip)
      on(hero.nextElementSibling,'focusin',skip)
      on(window,'keydown',e => { if (e.key === 'Escape' || e.key === 'Tab') skip() })
      on(window,'scroll',() => {
        if (playing() && window.scrollY > 8) finish()
        else if (!playing()) flight.scroll()
      })
      on(window,'resize',() => { skip(); reflow() })
      on(motion,'change',() => { skip(); reflow() })
      const observer = new ResizeObserver(reflow)
      observer.observe(hero)
      observer.observe(this)
      on(photo,'load',reflow)
      observer.observe(hero.nextElementSibling)
      this.dispose = () => {
        events.abort()
        observer.disconnect()
        clearTimeout(timeout)
        cancelAnimationFrame(frame)
        wind?.sheet.remove()
      }
      photo.decode().then(() => {
        if (events.signal.aborted) return
        clearTimeout(timeout)
        reflow()
        if (playing()) play()
      }).catch(skip)
    }
    disconnectedCallback() { this.dispose() }
  }
  customElements.define('cardo-ascent',CardoAscent)
})()
