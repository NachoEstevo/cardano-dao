import {createServer} from 'node:http'
import {timingSafeEqual} from 'node:crypto'
import {check,Problem} from '../errors.js'
import {json,reply,limitCalls} from '../http-shared.js'

function matches(header,value){
  const a=Buffer.from(header??''),b=Buffer.from(value)
  return a.length===b.length && timingSafeEqual(a,b)
}

export function privateServer({token,owner,execute,revision,customer,accepting}){
  if(![token,owner].every(s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s)))throw Error('Invalid private service configuration')
  const limit=limitCalls()
  return createServer({requestTimeout:20000,headersTimeout:10000},async(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    try{
      if(req.method==='GET' && req.url==='/health')return reply(res,{status:'ok',revision})
      check(matches(req.headers.authorization,'Bearer '+token) && matches(req.headers['x-owner-hash'],owner),
        'access','Access denied.',403)
      if(req.method==='GET' && req.url==='/capacity')
        return reply(res,{accepting:!!customer&&accepting?.()===true})
      const path=/^\/(customer\/)?(view|details|issue|load|prepare|seal|reset)$/.exec(req.url)
      check(path && req.method==='POST','missing','Unavailable.',404)
      const [,external,action]=path,subject=req.headers['x-cardo-subject']
      check(external?customer && typeof subject==='string' && /^[a-f0-9]{64}$/.test(subject) && subject!==owner:
        subject===undefined,'access','Access denied.',403)
      const group=external?'customer':'operator'
      limit(group,30)
      if(action!=='view')limit(group+'/'+action,5)
      const body=await json(req,action==='prepare'?1048576:action==='seal'?65536:4096)
      const result=external?await customer(subject,action,body):await execute(action,body)
      if(action==='details'){
        check(typeof result?.ciphertext==='string'&&/^[A-Za-z0-9+/]{512}$/.test(result.ciphertext),'card_unavailable')
        return reply(res,{ciphertext:result.ciphertext})
      }
      console.log('Private checkout',action,result.phase,result.revision)
      reply(res,result)
    }catch(error){
      const known=error instanceof Problem
      const code=known?error.code:'internal'
      console.error('Private checkout failed',/^[a-z_]{1,45}$/.test(code)?code:'unknown')
      reply(res,{code,message:known?error.message:'Check your current order before continuing.'},known?error.status:503)
    }
  })
}
