'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { storedZip } = require('../tools/fixtures/stored-zip.cjs')
const { createHash } = require('node:crypto')
const { createPackService } = require('../app/lunar/pack-service.cjs')

const {ensureLunarInstance} = require('../app/lunar/instance.cjs')
const {isManagedProfile} = require('../app/lunar/pack-install.cjs')
const mc = '1.20.1', loader = 'forge-47.4.28'
const manifest = JSON.stringify({ format: 1, id: 'lunar-smp-t3', minecraft: mc, loader })
const origin = 'https://modpacks.example.org'
const channel = origin + '/lunar/stable.json'
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

async function rig(t) {
    const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'lunar-distribution-')))
    t.after(() => fs.rm(temp, { recursive:true, force:true }))
    const dataDir = path.join(temp,'launcher-data'), profile = path.join(temp,'LunarSMP - T3')
    const mods = path.join(profile,'mods')
    await ensureLunarInstance(profile)
    const registered = await fs.readFile(path.join(profile,'lunar-instance.json'),'utf8')
    await fs.writeFile(path.join(mods,'Local.jar'), 'player-owned fixture')
    return { dataDir, profile, mods, registered }
}

test('canal v1: abertura consulta só índice; Jogar reconsulta antes de instalar/atualizar; erro preserva a edição boa', async t => {
    const { dataDir, profile, mods, registered } = await rig(t)
    const files = {
        '1.0': { name:'LunarMod-1.0.jar', value:'mod de teste: primeira versão' },
        '2.0': { name:'LunarMod-2.0.jar', value:'mod de teste: segunda versão' },
        '3.0': { name:'LunarMod-3.0.jar', value:'mod de teste: versão com hash anunciado incorreto' }
    }
    const packs = Object.fromEntries(Object.entries(files).map(([key, f]) =>
        [key, storedZip({ 'lunar-pack.json':manifest, ['mods/'+f.name]:f.value })]))
    let ver = '1.0', offline = false, badHash = false
    const requests = []
    const fetchImpl = async (url, options) => {
        requests.push(url)
        if (offline) throw new TypeError('offline fixture')
        assert.equal(options.redirect, 'manual')
        if (url === channel) return new Response(JSON.stringify({
            version: ver, sha256: badHash ? 'f'.repeat(64) : sha(packs[ver]), url: ver + '.zip'
        }))
        assert.equal(url, origin + '/lunar/' + ver + '.zip')
        return new Response(packs[ver], { headers:{ 'content-length': String(packs[ver].length) } })
    }
    const stateFile = path.join(dataDir,'pack-channel.json')
    const state = async () => JSON.parse(await fs.readFile(stateFile,'utf8'))
    async function boot() {
        const phases = [], start = requests.length
        // Only transport and the process scan are isolated. Sync, ZIP inspection,
        // installer, on-disk channel state and managed-file ledger are all real.
        const svc = createPackService({
            dataDir, defaultSource: channel, getProfile: () => profile, onChange: s => phases.push(s.phase),
            fetchImpl, checkRunning: async () => false
        })
        const preview = await svc.init()
        assert.deepEqual(requests.slice(start),[channel])
        assert.ok(!phases.includes('downloading')&&!phases.includes('installing'))
        const playStart=requests.length
        await svc.prepareForPlay()
        return { status:svc.snapshot(), phases, preview, calls:requests.slice(playStart) }
    }
    const first = await boot()
    assert.equal(first.preview.phase,'ready')
    assert.equal(first.status.phase,'current',first.status.message)
    assert.deepEqual(first.calls,[channel,origin+'/lunar/1.0.zip'])
    for (const phase of ['checking','downloading','installing','current']) assert.ok(first.phases.includes(phase),phase)
    assert.equal(await fs.readFile(path.join(mods,files[ver].name),'utf8'),files[ver].value)
    assert.equal((await state()).applied.sha256,sha(packs[ver]))

    const same = await boot()
    assert.equal(same.preview.phase,'current')
    assert.equal(same.status.phase,'current',same.status.message)
    assert.deepEqual(same.calls,[channel])
    assert.ok(!same.phases.includes('installing'))
    assert.ok(!same.phases.includes('downloading'))

    ver='2.0'
    const next = await boot()
    assert.equal(next.status.phase,'current',next.status.message)
    assert.deepEqual(next.calls,[channel,origin+'/lunar/2.0.zip'])
    assert.ok(next.phases.includes('installing'))
    await assert.rejects(fs.access(path.join(mods,files['1.0'].name)),{code:'ENOENT'})
    assert.equal(await fs.readFile(path.join(mods,files[ver].name),'utf8'),files[ver].value)
    const installed = await state()
    assert.equal(installed.record.version,ver)
    assert.equal(installed.applied.sha256,sha(packs[ver]))
    const markerPath = path.join(profile,'.lunar-smp-managed.json')
    const marker = await fs.readFile(markerPath)

    offline=true
    const down = await boot()
    assert.equal(down.status.phase,'error')
    assert.equal(down.status.hasPrevious,true)
    assert.deepEqual(down.calls,[channel])
    assert.deepEqual(await state(),installed)

    offline=false; ver='3.0'; badHash=true
    const corrupt = await boot()
    assert.equal(corrupt.status.phase,'error')
    assert.match(corrupt.status.message,/SHA-256/)
    assert.ok(!corrupt.phases.includes('installing'))
    assert.deepEqual(corrupt.calls,[channel,origin+'/lunar/3.0.zip'])
    assert.deepEqual(await state(),installed)
    assert.deepEqual(await fs.readFile(markerPath),marker)
    assert.equal(await fs.readFile(path.join(mods,files['2.0'].name),'utf8'),files['2.0'].value)
    assert.equal(await fs.readFile(path.join(mods,'Local.jar'),'utf8'),'player-owned fixture')
    await assert.rejects(fs.access(path.join(mods,files['3.0'].name)),{code:'ENOENT'})
    assert.equal(await fs.readFile(path.join(profile,'lunar-instance.json'),'utf8'),registered)
})

