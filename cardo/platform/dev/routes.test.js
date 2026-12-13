import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readRoute, accountFor, screenHash } from '../web/routes.js'
import { screens } from '../../landing/a-sala-oscura/src/tour.js'

const personal={kind:'personal',id:'p'}
const team={kind:'company',id:'t'}
const second={kind:'company',id:'s'}
const spaces=[personal,team,second]

test('an explicit account link overrides a different saved workspace',()=>{
  assert.equal(accountFor(spaces,team.id,readRoute('#personal')),personal)
  assert.equal(accountFor(spaces,personal.id,readRoute('#business')),team)
  assert.equal(accountFor(spaces,second.id,readRoute('#business/people')),second)
  assert.equal(accountFor(spaces,second.id,null),second)
  assert.equal(accountFor([personal],team.id,readRoute('#business')),personal)
})

test('every personal and business screen has a stable link without account data',()=>{
  for(const [area,pages] of Object.entries(screens)) {
    const kind=area==='business'?'company':'personal'
    for(const page of pages) {
      const hash=screenHash(kind,page)
      assert.equal(hash,'#'+area+'/'+page.toLowerCase())
      assert.deepEqual(readRoute(hash),{kind,page})
    }
  }
  for(const other of ['','#card','#team','#business/id/people','#personal?actor=x','#business/%2Fx']) {
    assert.equal(readRoute(other),null)
  }
})
