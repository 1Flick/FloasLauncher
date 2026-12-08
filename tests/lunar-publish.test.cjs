'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const {createHash} = require('node:crypto')
const {preparePublication} = require('../tools/preparar-hospedagem.cjs')
const {storedZip} = require('../tools/fixtures/stored-zip.cjs')
const {createPackService} = require('../app/lunar/pack-service.cjs')
const {ensureLunarInstance} = require('../app/lunar/instance.cjs')
const sum = b => createHash('sha256').update(b).digest('hex')
async function dir(t) {
    const d = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'lunar-publicar-')))
    t.after(()=>fs.rm(d,{recursive:true,force:true,maxRetries:3})); return d
}
test('publicador preserva ZIP e nomes; conteúdos iguais têm um objeto; manifest é reproduzível',async t=>{
    const d=await dir(t),zip=path.join(d,'T3.zip'),bytes=storedZip({'mods/Um.jar':'mesmo','mods/Dois.jar':'mesmo','config/appleskin-client.toml':'enabled=true'})
    await fs.writeFile(zip,bytes)
    const a=await preparePublication(zip,'1.0.0',path.join(d,'a'))
    const b=await preparePublication(zip,'1.0.0',path.join(d,'b'))
    assert.equal(a.manifestSHA256,b.manifestSHA256);assert.equal(a.objects,2);assert.equal(a.files,3)
    const docs=JSON.parse(await fs.readFile(a.index)); assert.equal(docs.format,2)
    for(const it of docs.files){
        const raw=await fs.readFile(path.join(a.out,it.url))
        assert.equal(raw.length,it.size);assert.equal(sum(raw),it.sha256);assert.equal(it.url,it.sha256+'.bin')
    }
    await assert.rejects(preparePublication(zip,'1.0.1',a.out),/já existe/)
    assert.deepEqual(await fs.readFile(zip),bytes)
})
test('publicador reutiliza a classificação do canal anterior e permite reclassificar um mod',async t=>{
    const d=await dir(t),zip=path.join(d,'pack.zip')
    const smallPack={'mods/Entrada.jar':'v1','mods/BubbleChat.jar':'chat','config/appleskin-client.toml':'enabled=true'}
    await fs.writeFile(zip,storedZip(smallPack))
    const initial=await preparePublication(zip,'1.0.0',path.join(d,'inicial'))
    const previous=JSON.parse(await fs.readFile(initial.index))
    assert.equal(initial.optionalMods,0)
    const find=(manifest,p)=>manifest.files.find(f=>f.path===p)
    const selected=find(previous,'mods/Entrada.jar')
    Object.assign(selected,{optional:true,modId:'entrada',name:'Entrada',clientOnly:false,reason:'À escolha do jogador.'})
    const oldHash=selected.sha256
    await fs.writeFile(path.join(d,'canal.json'),JSON.stringify(previous))
    await fs.writeFile(zip,storedZip({...smallPack,'mods/Entrada.jar':'v2','mods/Novo.jar':'novo'}))
    const update=await preparePublication(zip,'1.0.1',path.join(d,'update'))
    const next=JSON.parse(await fs.readFile(update.index)),entry=find(next,selected.path)
    assert.equal(update.optionalMods,1)
    assert.notEqual(entry.sha256,oldHash)
    assert.equal(entry.url,entry.sha256+'.bin')
    for(const k of ['optional','modId','name','clientOnly','reason']) assert.deepEqual(entry[k],selected[k])
    assert.equal(find(next,'mods/Novo.jar').optional,false)
    assert.equal(find(next,'mods/BubbleChat.jar').optional,false)
    assert.equal(Object.hasOwn(find(next,'config/appleskin-client.toml'),'optional'),false)

    entry.optional=false
    await fs.writeFile(update.index,JSON.stringify(next))
    const required=await preparePublication(zip,'1.0.2',path.join(d,'required'),update.index)
    const published=find(JSON.parse(await fs.readFile(required.index)),entry.path)
    assert.equal(required.optionalMods,0)
    assert.equal(published.optional,false)
    assert.equal(published.modId,'entrada')
    await assert.rejects(preparePublication(zip,'1.0.3',path.join(d,'missing'),path.join(d,'ausente.json')), {code:'ENOENT'})
})
test('publicador não envia saves nem exporta configurações privadas',async t=>{
    const d=await dir(t),zip=path.join(d,'pack.zip'),out=path.join(d,'saida')
    await fs.writeFile(zip,storedZip({'saves/world/level.dat':'não distribuir','mods/Um.jar':'fixture'}))
    await assert.rejects(preparePublication(zip,'1.0.0',out))
    await assert.rejects(fs.stat(out),{code:'ENOENT'})
    await fs.writeFile(zip,storedZip({'mods/Um.jar':'fixture','config/extra.json':'{"password":"FAKE_TEST_VALUE"}'}))
    const r=await preparePublication(zip,'1.0.0',out)
    assert.equal(r.skipped,1);assert.deepEqual(JSON.parse(await fs.readFile(r.index)).files.map(it=>it.path),['mods/Um.jar'])
})
test('ZIP → hospedagem v2 → cliente: abertura 0 blobs; jogar 2/0/1/1; cacheOnly 0 requisições',async t=>{
    const d=await dir(t),zip=path.join(d,'pack.zip'), base='https://pack.exemplo.com/t3/'
    const make=async(ver,w)=>{
        await fs.writeFile(zip,storedZip({'mods/Um.jar':w,'mods/Dois.jar':'mesma-midia'}))
        return (await preparePublication(zip,ver,path.join(d,ver))).out
    }
    let host=await make('1.0.0','antes'), requests=[], profile=path.join(d,'perfil'), created=false
    const svc=createPackService({dataDir:path.join(d,'canal'),defaultSource:base+'canal.json',getProfile:()=>created?profile:null,
        ensureProfile:async()=>{await ensureLunarInstance(profile);created=true;return profile},checkRunning:async()=>false,
        fetchImpl:async url=>{
            assert.ok(url.startsWith(base));const key=url.slice(base.length);assert.match(key,/^(canal\.json|[0-9a-f]{64}\.bin)$/)
            const b=await fs.readFile(path.join(host,key));requests.push(key)
            return new Response(b,{status:200,headers:{'content-type':key==='canal.json'?'application/json':'application/octet-stream','content-length':String(b.length)}})
        }})
    const opening=await svc.init();assert.notEqual(opening.phase,'error',opening.message)
    assert.deepEqual(requests,['canal.json']);assert.equal(created,false)
    async function play(n,cacheOnly=false){
        requests=[];const r=await svc.prepareForPlay({cacheOnly});assert.equal(r.ok,true,r.message)
        assert.equal(requests.filter(x=>x==='canal.json').length,cacheOnly?0:1)
        assert.equal(requests.filter(x=>x.endsWith('.bin')).length,n)
    }
    await play(2);await play(0)
    host=await make('1.0.1','nova-versao')
    requests=[];await svc.check();assert.deepEqual(requests,['canal.json']);await play(1)
    assert.equal(await fs.readFile(path.join(profile,'mods/Um.jar'),'utf8'),'nova-versao')
    await fs.writeFile(path.join(profile,'mods/Dois.jar'),'corrompido')
    await play(1);assert.equal(await fs.readFile(path.join(profile,'mods/Dois.jar'),'utf8'),'mesma-midia')
    await play(0,true)
})