test('instalação sem URL configurada: zero solicitações e nenhuma alteração no perfil', async t => {
    const { dataDir, profile, mods } = await rig(t)
    let count = 0
    const svc = createPackService({
        dataDir, defaultSource:'', getProfile:() => profile, onChange() {},
        fetchImpl: async () => { count++; throw Error('não deve acessar a rede') }, checkRunning: async () => false
    })
    assert.equal((await svc.init()).phase,'unconfigured')
    assert.equal(count,0)
    assert.deepEqual(await fs.readdir(mods),['Local.jar'])
    await assert.rejects(fs.access(path.join(profile,'.lunar-smp-managed.json')),{code:'ENOENT'})
})

test('primeiro PC e ZIP direto: abertura sem payload, clique cria o perfil e repara JAR ausente do cache',async t=>{
    const temp=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'lunar-sem-apps-')))
    t.after(()=>fs.rm(temp,{recursive:true,force:true}))
    const dataDir=path.join(temp,'launcher'), profile=path.join(temp,'nome-livre','instancia')
    const zip=storedZip({'mods/LunarFixture.jar':'mod do primeiro perfil'})
    let requests=0
    async function boot(){
        const svc=createPackService({dataDir,defaultSource:origin+'/primeiro.zip',getProfile:()=>profile,ensureProfile:async()=>(await ensureLunarInstance(profile)).path,checkRunning:async()=>false,
            fetchImpl:async(_,options)=>{requests++;return options.headers['if-none-match'] ? new Response(null,{status:304}):new Response(zip,{headers:{etag:'"v1"'}})}})
        const before=requests,first=await svc.init()
        assert.equal(first.phase,'ready');assert.equal(requests,before)
        if(!before)await assert.rejects(fs.stat(profile),{code:'ENOENT'})
        const played=await svc.prepareForPlay();assert.ok(played.ok,played.message)
        return svc.snapshot()
    }
    assert.equal((await boot()).phase,'current')
    assert.equal(await isManagedProfile(profile),true)
    await fs.unlink(path.join(profile,'mods','LunarFixture.jar'))
    assert.equal(await isManagedProfile(profile),false)
    assert.equal((await boot()).phase,'current')
    assert.equal(requests,2,'verificação HTTP condicional em cada clique para jogar')
    assert.equal(await fs.readFile(path.join(profile,'mods','LunarFixture.jar'),'utf8'),'mod do primeiro perfil')
})

