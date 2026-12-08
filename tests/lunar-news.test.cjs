'use strict'
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path')
const {createHash}=require('node:crypto')
const {diff,createPackNews}=require('../app/lunar/pack-news.cjs')
const {createAnnouncementClient,validate}=require('../app/lunar/announcements.cjs')
const hash=v=>createHash('sha256').update(v).digest('hex')
async function fixture(t){
 const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'floas-news-')))
 t.after(()=>fs.rm(dir,{recursive:true,force:true}))
 return dir
}
test('changelog groups mod, texture and config changes with paths',()=>{
 const changed=diff([{path:'mods/A.jar',sha256:hash('a')},{path:'mods/B.jar',sha256:hash('b')},{path:'resourcepacks/Lux.zip',sha256:hash('r')}],
 [{path:'mods/B.jar',sha256:hash('b2')},{path:'mods/C.jar',sha256:hash('c')},{path:'resourcepacks/Lux.zip',sha256:hash('r')},{path:'config/graphics.toml',sha256:hash('g')}])
 assert.equal(changed.total,4)
 assert.equal(changed.counts.mods.added,1)
 assert.equal(changed.counts.mods.removed,1)
 assert.equal(changed.counts.mods.updated,1)
 assert.equal(changed.counts.configs.added,1)
 assert.equal(changed.items.find(x=>x.path==='mods/A.jar').action,'removed')
})
test('changelog persists one entry per release after successful installation and read state',async t=>{
 const dir=await fixture(t),service=createPackNews(dir)
 const a=await service.record({previousVersion:'1.0.6',version:'1.0.7',
  before:[{path:'mods/Touch.jar',sha256:hash('t')}],after:[],source:'channel'})
 assert.equal(a.changes.items[0].action,'removed')
 assert.equal((await service.read()).notifications[0].unread,true)
 await service.markRead([a.id])
 assert.equal((await createPackNews(dir).read()).notifications[0].unread,false)
 assert.equal(await service.record({previousVersion:'1.0.6',version:'1.0.7',before:[],after:[],source:'channel'}),null)
})
test('announcements keep old messages, expire banner and keep read choices',async t=>{
 const dir=await fixture(t)
 const rows=[{id:'01234567-89ab-cdef-0123-456789abcdef',title:'Servidor',content:'Manutenção amanhã',author:'staff',createdAt:'2026-12-08T10:00:00.000Z',bannerUntil:'2026-12-08T12:00:00.000Z'}]
 const fetchImpl=async()=>({ok:true,headers:{get:()=>null},text:async()=>JSON.stringify({format:1,announcements:rows})})
 const now=()=>Date.parse('2026-12-08T13:00:00Z')
 const service=createAnnouncementClient(dir,{fetchImpl,now})
 assert.equal((await service.refresh()).announcements[0].bannerActive,false)
 assert.equal((await service.get()).announcements[0].unread,true)
 await service.markRead([rows[0].id])
 assert.equal((await createAnnouncementClient(dir,{fetchImpl,now}).get()).announcements[0].unread,false)
 assert.equal(validate({format:1,announcements:rows}).length,1)
})

test('staff colors are validated, cached and refreshed without stale overwrites',async t=>{
 const dir=await fixture(t),id='01234567-89ab-cdef-0123-456789abcdef'
 const row={id,title:'Servidor',content:'Bem-vindos',author:'Equipe',createdAt:'2026-12-08T10:00:00Z',bannerUntil:'2026-12-09T10:00:00Z'}
 let color='#e99494'
 const fetchImpl=async()=>({ok:true,headers:{get:()=>null},text:async()=>JSON.stringify({format:1,announcements:[{...row,color}]})})
 const service=createAnnouncementClient(dir,{fetchImpl})
 assert.equal((await service.refresh()).announcements[0].color,'#e99494')
 color='#85d8b5'
 assert.equal((await service.refresh()).announcements[0].color,'#85d8b5')
 assert.equal((await createAnnouncementClient(dir,{fetchImpl}).get()).announcements[0].color,'#85d8b5')
 assert.equal(validate({format:1,announcements:[{...row,color:'invalid'}]})[0].color,'#b9a0ef')
})
