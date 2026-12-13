import { randomUUID } from 'node:crypto'
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse,
  verifyRegistrationResponse } from '@simplewebauthn/server'
import { allowed, check, label, Problem } from './errors.js'
import { hash, token } from './db.js'
import { insertPerson } from './people.js'
import { provisionTestFunds } from './simulator.js'

export async function openSession(db, person, previous) {
  const secret = token()
  await db.transaction({}, async tx => {
    await tx.run('DELETE FROM sessions WHERE digest=$1 OR expires<now()',[hash(previous || '')])
    await tx.run("INSERT INTO sessions VALUES($1,$2,now()+interval '8 hours')",[hash(secret),person])
  })
  return secret
}

export async function session(db, cookie) {
  const record = cookie && await db.transaction({}, tx => tx.one(
    'SELECT person FROM sessions WHERE digest=$1 AND expires>now()',[hash(cookie)]))
  check(record,'sign_in','Sign in again.',401)
  return record.person
}

export async function logout(db, cookie, all) {
  const id = await session(db, cookie)
  await db.transaction({}, tx => all
    ? tx.run('DELETE FROM sessions WHERE person=$1',[id])
    : tx.run('DELETE FROM sessions WHERE digest=$1',[hash(cookie)]))
}

export async function changeTester(db, cookie, target) {
  const actor = await session(db, cookie)
  const permitted = await db.transaction({}, tx => tx.one(
    'SELECT id FROM people WHERE id=$1 AND family=(SELECT family FROM people WHERE id=$2)', [target,actor]))
  allowed(permitted)
  return openSession(db,target,cookie)
}

export async function startPasskey(db, origin, { mode, name }) {
  check(['register','login'].includes(mode),'bad_ceremony',undefined,422)
  const nonce = token()
  const rpID = new URL(origin).hostname
  const registering = mode === 'register'
  const identity = registering ? { id:randomUUID(), name:label(name,48) } : {}
  const options = registering
    ? await generateRegistrationOptions({ rpID, rpName:'Cardo local', userName:identity.name + ' · ' + identity.id.slice(0,6),
      userID:Buffer.from(identity.id), userDisplayName:identity.name, attestationType:'none',
      authenticatorSelection:{ residentKey:'required', userVerification:'required' } })
    : await generateAuthenticationOptions({ rpID, userVerification:'required' })
  await db.transaction({}, async tx => {
    await tx.run('DELETE FROM challenges WHERE expires<=now()')
    await tx.run("INSERT INTO challenges VALUES ($1,$2,$3,$4,now()+interval '2 minutes')",
      [hash(nonce),mode,options.challenge,identity])
  })
  return { nonce, options }
}

export async function displayOptions(tx,origin) {
  const account=await tx.one('SELECT family FROM people WHERE id=$1',[tx.actor])
  if(account.family) return null // Synthetic trial users have no passkeys.
  const allowCredentials=await tx.run('SELECT id,transports FROM passkeys WHERE person=$1',[tx.actor])
  check(allowCredentials.length,'passkey_required','A registered passkey is required.',403)
  return generateAuthenticationOptions({rpID:new URL(origin).hostname,allowCredentials,
    timeout:30000,userVerification:'required'})
}

export async function verifyHolder(tx,origin,challenge,response,expectedActor) {
  check(typeof response?.id==='string' && typeof response?.response==='object','invalid_passkey',
    'Confirm with your own passkey.',403)
  const key=await tx.one('SELECT * FROM passkeys WHERE id=$1 FOR UPDATE',[response.id])
  allowed(key && (!expectedActor || key.person===expectedActor) &&
    response.response?.userHandle===Buffer.from(key.person).toString('base64url'))
  const result=await verifyAuthenticationResponse({response,expectedChallenge:challenge,expectedOrigin:origin,
    expectedRPID:new URL(origin).hostname,requireUserVerification:true,credential:{
      id:key.id,publicKey:new Uint8Array(key.key_bytes),counter:Number(key.counter),transports:key.transports
    }}).catch(()=>null)
  allowed(result?.verified && result.authenticationInfo.userVerified)
  await tx.run('UPDATE passkeys SET counter=$1 WHERE id=$2',[result.authenticationInfo.newCounter,key.id])
  return key.person
}

export async function finishPasskey(db, origin, nonce, cookie, response) {
  const pending = await db.transaction({}, tx => tx.one(
    'DELETE FROM challenges WHERE digest=$1 AND expires>now() RETURNING *',[hash(nonce || '')]))
  check(pending && ['register','login'].includes(pending.ceremony),'challenge_expired','Start sign-in again.',401)
  const verify = { response, expectedChallenge:pending.challenge, expectedOrigin:origin,
    expectedRPID:new URL(origin).hostname, requireUserVerification:true }
  const actor = await db.transaction({}, async tx => {
    if (pending.ceremony === 'register') {
      const proof = await verifyRegistrationResponse(verify)
      allowed(proof.verified && proof.registrationInfo.userVerified)
      const { id, publicKey, counter, transports } = proof.registrationInfo.credential
      const profile = await insertPerson(tx,pending.identity.name,null,pending.identity.id)
      await provisionTestFunds({ ...tx,workspace:profile.personal })
      await tx.run('INSERT INTO passkeys(id,person,key_bytes,counter,transports) VALUES($1,$2,$3,$4,$5)',
        [id,profile.id,Buffer.from(publicKey),counter,transports || []])
      return profile.id
    }
    return verifyHolder(tx,origin,pending.challenge,response)
  }).catch(error => {
    if(error.code && !(error instanceof Problem)) throw error
    throw new Problem(401,'invalid_passkey','The passkey was not accepted.')
  })
  return openSession(db,actor,cookie)
}