test('ZIP local só é lido por ação explícita, sem rede; jogo aberto recusa antes de criar cache/staging',async t=>{
    const {dataDir,profile,mods}=await rig(t), local=path.join(path.dirname(dataDir),'selecionado.zip')
    const zip=storedZip({'mods/MeuMod.jar':'bytes reais da fixture'})
    await fs.writeFile(local,zip)
    let busy=true,calls=0
    const params={dataDir,defaultSource:'',getProfile:()=>profile,checkRunning:async()=>busy,
        fetchImpl:async()=>{calls++;throw Error('não deve usar rede')}}
    const first=createPackService(params)
    assert.equal((await first.init()).phase,'unconfigured')
    assert.equal(await isManagedProfile(profile),false)
    assert.equal((await first.installLocal(local)).ok,false)
    await assert.rejects(fs.stat(dataDir),{code:'ENOENT'})
    await assert.rejects(fs.stat(path.join(profile,'.lunar-smp-update')),{code:'ENOENT'})
    busy=false
    assert.equal((await first.installLocal(local)).ok,true)
    assert.equal((await first.check()).hasPrevious,true)
    assert.equal((await createPackService(params).init()).phase,'current')
    assert.equal(calls,0)
    assert.equal(await fs.readFile(path.join(mods,'MeuMod.jar'),'utf8'),'bytes reais da fixture')
    assert.deepEqual(await fs.readFile(local),zip)
    assert.deepEqual(await fs.readFile(path.join(dataDir,'downloads',sha(zip)+'.zip')),zip)
    const disk=JSON.parse(await fs.readFile(path.join(dataDir,'pack-channel.json'),'utf8'))
    assert.equal(disk.applied.origin,'local');assert.equal(disk.applied.sha256,sha(zip));assert.equal(disk.override,undefined)
})

test('instalar ZIP local preserva o canal; edição idêntica publicada depois usa cache sem novo download',async t=>{
    const {dataDir,profile,mods}=await rig(t), zipA=storedZip({'mods/Exemplo-1.jar':'original'}),
        zipB=storedZip({'mods/Exemplo-2.jar':'novo local'})
    const requests=[]
    let version='1'
    const params={dataDir,defaultSource:channel,getProfile:()=>profile,checkRunning:async()=>false,fetchImpl:async url=>{
        requests.push(url)
        if(url===channel)return new Response(JSON.stringify({version,url:version+'.zip',sha256:sha(version==='1'?zipA:zipB)}))
        assert.equal(url,origin+'/lunar/1.zip');return new Response(zipA)
    }}
    const svc=createPackService(params)
    assert.equal((await svc.init()).phase,'ready')
    assert.ok((await svc.apply()).ok)
    const state=async()=>JSON.parse(await fs.readFile(path.join(dataDir,'pack-channel.json'),'utf8'))
    const before=await state(), local=path.join(path.dirname(dataDir),'pack.zip')
    await fs.writeFile(local,zipB);const count=requests.length
    assert.equal((await svc.installLocal(local)).ok,true)
    assert.equal(count,requests.length)
    assert.deepEqual((await state()).record,before.record);assert.equal(svc.snapshot().hasSource,true);assert.equal(Object.hasOwn(svc.snapshot(),'source'),false)
    assert.equal(await fs.readFile(path.join(mods,'Exemplo-2.jar'),'utf8'),'novo local')
    version='2'
    const current=await svc.check()
    assert.ok(['ready','current'].includes(current.phase))
    assert.deepEqual(requests.slice(count),[channel])
    assert.ok((await svc.apply()).ok)
    assert.deepEqual(requests.slice(count),[channel,channel])
    assert.equal((await state()).applied.origin,'channel');assert.equal((await state()).applied.version,'2')
})

