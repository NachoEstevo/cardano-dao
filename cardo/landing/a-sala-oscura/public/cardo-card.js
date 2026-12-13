// The face, machined edge and rear move as one solid in CSS perspective.
// Only the masked suffix is ever drawn, including when the card is tilted.
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
const clamp = value => Math.max(-1, Math.min(1, value))

// Brush fine horizontal striations into a single reusable transparent film.
// No images, runtime downloads or canvas redraws in the animation loop.
let grain
function brushedMetal() {
  if (grain) return grain
  grain = document.createElement('canvas')
  grain.width = 960
  grain.height = 606
  const ctx = grain.getContext('2d')
  if (!ctx) return grain
  const film = ctx.createImageData(grain.width, grain.height)
  let seed = 41, streak = 0
  const noise = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296 - .5)
  for (let i = 0; i < film.data.length; i += 4) {
    streak = streak * .965 + noise() * 6
    const value = streak + noise() * 16
    film.data[i] = film.data[i+1] = film.data[i+2] = value > 0 ? 255 : 0
    film.data[i+3] = Math.min(36, Math.abs(value) * 1.5)
  }
  ctx.putImageData(film, 0, 0)

  // Fine contour lines cut into the same brushed surface as the lettering.
  const ink = ctx.createLinearGradient(0, 0, 670, 0)
  ink.addColorStop(0, 'rgba(19,56,120,.21)')
  ink.addColorStop(.58, 'rgba(28,68,125,.13)')
  ink.addColorStop(1, 'rgba(29,61,122,0)')
  ctx.lineWidth = 1.4
  for (let i = 0; i < 47; i++) {
    const y = 160 + 7 * i
    ctx.beginPath()
    ctx.moveTo(-8, y)
    ctx.bezierCurveTo(146, y + 51, 282, 412 + 5 * i, 388 + i * 4, 190 + 7 * i)
    ctx.bezierCurveTo(458 + i * 4, 44 + 7 * i, 569 + i * 3, 128 + i * 4, 686, -110 + i * 6)
    ctx.strokeStyle = ink
    ctx.stroke()
  }
  return grain
}

