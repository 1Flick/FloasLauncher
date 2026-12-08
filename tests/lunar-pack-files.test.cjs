'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const os=require('node:os')
const path=require('node:path')
const {createHash}=require('node:crypto')
const {probeIndex,validateManifest,installFiles,verifyInstalled}=require('../app/lunar/pack-files.cjs')
const {syncRemote}=require('../app/lunar/pack-remote.cjs')
const base='https://files.example.org/t3/latest.json'
const meta={id:'floas-smp',minecraft:'1.20.1',loader:'forge-47.4.28'}
const marker='.floas-smp-managed.json',lock='.floas-smp-update'
const jar='mods/AppleSkin-1.0.jar',extra='mods/Example-2.jar',cfg='config/appleskin-client.toml'
const sum=s=>createHash('sha256').update(s).digest('hex')
const wait=async()=>{throw Error('Não deveria transferir um arquivo')}
function pack(data,version='1.0',configFiles=[]){
    const blobs=new Map(),calls=[]
    const files=Object.entries(data).map(([path,s])=>{
        const buf=Buffer.from(s),sha256=sum(buf),url=new URL('assets/'+sha256+'.bin',base).href
        blobs.set(url,buf)
        return {path,url,size:buf.length,sha256}
    })
    return {raw:{format:2,...meta,files,configFiles,version},blobs,calls,fetchImpl:async(u,o)=>{
        assert.equal(o.method,'GET');assert.equal(o.redirect,'manual');assert.equal(o.credentials,'omit')
        calls.push(u);assert.ok(blobs.has(u));return new Response(blobs.get(u))
    }}
}
async function fixture(t){
    const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'lunar-v2-pkg-')))
    t.after(()=>fs.rm(root,{recursive:true,force:true}))
    const at=p=>path.join(root,p),write=async(p,s)=>{await fs.mkdir(path.dirname(at(p)),{recursive:true});await fs.writeFile(at(p),s)}
    await write('floas-instance.json',JSON.stringify({format:1,...meta}))
    return {root,at,write,read:p=>fs.readFile(at(p),'utf8'),missing:p=>assert.rejects(fs.lstat(at(p)),{code:'ENOENT'})}
}
test('sondagem: ZIP sem tráfego, rotas opacas só HEAD até confirmação de JSON; v1 sem download de ZIP',async()=>{
    assert.deepEqual(await probeIndex({source:'https://files.example.org/t3/pack.ZIP?raw=1',fetchImpl:wait}),{kind:'zip'})
    const opaque='https://files.example.org/download/latest'
    for(const [type,status] of [['application/zip',200],['application/octet-stream',200],['',405]]){
        const methods=[]
        const out=await probeIndex({source:opaque,fetchImpl:async(u,o)=>{methods.push(o.method);return new Response(null,{status,headers:{'Content-Type':type}})}})
        assert.deepEqual(methods,['HEAD']);assert.deepEqual(out,{kind:'zip'})
    }
    const steps=[],v1={version:'1.0',url:'legacy.zip',sha256:'f'.repeat(64)}
    const legacy=await probeIndex({source:opaque,fetchImpl:async(u,o)=>{steps.push(o.method)
        return o.method==='HEAD'?new Response(null,{headers:{'Content-Type':'application/vnd.lunar+json; charset=utf-8'}}):Response.json(v1)}})
    assert.deepEqual(steps,['HEAD','GET']);assert.equal(legacy.kind,'legacy');assert.equal(legacy.sha256,v1.sha256)
})
test('índice v2 redirecionado: uma leitura só de metadados; URLs relativas, hash estável, sem downgrade/versão mutável',async t=>{
    const {root}=await fixture(t),p=pack({[jar]:'abc',[extra]:'def'})
    p.raw.files[0].url='../../../blob.jar'
    const cdn='https://assets.example.org/season/3/index.json',calls=[]
    const fetchImpl=async(u,o)=>{calls.push([u,o.method]);return u===base?new Response(null,{status:302,headers:{Location:cdn}}):Response.json(p.raw)}
    const r=await probeIndex({source:base,fetchImpl});assert.equal(r.kind,'files');assert.equal(r.record.size,6)
    assert.equal(r.manifest.files.find(f=>f.path===jar).url,'https://assets.example.org/blob.jar')
    assert.deepEqual(calls,[[base,'GET'],[cdn,'GET']])
    p.raw.files.reverse();p.raw.files[0].url='https://mirror.example.org/changed-url'
    let checked=await syncRemote({source:base,fetchImpl,cacheDir:root,previous:r.record})
    assert.equal(checked.changed,false);assert.equal(checked.kind,'files')
    assert.deepEqual(await fs.readdir(root),['floas-instance.json'])
    p.raw.files[0].sha256='e'.repeat(64)
    await assert.rejects(probeIndex({source:base,fetchImpl,previous:r.record}),/nova versão/)
    p.raw.version='0.9'
    await assert.rejects(probeIndex({source:base,fetchImpl,previous:r.record}),/anterior/)
})
test('limites e validação de índice: UTF8/contagem/colisões/paths/URL/identidade/digests/tamanho',async()=>{
    const valid=pack({[jar]:'a'}).raw,one=valid.files[0]
    const badFile=item=>({...valid,files:[{...one,...item}]})
    for(const raw of [{...valid,format:3},{...valid,minecraft:'other'},{...valid,loader:'other'},{...valid,id:'other'},{...valid,version:'a\n'},
        {...valid,files:Array(16001).fill(one)},badFile({optional:'false'}),badFile({optional:true}),badFile({optional:true,modId:'../etc'}),
        {...valid,files:[{...one,optional:true,modId:'dupe'},{...one,path:extra,optional:true,modId:'dupe'}]},
        {...valid,files:[one,{...one,path:cfg,optional:true,modId:'config'}]},
        badFile({sha256:'wrong'}),badFile({size:-1}),badFile({size:0}),badFile({size:2**30}),
        { ...valid,files:[one,{...one,path:jar.toUpperCase()}]}, { ...valid,files:[one,one]},
        {...valid,files:[one,{...one,path:'config/pref/hud.json'},{...one,path:'config/Pref/other.json'}],configFiles:['config/pref/hud.json','config/Pref/other.json']},
        {...valid,configFiles:['config/unused.toml']}, {...valid,configFiles:['config/credentials.json']},
        ...['../a.jar','saves/A.jar','mods/L.jar.disabled','mods/../x.jar','mods/con.jar','mods/file.jar:extra','config/defaultoptions/options.txt'].map(path=>badFile({path})),
        ...['http://cdn.example.org/file','file:///tmp/mod','https://127.0.0.1/','https://[2001:2::1]/','https://10.0.0.1/','https://u:p@cdn.example.org/x'].map(url=>badFile({url})),
        {...valid,files:Array.from({length:17},(_,i)=>({...one,path:'mods/Mod'+i+'.jar',size:512*1024**2}))}
    ]) assert.throws(()=>validateManifest(raw,base))
    const p=async res=>probeIndex({source:base,fetchImpl:async()=>res})
    await assert.rejects(p(new Response(Buffer.alloc(4*1024**2+1))),/4 MiB/)
    await assert.rejects(p(new Response('x',{headers:{'content-length':String(4*1024**2+1)}})),/4 MiB/)
    await assert.rejects(p(new Response(Buffer.from([255,255]))),/Link inválido/)
    await assert.rejects(p(new Response(null,{status:302,headers:{location:'https://169.254.169.254/'}})),/HTTPS público/)
})
test('frio / quente / reparo / versão: transfere só o necessário e preserva desativado, saves e preferências',async t=>{
    const f=await fixture(t),saves='saves/Mundo/level.dat',personal='resourcepacks/Meu.zip'
    await f.write(saves,'mundo');await f.write(personal,'pessoal')
    const p=pack({[jar]:'abc',[extra]:'xyz',[cfg]:'hud=true'}),log=[]
    Object.assign(p.raw.files[0], {optional:true,modId:'appleskin'})
    assert.equal(await verifyInstalled(f.root),false)
    const init=await installFiles(p.raw,f.root,{fetchImpl:p.fetchImpl,onProgress:e=>log.push(e)})
    assert.equal(init.downloadedFiles,3);assert.equal(init.downloadedBytes,14);assert.equal(init.installed,3)
    assert.ok(log.some(e=>e.phase==='verifying'));assert.ok(log.some(e=>e.phase==='downloading'&&e.received===14&&e.bytesTotal===14))
    assert.ok(log.some(e=>e.phase==='applying'));assert.equal(await verifyInstalled(f.root),true)
    const unchanged=await installFiles(p.raw,f.root,{fetchImpl:wait})
    assert.equal(unchanged.downloadedFiles,0);assert.equal(unchanged.preserved,3)
    await fs.rename(f.at(jar),f.at(jar+'.disabled'));await f.write(jar+'.disabled','BAD')
    assert.equal(await verifyInstalled(f.root),false)
    p.calls.length=0
    const fixed=await installFiles(p.raw,f.root,{fetchImpl:p.fetchImpl});assert.equal(fixed.updated,1)
    assert.deepEqual(p.calls,[p.raw.files[0].url]);assert.equal(await f.read(jar+'.disabled'),'abc');await f.missing(jar)
    assert.equal(await verifyInstalled(f.root),true)
    await f.write(cfg,'hud=user');await fs.unlink(f.at(extra))
    p.calls.length=0;assert.equal((await installFiles(p.raw,f.root,{fetchImpl:p.fetchImpl})).downloadedFiles,1)
    assert.deepEqual(p.calls,[p.raw.files[1].url]);assert.equal(await f.read(cfg),'hud=user')
    await f.write(jar+'.disabled','BAD') // corrupted obsolete filename should not strand its replacement
    const nextJar='mods/AppleSkin-1.1.jar',next=pack({[nextJar]:'new',[cfg]:'hud=server'},'2')
    Object.assign(next.raw.files[0], {optional:true,modId:'appleskin'})
    const updated=await installFiles(next.raw,f.root,{fetchImpl:next.fetchImpl})
    assert.equal(updated.downloadedFiles,1);assert.equal(await f.read(nextJar+'.disabled'),'new')
    await f.missing(nextJar);await f.missing(jar+'.disabled');await f.missing(extra)
    assert.equal(await f.read(cfg),'hud=user');assert.equal(await f.read(saves),'mundo');assert.equal(await f.read(personal),'pessoal')
    assert.equal(await verifyInstalled(f.root),true)
})
test('não sobrescreve arquivos fora do registro; adota somente JAR byte-idêntico sem baixar',async t=>{
    const f=await fixture(t),p=pack({[jar]:'ok',[cfg]:'hud=true'})
    await f.write(jar,'pessoal')
    await assert.rejects(installFiles(p.raw,f.root,{fetchImpl:wait}),/nunca gerenciado/);assert.equal(await f.read(jar),'pessoal')
    await f.write(jar,'ok');await f.write(cfg,'jogador')
    const got=await installFiles(p.raw,f.root,{fetchImpl:wait})
    assert.equal(got.downloadedBytes,0);assert.deepEqual(JSON.parse(await f.read(marker)).files.map(f=>f.path),[jar])
    assert.equal(await f.read(cfg),'jogador')
})
test('layouts desconhecidos são rejeitados; assets protegidos exigem o hash publicado e conservam cópias pessoais',async t=>{
    const f=await fixture(t)
    const legacy='config/fancymenu/customization/title_screen_layout.txt'
    assert.throws(()=>validateManifest(pack({[jar]:'aa',[legacy]:'antigo'}).raw,base),/não permitido/)
    const rel='config/Obscuria/Data/aquamirae_cover.png'
    const digest=require('../app/lunar/floas-config-hashes.json')[rel]
    assert.match(digest,/^[0-9a-f]{64}$/)
    const p=pack({[jar]:'aa'});await installFiles(p.raw,f.root,{fetchImpl:p.fetchImpl})
    const q=pack({[jar]:'aa',[rel]:'conteudo simulado'},'2')
    assert.throws(()=>validateManifest(q.raw,base),/fora da versão publicada/)
    const asset=q.raw.files.find(e=>e.path===rel);asset.sha256=digest
    await f.write(rel,'capa local')
    await assert.rejects(installFiles(q.raw,f.root,{fetchImpl:wait}),/nunca gerenciado/)
    assert.equal(await f.read(rel),'capa local')
    // Record the original digest in the disposable fixture; keep the actual asset out of the test.
    const previous=JSON.parse(await f.read(marker));previous.files.push({path:rel,sha256:digest})
    await f.write(marker,JSON.stringify(previous));assert.equal(await verifyInstalled(f.root),false)
    await assert.rejects(installFiles(q.raw,f.root,{fetchImpl:q.fetchImpl}),/SHA-256/)
    assert.deepEqual(q.calls,[asset.url]);assert.deepEqual(JSON.parse(await f.read(marker)),previous)
    assert.equal(await verifyInstalled(f.root),false)
    const clean=await installFiles(p.raw,f.root,{fetchImpl:wait})
    assert.equal(clean.removed,0);assert.equal(await f.read(rel),'capa local')
    assert.deepEqual(JSON.parse(await f.read(marker)).files.map(e=>e.path),[jar])
    assert.equal(await verifyInstalled(f.root),true)
})
test('transferências incorretas/privadas e cancelamento não publicam mudanças; rollback mesmo após primeiro commit físico',async t=>{
    const f=await fixture(t),p=pack({[jar]:'old',[extra]:'AAA'})
    await installFiles(p.raw,f.root,{fetchImpl:p.fetchImpl})
    const old=await f.read(marker),q=pack({[jar]:'new',[extra]:'BBB'},'2')
    const pristine=async()=>{assert.equal(await f.read(jar),'old');assert.equal(await f.read(extra),'AAA');assert.equal(await f.read(marker),old);await f.missing(lock)}
    for(const make of [()=>new Response('BAD'),()=>new Response('xx'),()=>new Response('xxxx'),
        ()=>new Response('abc',{headers:{'content-length':'100'}}),()=>new Response('abc',{status:206}),
        ()=>new Response(null,{status:307,headers:{location:'https://[::1]/'}})]){
        await assert.rejects(installFiles(q.raw,f.root,{fetchImpl:make}));await pristine()
    }
    const ctrl=new AbortController()
    await assert.rejects(installFiles(q.raw,f.root,{fetchImpl:q.fetchImpl,signal:ctrl.signal,onProgress:e=>{if(e.phase==='downloading'&&e.done===1)ctrl.abort()}}))
    await pristine()
    await assert.rejects(installFiles(q.raw,f.root,{fetchImpl:q.fetchImpl,onProgress:e=>{if(e.phase==='applying'&&e.done===1)throw Error('simulada')}}),/simulada/)
    await pristine()
    const custom='config/pack/settings.json',evil=pack({[jar]:'new',[custom]:'{"api_key":"somente fixture"}'},'2',[custom])
    await assert.rejects(installFiles(evil.raw,f.root,{fetchImpl:evil.fetchImpl}),/privados/);await pristine()
    await fs.mkdir(f.at(lock));assert.equal(await verifyInstalled(f.root),false)
    await assert.rejects(installFiles(q.raw,f.root,{fetchImpl:wait}),/interrompida/)
})