test('ZIP local inválido não vira cache validado, não altera canal nem instala arquivos',async t=>{
    const {dataDir,profile,mods}=await rig(t), bad=path.join(path.dirname(dataDir),'ruim.zip')
    await fs.writeFile(bad,storedZip({'mods/Teste.jar':'jar','saves/segredo.dat':'privado'}))
    const svc=createPackService({dataDir,defaultSource:'',getProfile:()=>profile,checkRunning:async()=>false})
    await svc.init()
    assert.equal((await svc.installLocal(bad)).ok,false)
    // Valid directory, deliberately wrong CRC for unchanged payload.
    const crcError=storedZip({'mods/Teste.jar':'crc-fixture'})
    crcError[crcError.indexOf(Buffer.from('crc-fixture'))]^=1
    await fs.writeFile(bad,crcError)
    assert.equal((await svc.installLocal(bad)).ok,false)
    assert.deepEqual(await fs.readdir(path.join(dataDir,'downloads')),[])
    assert.deepEqual(await fs.readdir(mods),['Local.jar'])
    await assert.rejects(fs.access(path.join(dataDir,'pack-channel.json')),{code:'ENOENT'})
})

test('canal público por arquivos: abertura sem payload; só cacheOnly explícito fica sem rede; painel não depende da conta',async t=>{
    const {dataDir,profile,mods}=await rig(t), existing=path.join(mods,'Lua.jar'),extra=path.join(mods,'Estrela.jar')
    const save=path.join(profile,'saves','meu-mundo','level.dat');await fs.mkdir(path.dirname(save),{recursive:true});await fs.writeFile(save,'mundo pessoal')
    const items=[['Lua.jar','arquivo-Lua'],['Estrela.jar','estrela']]
    const index={format:2,id:'lunar-smp-t3',version:'4.0',minecraft:mc,loader,
        files:items.map(([name,bytes])=>({path:'mods/'+name,url:'arquivos/'+name,sha256:sha(bytes),size:Buffer.byteLength(bytes)}))}
    let running=false,offlineGuard=false
    const requests=[],events=[]
    const svc=createPackService({dataDir,defaultSource:channel,getProfile:()=>profile,
        checkRunning:async()=>running,onChange:s=>events.push(s),fetchImpl:async url=>{
            requests.push(url);if(offlineGuard)throw Error('A rede está proibida.')
            if(url===channel)return Response.json(index)
            const item=items.find(([name])=>url===origin+'/lunar/arquivos/'+name)
            assert.ok(item,'requisição inesperada '+url);return new Response(item[1])
        }})
    assert.equal((await svc.init()).phase,'ready');assert.deepEqual(requests,[channel]);assert.ok(!events.some(s=>s.phase==='downloading'))
    assert.deepEqual(await fs.readdir(mods),['Local.jar'])
    running=true;assert.equal((await svc.prepareForPlay()).ok,false);assert.deepEqual(requests,[channel]);running=false
    assert.equal((await svc.prepareForPlay()).ok,true,svc.snapshot().message);assert.equal(requests[1],channel)
    assert.equal(requests.length,4);assert.ok(events.some(s=>s.phase==='downloading'&&s.bytesTotal>0))
    assert.equal(await fs.readFile(existing,'utf8'),items[0][1]);assert.equal(await fs.readFile(extra,'utf8'),items[1][1])
    requests.length=0
    assert.equal((await svc.prepareForPlay()).ok,true);assert.deepEqual(requests,[channel],'hash certo elimina downloads de arquivos')
    offlineGuard=true;requests.length=0
    assert.equal((await svc.prepareForPlay({cacheOnly:true})).ok,true)
    await fs.writeFile(existing,'corrompido')
    assert.equal((await svc.prepareForPlay({cacheOnly:true})).ok,false)
    assert.deepEqual(await fs.readFile(existing,'utf8'),'corrompido')
    assert.deepEqual(requests,[])
    offlineGuard=false
    assert.equal((await svc.apply()).ok,true,svc.snapshot().message)
    assert.deepEqual(requests,[channel,origin+'/lunar/arquivos/Lua.jar']);assert.equal(await fs.readFile(existing,'utf8'),items[0][1])
    assert.equal(await fs.readFile(save,'utf8'),'mundo pessoal');assert.equal(await fs.readFile(path.join(mods,'Local.jar'),'utf8'),'player-owned fixture')
})

