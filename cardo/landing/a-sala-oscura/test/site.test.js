import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { screens } from '../src/tour.js'

const root = fileURLToPath(new URL('../dist/', import.meta.url))
const at = path => readFileSync(join(root, path), 'utf8')
const files = readdirSync(root, { recursive: true })
  .filter(path => statSync(join(root, path)).isFile())

test('all twelve sample screens ship in desktop and mobile sizes', () => {
  assert.equal(screens.personal.length, 4)
  assert.equal(screens.business.length, 8)
  for (const [area, pages] of Object.entries(screens)) {
    for (const page of pages) {
      for (const suffix of ['', '-mobile']) {
        const path = join(root, 'screens', area + '-' + page.toLowerCase() + suffix + '.jpg')
        assert.equal(readFileSync(path).readUInt16BE(0), 0xffd8, path)
      }
    }
  }
})

test('the public build resolves every asset from a repository subdirectory', () => {
  const base = new URL('https://example.org/cardano-dao/')
  const paths = new Set(files.map(file => file.split(sep).join('/')))
  assert(paths.has('index.html'))
  const check = (file, asset) => {
    if (asset.startsWith('data:') || asset.startsWith('#')) return
    const url = new URL(asset, new URL(file.split(sep).join('/'), base))
    assert(url.href.startsWith(base.href), file + ' escapes the site directory with ' + asset)
    const target = decodeURIComponent(url.pathname.slice(base.pathname.length))
    assert(paths.has(target), file + ' points to a missing file ' + target)
  }
  for (const file of files.filter(f => /\.(html|css|js)$/.test(f))) {
    const text = at(file)
    assert.doesNotMatch(text, /localhost|127\.0\.0\.1|KADO_APP_PORT|CARDO_PREVIEW/i, file)
    if (file.endsWith('.html')) {
      for (const [, asset] of text.matchAll(/<(?:img|source|script|link)\b[^>]*?\s(?:src|href|srcset)="([^"]+)"/g)) {
        for (const url of asset.split(',')) check(file, url.trim().split(/\s+/)[0])
      }
    }
    if (file.endsWith('.css')) {
      for (const [, asset] of text.matchAll(/url\(["']?([^"')]+)["']?\)/g)) check(file, asset)
    }
  }
})
