import { crc32, deflateSync, inflateSync } from 'node:zlib'
import { allowed, check, found, label } from './errors.js'
import { hash, audit } from './db.js'
import { memberCan, notify } from './people.js'

const pngHeader = Buffer.from('89504e470d0a1a0a','hex')

function chunk(type, bytes) {
  const item = Buffer.alloc(bytes.length + 12)
  item.writeUInt32BE(bytes.length)
  item.write(type,4,'ascii')
  bytes.copy(item,8)
  item.writeUInt32BE(crc32(item.subarray(4,-4)),item.length-4)
  return item
}

// Local proof store accepts just normalized, non-interlaced RGB(A) PNGs.
// Strip metadata and trailing content. Production scanning is a separate gate.
export function cleanReceipt(bytes) {
  const valid = ok => check(ok,'bad_receipt','Choose a smaller PNG or JPEG receipt.',422)
  valid(Buffer.isBuffer(bytes) && bytes.length<=2_000_000 && bytes.subarray(0,8).equals(pngHeader))
  let header, done=false, offset=8
  const compressed=[]
  while (offset + 12 <= bytes.length && !done) {
    const size = bytes.readUInt32BE(offset)
    const end = offset+size+12
    valid(end<=bytes.length && crc32(bytes.subarray(offset+4,end-4))===bytes.readUInt32BE(end-4))
    const type=bytes.toString('latin1',offset+4,offset+8)
    const data=bytes.subarray(offset+8,end-4)
    if (type==='IHDR') {
      valid(offset===8 && size===13 && data[8]===8 && [2,6].includes(data[9]) &&
        data[10]===0 && data[11]===0 && data[12]===0)
      header=data
    } else if(type==='IDAT') {
      valid(header && compressed.length<512)
      compressed.push(data)
    } else if(type==='IEND') {
      valid(size===0)
      done=true
    } else valid(/^[a-z][A-Za-z]{3}$/.test(type) && header && type!=='acTL')
    offset=end
  }
  valid(done && header && offset===bytes.length && compressed.length)
  const width=header.readUInt32BE(), height=header.readUInt32BE(4)
  valid(width>0 && width<=1600 && height>0 && height<=1600)
  const stride=1+width*(header[9]===2 ? 3 : 4)
  let pixels
  try { pixels=inflateSync(Buffer.concat(compressed),{maxOutputLength:stride*height}) }
  catch { valid(false) }
  valid(pixels.length===stride*height)
  for(let i=0;i<pixels.length;i+=stride) valid(pixels[i]<=4)
  return Buffer.concat([pngHeader,chunk('IHDR',header),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))])
}

async function expense(tx,id) {
  return found(await tx.one(`SELECT c.holder,p.id FROM purchases p JOIN cards c ON p.card=c.id AND p.workspace=c.workspace
    WHERE p.id=$1 AND p.state='settled' AND p.kind='purchase'`,[id]))
}

export async function attach(tx, { purchase, note, image }) {
  const item=await expense(tx,purchase)
  allowed(item.holder===tx.actor)
  let receipt=null
  if (image) {
    check(typeof image==='string' && image.length<2700000,'receipt_size',undefined,413)
    receipt=cleanReceipt(Buffer.from(image,'base64'))
  }
  const record = await tx.one(`INSERT INTO evidence(workspace,purchase,author,note,attachment,digest)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(workspace,purchase) DO UPDATE SET
    note=excluded.note,attachment=excluded.attachment,digest=excluded.digest,
    reviewer=null,decision=null,status='submitted',created=now() WHERE evidence.status='changes' RETURNING purchase`,
    [tx.workspace,purchase,tx.actor,label(note,260),receipt,receipt ? hash(receipt) : null])
  check(record,'already_submitted','This expense is already submitted.')
  await notify(tx,tx.space.owner,purchase+'/evidence','Expense submitted')
  return { id:purchase }
}

export async function receipt(tx, purchase) {
  const item=await expense(tx,purchase)
  allowed(item.holder===tx.actor || memberCan(tx.member,'owner','finance'))
  const result=found(await tx.one('SELECT * FROM evidence WHERE purchase=$1',[purchase]))
  if (result.attachment) check(hash(result.attachment)===result.digest,'bad_digest')
  return { note:result.note, image:result.attachment?.toString('base64') ?? null,
    status:result.status,decision:result.decision }
}

export async function reviewExpense(tx, { purchase, status, decision }) {
  const item=await expense(tx,purchase)
  allowed(memberCan(tx.member,'owner','finance') && item.holder!==tx.actor)
  check(['changes','reviewed'].includes(status),'invalid_review',undefined,422)
  found(await tx.one(`UPDATE evidence SET status=$2,reviewer=$3,decision=$4
    WHERE purchase=$1 AND status='submitted' RETURNING purchase`,[purchase,status,tx.actor,label(decision,180)]))
  await audit(tx,'expense.'+status,purchase)
  await notify(tx,item.holder,`${purchase}/${status}/${Date.now()}`,'Expense review updated')
  return { id:purchase }
}