test('distribuição sem sessão: falta de transporte pré-índice verifica o disco; nenhuma falha posterior ou de política recebe fallback',async t=>{
    const {dataDir,profile,mods}=await rig(t),payload='versao 2', localJar=path.join(mods,'Lua.jar')
    const receipt=path.join(profile,'.lunar-smp-managed.json'),channelState=path.join(dataDir,'pack-channel.json')
    const net=(code)=>Object.assign(Error(code),{code})
    let mode='ok',localChecks=0, transportCalls=0,stop
    const pkg=(version='2',body=payload)=>({format:2,id:'lunar-smp-t3',version,minecraft:mc,loader,
        files:[{path:'mods/Lua.jar',url:'lua.bin',size:Buffer.byteLength(body),sha256:sha(body)}]})
    const svc=createPackService({dataDir,defaultSource:channel,getProfile:()=>profile,checkRunning:async()=>false,
        verify:async(...args)=>{localChecks++;return require('../app/lunar/pack-files.cjs').verifyInstalled(...args)},
        fetchImpl:async(url,opts)=>{
            transportCalls++
            if(url===channel){
                if(mode==='dns')throw net('ENOTFOUND')
                if(mode==='wrapped')throw TypeError('fetch failed',{cause:net('ENETUNREACH')})
                if(mode==='tls')throw net('CERT_HAS_EXPIRED')
                if(mode==='io')throw net('EACCES')
                if(mode==='unknown')throw TypeError('fetch failed')
                if(mode==='http')return new Response(null,{status:503})
                if(mode==='bad')return new Response('{')
                if(mode==='older')return Response.json(pkg('1'))
                if(mode==='reused')return Response.json(pkg('2','alterado'))
                if(mode==='redirect')return new Response(null,{status:307,headers:{location:'https://outro.exemplo.com/canal.json'}})
                if(mode==='cancel'){stop.abort();throw net('ECONNRESET')}
                if(mode==='body')return new Response(new ReadableStream({start(c){c.error(net('ECONNRESET'))}}))
                return Response.json(['blob','sha'].includes(mode)?pkg('3','atualizou'):pkg())
            }
            if(mode==='blob' || mode==='redirect')throw net('ENETUNREACH')
            return new Response(mode==='sha'?'falsifico':payload)
        }})
    // No account provider or session supplied to this service at all.
    assert.equal((await svc.init()).phase,'ready')
    assert.equal((await svc.check()).phase,'ready')
    assert.equal((await svc.apply()).ok,true,svc.snapshot().message)
    const oldReceipt=await fs.readFile(receipt),oldState=await fs.readFile(channelState)
    for(const fault of ['dns','wrapped']){
        mode=fault;const before=localChecks
        const result=await svc.prepareForPlay()
        assert.equal(result.ok,true,result.message);assert.match(result.message,/cópia local verificada/i)
        assert.equal(localChecks,before+1);assert.equal(svc.snapshot().stage,'local-verified')
        assert.deepEqual(await fs.readFile(receipt),oldReceipt);assert.deepEqual(await fs.readFile(channelState),oldState)
    }
    // Manual "install" cannot claim that it installed an update without talking to the channel.
    mode='dns';let before=localChecks
    assert.equal((await svc.apply()).ok,false);assert.equal(localChecks,before)
    for(const fault of ['tls','io','unknown','http','bad','older','reused','redirect','body','blob','sha','cancel']){
        mode=fault;stop=new AbortController();before=localChecks
        const result=await svc.prepareForPlay({signal:stop.signal})
        assert.equal(result.ok,false,fault+': '+result.message);assert.equal(localChecks,before,fault)
        assert.equal(await fs.readFile(localJar,'utf8'),payload);assert.deepEqual(await fs.readFile(receipt),oldReceipt)
        assert.deepEqual(await fs.readFile(channelState),oldState)
    }
    const calls=transportCalls
    assert.equal((await svc.prepareForPlay({cacheOnly:true})).ok,true)
    assert.equal(transportCalls,calls,'pedido explícito de cache não consulta DNS, índice nem arquivos')
    mode='dns'
    await fs.writeFile(localJar,'editado')
    const failed=await svc.prepareForPlay();assert.equal(failed.ok,false);assert.match(failed.message,/incompleta/)
    await fs.unlink(localJar);assert.equal((await svc.prepareForPlay()).ok,false)
    mode='ok';assert.equal((await svc.prepareForPlay()).ok,true)
    assert.equal(await fs.readFile(localJar,'utf8'),payload)
})