class CardoCard extends HTMLElement {
  connectedCallback() {
    const tail = this.getAttribute('tail') ?? '4242'
    const lastFour = /^\d{4}$/.test(tail) ? tail : '••••'
    this.innerHTML = `<button type="button" class="cardo-stage">
      <span class="cardo-body" aria-hidden="true">
        <span class="cardo-back"></span><span class="cardo-edge"></span><span class="cardo-bevel"></span>
        <span class="cardo-face">
          <canvas width="960" height="606"></canvas>
          <svg class="cardo-network" viewBox="0 0 256 256" aria-hidden="true"><path fill="currentColor" d="M128,100.17a108.42,108.42,0,0,0-8-12.64V56a8,8,0,0,1,16,0V87.53A108.42,108.42,0,0,0,128,100.17ZM232.7,50.48C229,45.7,221.84,40,209,40c-16.85,0-38.46,11.28-57.81,30.16A140.07,140.07,0,0,0,136,87.53V180a8,8,0,0,1-16,0V87.53a140.07,140.07,0,0,0-15.15-17.37C85.49,51.28,63.88,40,47,40,34.16,40,27,45.7,23.3,50.48c-6.82,8.77-12.18,24.08-.21,71.2,6.05,23.83,19.51,33,30.63,36.42A44,44,0,0,0,128,205.27a44,44,0,0,0,74.28-47.17c11.12-3.4,24.57-12.59,30.63-36.42C239.63,95.24,244.85,66.1,232.7,50.48Z"/></svg>
          <span class="cardo-word">CARDO</span>
          <span class="cardo-digits"><span>••••</span> ${lastFour}</span>
        </span>
      </span>
    </button>`
    const stage = this.querySelector('button')
    stage.setAttribute('aria-description', 'Brushed titanium Cardo card with a blue butterfly.')
    const describe = () => {
      const active = this.hasAttribute('data-act')
      stage.disabled = reduced.matches && !active
      stage.setAttribute('aria-label', active ? 'Card ending ' + lastFour + ' · Open card options'
        : reduced.matches ? 'Brushed titanium Cardo card' : 'Tilt the Cardo card. Use the arrow keys to rotate.')
    }
    describe()
    this.querySelector('canvas').getContext('2d')?.drawImage(brushedMetal(), 0, 0)
    this.events = new AbortController()
    const on = (target, event, fn) => target.addEventListener(event, fn, {signal: this.events.signal})
    const body = this.querySelector('.cardo-body')
    let contact, dragged = false
    let x = 0, y = 0, lift = 0, goalX = 0, goalY = 0, goalLift = 0, last = 0
    const frame = now => {
      const dt = Math.min(64, now - last)
      last = now
      const ease = contact ? 1 : 1 - Math.exp(-dt / (goalLift ? 55 : 87))
      const advance = (value, goal) => Math.abs(value - goal) < .002 ? goal : value + (goal - value) * ease
      x = advance(x, goalX)
      y = advance(y, goalY)
      lift = advance(lift, goalLift)
      body.style.setProperty('--x', x.toFixed(4))
      body.style.setProperty('--y', y.toFixed(4))
      body.style.setProperty('--lift', lift.toFixed(4))
      this.frame = x === goalX && y === goalY && lift === goalLift ? 0 : requestAnimationFrame(frame)
    }
    const tilt = (a, b, elevation = 1) => {
      clearTimeout(this.release)
      if (reduced.matches) {
        cancelAnimationFrame(this.frame)
        this.frame = x = y = lift = goalX = goalY = goalLift = 0
        body.removeAttribute('style')
        return
      }
      goalX = clamp(a)
      goalY = clamp(b)
      goalLift = elevation
      if (!this.frame) {
        last = performance.now()
        this.frame = requestAnimationFrame(frame)
      }
    }
    const reset = () => tilt(0, 0, 0)
    const follow = event => {
      if (!event.isPrimary || reduced.matches) return
      // Measure the stationary hitbox so the tilted edges never cause feedback.
      const rect = stage.getBoundingClientRect()
      tilt(2 * (event.clientX - rect.left) / rect.width - 1, 2 * (event.clientY - rect.top) / rect.height - 1)
    }
    const release = () => { contact = null; reset() }
    on(stage, 'pointerenter', event => { if (event.pointerType !== 'touch') follow(event) })
    on(stage, 'pointerdown', event => {
      if (!event.isPrimary || event.button !== 0) return
      contact = event
      dragged = false
      stage.setPointerCapture(event.pointerId)
      follow(event)
    })
    on(stage, 'pointermove', event => {
      if (contact ? contact.pointerId !== event.pointerId : event.pointerType === 'touch') return
      if (contact && Math.hypot(event.clientX-contact.clientX, event.clientY-contact.clientY) > 8) dragged = true
      follow(event)
    })
    on(stage, 'pointerup', event => {
      if (event.pointerId !== contact?.pointerId) return
      contact = null
      if (event.pointerType !== 'mouse') reset()
    })
    on(stage, 'pointerleave', event => { if (event.isPrimary && !contact) reset() })
    for (const event of ['pointercancel', 'lostpointercapture']) {
      on(stage, event, e => { if (e.pointerId === contact?.pointerId) release() })
    }
    on(stage, 'blur', release)
    on(window, 'blur', release)
    on(stage, 'click', event => {
      if (dragged && event.detail) {
        dragged = false
        event.stopPropagation()
        return
      }
      if (!this.hasAttribute('data-act') && !reduced.matches) {
        tilt(x > 0 ? -.85 : .85, -.6)
        this.release = setTimeout(reset, 450)
      }
    })
    on(stage, 'keydown', event => {
      const steps = {ArrowLeft:[-.5,0], ArrowRight:[.5,0], ArrowDown:[0,.5], ArrowUp:[0,-.5]}
      if (event.key === 'Escape') return reset()
      if (!Object.hasOwn(steps, event.key) || reduced.matches) return
      event.preventDefault()
      const [dx,dy] = steps[event.key]
      tilt(goalX + dx, goalY + dy)
    })
    on(reduced, 'change', () => { describe(); release() })
  }

  disconnectedCallback() {
    this.events.abort()
    clearTimeout(this.release)
    cancelAnimationFrame(this.frame)
    this.frame = 0
  }
}

customElements.define('cardo-card', CardoCard)
