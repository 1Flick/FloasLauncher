'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),vm=require('node:vm')
const {createHash}=require('node:crypto')
const {channelDefault}=require('../app/lunar/channel-default.cjs'),{createPackService}=require('../app/lunar/pack-service.cjs')
const {ensureLunarInstance}=require('../app/lunar/instance.cjs')
const official='https://floas-smp.squareweb.app/modpack/canal.json',alternate='https://fixture.example.org/qa/indice.json'
const root=path.resolve(__dirname,'..')
async function tmp(t){const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'lunar-oficial-')));t.after(()=>fs.rm(dir,{recursive:true,force:true}));return dir}
function privateState(status){
    assert.equal(typeof status.hasSource,'boolean')
    assert.equal(Object.hasOwn(status,'source'),false)
    assert.doesNotMatch(JSON.stringify(status),/https?:|floas-smp\.squareweb\.app|fixture\.example\.org/i)
}
test('jogador: sidecar + overrides vazios, antigos, inválidos ou de outro host não substituem a distribuição nem são apagados ao abrir',async t=>{
    const dir=await tmp(t),dataDir=path.join(dir,'data'),stateFile=path.join(dataDir,'pack-channel.json'),sidecar=path.join(dir,'lunar-channel.json')
    await fs.mkdir(dataDir);assert.equal(channelDefault(),official)
    for(const [side,override] of [['{}',undefined],['{"source":""}',''],[JSON.stringify({source:alternate}),alternate],['{arquivo inválido','http://localhost/invalid'],['{"source":17}',{}]]){
        await fs.writeFile(sidecar,side);const before=JSON.stringify({override,preferencesForFuture:'não apagar',record:{source:alternate,version:'anterior'}})
        await fs.writeFile(stateFile,before)
        assert.equal(channelDefault(dir),official)
        const calls=[],updates=[]
        const svc=createPackService({dataDir,defaultSource:channelDefault(dir),getProfile:()=>null,onChange:s=>updates.push(s),fetchImpl:async(url,opts)=>{
            calls.push([url,opts.method||'GET']);return Response.json({version:'1.0.1',url:'pack.zip',sha256:'a'.repeat(64)})
        }})
        privateState(svc.snapshot());const preview=await svc.init()
        assert.equal(preview.phase,'ready',preview.message);assert.equal(preview.hasSource,true);assert.equal(preview.version,'1.0.1')
        for(const s of [preview,...updates])privateState(s)
        assert.deepEqual(calls,[[official,'GET']]);assert.equal(await fs.readFile(stateFile,'utf8'),before);assert.equal(await fs.readFile(sidecar,'utf8'),side)
    }
})
test('público: abrir, instalar sem conta e Jogar usam a distribuição embutida; só baixam o objeto faltante',async t=>{
    const dir=await tmp(t),dataDir=path.join(dir,'data'),profile=path.join(dir,'perfil'),state=path.join(dataDir,'pack-channel.json')
    await fs.mkdir(dataDir);await fs.writeFile(state,JSON.stringify({override:alternate,metadataToKeep:27}));await ensureLunarInstance(profile)
    const bin=new URL('exemplo.bin',official).href,body=Buffer.from('fixture pública'),hash=createHash('sha256').update(body).digest('hex')
    const calls=[],ev=[];const svc=createPackService({dataDir,defaultSource:channelDefault(),getProfile:()=>profile,
        checkRunning:async()=>false,onChange:s=>ev.push(s),fetchImpl:async(url,opts)=>{
            calls.push(url);assert.equal(new Headers(opts.headers).has('authorization'),false)
            if(url===official)return Response.json({id:'floas-smp',format:2,version:'1.0.1',minecraft:'1.20.1',loader:'forge-47.4.28',
                files:[{path:'mods/Fixture.jar',size:body.length,sha256:hash,url:bin}]})
            assert.equal(url,bin);return new Response(body)
        }})
    assert.equal((await svc.init()).phase,'ready');assert.deepEqual(calls,[official]);assert.ok((await svc.apply()).ok)
    assert.deepEqual(calls,[official,official,bin]);assert.ok((await svc.prepareForPlay()).ok)
    assert.deepEqual(calls,[official,official,bin,official]);for(const s of ev)privateState(s)
    const disk=JSON.parse(await fs.readFile(state,'utf8'));assert.equal(disk.applied.version,'1.0.1');assert.equal(disk.metadataToKeep,27);assert.equal(disk.override,alternate)
})
test('versão vinda do índice e falha HTTP/DNS com URL ou host não são exibidos nem retornados por IPC',async t=>{
    const dataDir=await tmp(t),ev=[],svc=createPackService({dataDir,defaultSource:channelDefault(),getProfile:()=>null,
        probe:async()=>({kind:'legacy',sha256:'c'.repeat(64),version:official}),onChange:s=>ev.push(s)})
    const preview=await svc.init();assert.equal(preview.phase,'ready');assert.equal(preview.version,null);privateState(preview)
    for(const text of ['getaddrinfo ENOTFOUND floas-smp.squareweb.app','Bad response: '+official,'redirect to '+alternate]){
        const failing=createPackService({dataDir,defaultSource:channelDefault(),getProfile:()=>null,probe:async()=>{throw Error(text)},onChange:s=>ev.push(s)})
        const failed=await failing.init();assert.equal(failed.phase,'error');assert.match(failed.message,/conexão/i);privateState(failed)
    }
    for(const s of ev)privateState(s)
})
test('bridge e handlers do jogador só oferecem estado, eventos, baixar/atualizar e cancelar',async()=>{
    let api;const ipcRenderer={invoke:(...args)=>args}
    vm.runInNewContext(await fs.readFile(path.join(root,'app/lunar/bridge.cjs'),'utf8'),{require:()=>({contextBridge:{exposeInMainWorld:(_,v)=>{api=v}},ipcRenderer})})
    assert.deepEqual(Object.keys(api).filter(k=>/pack/i.test(k)).sort(),['cancelPack','getPack','installPack','markPackNewsRead','onPack','packNews'])
    const main=await fs.readFile(path.join(root,'index.js'),'utf8')
    assert.doesNotMatch(main,/handle\('(source|check|install-local)'/);assert.doesNotMatch(main,/lunar-channel\.json|PORTABLE_EXECUTABLE_DIR/)
})
