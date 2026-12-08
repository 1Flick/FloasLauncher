'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { ensureLunarInstance, identifyLunarInstance, makeInstanceTools, readState:productionRead } = require('../app/lunar/instance.cjs')
const {createHash}=require('node:crypto')
const {policy:installedPolicy, exact:auditedBuild}=require('../app/lunar/client-choices.cjs')

const client = 'MouseTweaks-forge-mc1.20.1-2.25.1.jar'
const library = 'CreativeCore_FORGE_v2.12.42_mc1.20.1.jar'
const payload = Buffer.from([0, 255, 10, 17])
const digest=createHash('sha256').update(payload).digest('hex')
const policy={format:1,mods:[
    {filename:client,sha256:digest,name:'Mouse Tweaks',category:'Interface',classification:'Cliente opcional',optional:true,reason:'Muda apenas os controles do inventário.'},
    {filename:library,sha256:digest,name:'CreativeCore',category:'Biblioteca',classification:'Obrigatório',optional:false,reason:'Biblioteca usada por outros mods do pack.'}
]}
const {readState,toggleMod}=makeInstanceTools(policy)

test('a política distribuída libera os treze mods escolhidos pela build e protege o BubbleChat', () => {
    const optionalIds = [
        'floasanimram', 'fastjei', 'arcane_anvil_fixer', 'quick_pack', 'lightercitadel', 'kerria',
        'bons_and_furious', 'ixeris', 'badoptimizations', 'flerovium', 'smoothmovement', 'packetfixer',
        'ultraoptimizer'
    ]
    for (const id of optionalIds) {
        const matches = installedPolicy.mods.filter(row => row.modId === id)
        assert.equal(matches.length, 1, id)
        const [row] = matches
        assert.equal(auditedBuild(row.filename, row.sha256)?.optional, true, id)
        assert.equal(auditedBuild(row.filename, '0'.repeat(64)), null, id)
    }
    const bubble = installedPolicy.mods.filter(row => /^BubbleChat-/i.test(row.filename))
    assert.equal(bubble.length, 1)
    assert.equal(auditedBuild(bubble[0].filename, bubble[0].sha256)?.optional, false)
})

async function fixture(t) {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'lunar-fixture-')))
    t.after(() => fs.rm(root, { recursive: true, force: true }))
    const mods = path.join(root, 'mods')
    await ensureLunarInstance(root)
    const manifest=path.join(root,'floas-instance.json')
    const json=JSON.parse(await fs.readFile(manifest,'utf8'))
    json.name='Lunar T3 de teste';json.doNotExport='segredo-de-teste'
    const save = () => fs.writeFile(manifest,JSON.stringify(json))
    await save()
    await fs.writeFile(path.join(root,'.floas-smp-managed.json'),JSON.stringify({format:1,id:'floas-smp',files:[{path:'mods/'+client,sha256:digest}]}))
    await fs.writeFile(path.join(mods, client), payload)
    await fs.writeFile(path.join(mods, library), 'obrigatório')
    return { root, mods, json, save, manifest }
}

test('inventário real do diretório, descrição amigável e privacidade do perfil', async t => {
    const { root, mods } = await fixture(t)
    await fs.mkdir(path.join(mods, 'diretorio.jar'))
    await fs.writeFile(path.join(mods, 'nota.txt'), '')
    await fs.writeFile(path.join(mods, 'OutraLib-forge-2.0.jar.disabled'), '')
    const state = await readState(root)
    assert.deepEqual(state.instance, { name: 'Lunar T3 de teste', path: root, minecraft: '1.20.1', loader: 'Forge 47.4.28' })
    assert.equal(state.mods.length, 3)
    assert.deepEqual(state.mods[0], { id: client, name: 'Mouse Tweaks', filename: client, enabled: true, optional: true, optionalBuild: true, clientOnly: false, category: 'Interface',classification:'Cliente opcional',reason:policy.mods[0].reason,guard:'' })
    assert.equal(state.mods.find(x=>x.id===library).reason,policy.mods[1].reason)
    assert.match(state.mods.find(x=>!x.enabled).reason,/fora do catálogo/i)
    assert.equal(state.mods.find(m => !m.enabled).name, 'Outra Lib')
    assert.ok(!JSON.stringify(state).includes('segredo-de-teste'))
})

test('troca persistente, reversível e idempotente, sem alterar o manifesto ou os bytes', async t => {
    const { root, mods, manifest } = await fixture(t)
    const before = await fs.readFile(manifest)
    const off = await toggleMod(root, client, false)
    assert.equal(off.error, undefined)
    assert.deepEqual(await fs.readFile(path.join(mods, client + '.disabled')), payload)
    await assert.rejects(fs.stat(path.join(mods, client)), { code: 'ENOENT' })
    assert.equal((await readState(root)).mods[0].enabled, false)
    assert.equal((await toggleMod(root, client, false)).error, undefined)
    const on = await toggleMod(root, client, true)
    assert.equal(on.mods[0].enabled, true)
    await assert.rejects(fs.stat(path.join(mods, client + '.disabled')), { code: 'ENOENT' })
    assert.deepEqual(await fs.readFile(path.join(mods, client)), payload)
    assert.deepEqual(await fs.readFile(manifest), before)
})

test('operações simultâneas pela janela são serializadas', async t => {
    const { root } = await fixture(t)
    const states = await Promise.all([false, true, false, true].map(v => toggleMod(root, client, v)))
    assert.ok(states.every(s => !s.error))
    assert.deepEqual(states.map(s => s.mods[0].enabled), [false, true, false, true])
})

test('IDs não confiáveis, bibliotecas e booleanos inválidos não alteram arquivos', async t => {
    const { root, mods } = await fixture(t)
    for (const [id, value] of [[library, false], ['../floas-instance.json', false], [client, 'false']]) {
        assert.ok((await toggleMod(root, id, value)).error)
    }
    assert.deepEqual((await fs.readdir(mods)).sort(), [client, library].sort())
    assert.equal(await fs.readFile(path.join(mods, library), 'utf8'), 'obrigatório')
})

test('colisão entre ativo e desativado não sobrescreve nem apaga arquivos', async t => {
    const { root, mods } = await fixture(t)
    await fs.writeFile(path.join(mods, client + '.disabled'), 'backup')
    const state = await toggleMod(root, client, false)
    assert.ok(state.error)
    assert.equal(state.mods.find(m => m.id === client).optional, false)
    assert.equal(await fs.readFile(path.join(mods, client + '.disabled'), 'utf8'), 'backup')
    assert.deepEqual(await fs.readFile(path.join(mods, client)), payload)
})

test('hash de build obrigatório, pasta sem marcador de instalação e jogo incompatível bloqueiam',async t=>{
    const {root,mods,json,save}=await fixture(t)
    assert.equal((await productionRead(root)).mods.find(m=>m.id===client).optional,false)
    await fs.writeFile(path.join(mods,client),'arquivo modificado fora do launcher')
    assert.equal((await readState(root)).mods.find(m=>m.id===client).optional,false)
    await fs.writeFile(path.join(mods,client),payload)
    await fs.unlink(path.join(root,'.floas-smp-managed.json'))
    assert.equal((await readState(root)).mods.find(m=>m.id===client).optional,false)
    json.minecraft='1.19.4';await save()
    assert.equal((await readState(root)).instance,null)
})
test('provisiona o perfil nativo de forma idempotente e nunca adota uma pasta alheia',async t=>{
    const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'lunar-init-')))
    t.after(()=>fs.rm(dir,{recursive:true,force:true}))
    const root=path.join(dir,'jogo','temporada-3')
    const instance=await ensureLunarInstance(root)
    assert.deepEqual(await identifyLunarInstance(root),instance)
    assert.deepEqual(await ensureLunarInstance(root),instance)
    assert.deepEqual((await fs.readdir(root)).sort(),['config','floas-instance.json','mods','resourcepacks'])
    assert.deepEqual((await readState(root)).mods,[])
    const other=path.join(dir,'pessoal');await fs.mkdir(other);await fs.writeFile(path.join(other,'meu.txt'),'preservar')
    await assert.rejects(ensureLunarInstance(other),/já contém/)
    assert.deepEqual(await fs.readdir(other),['meu.txt'])
})

test('junction/link para uma pasta de mods fora do perfil é rejeitado', async t => {
    const { root, mods } = await fixture(t)
    const elsewhere = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'lunar-link-')))
    t.after(() => fs.rm(elsewhere, { recursive: true, force: true }))
    await fs.rename(mods, path.join(root, 'mods-original'))
    await fs.symlink(elsewhere, mods, process.platform === 'win32' ? 'junction' : 'dir')
    assert.ok((await readState(root)).error)
    assert.ok((await toggleMod(root, client, false)).error)
    assert.deepEqual(await fs.readdir(elsewhere), [])
})

test('perfil em uso ou lock externo: recusa o toggle e mantém o lock, recibo e bytes',async t=>{
    const {root,mods}=await fixture(t),p=path.join(mods,client),lock=path.join(root,'.floas-smp-update')
    const receipt=await fs.readFile(path.join(root,'.floas-smp-managed.json'))
    for(const isBusy of [()=>true,(()=>{let n=0;return ()=>++n===2})()]){
        assert.match((await toggleMod(root,client,false,isBusy)).error,/jogo|uso/i)
        assert.deepEqual(await fs.readFile(p),payload)
        await assert.rejects(fs.access(p+'.disabled'),{code:'ENOENT'})
    }
    await fs.mkdir(lock);await fs.writeFile(path.join(lock,'journal.json'),'fixture do instalador')
    assert.equal((await readState(root)).mods.find(v=>v.id===client).optional,false)
    assert.match((await toggleMod(root,client,false)).error,/atualização/i)
    assert.equal(await fs.readFile(path.join(lock,'journal.json'),'utf8'),'fixture do instalador')
    assert.deepEqual(await fs.readFile(p),payload);assert.deepEqual(await fs.readFile(path.join(root,'.floas-smp-managed.json')),receipt)
})

test('família com outra versão, ledger ambíguo, hard link ou política malformada nunca habilita troca',async t=>{
    const {root,mods}=await fixture(t),p=path.join(mods,client),v=path.join(mods,'MouseTweaks-forge-1.20.1-2.25.2.jar')
    await fs.writeFile(v,'outra versão');assert.match((await toggleMod(root,client,false)).error,/conflit/i);await fs.unlink(v)
    const receipt=path.join(root,'.floas-smp-managed.json'),orig=await fs.readFile(receipt),j=JSON.parse(orig);j.files.push({...j.files[0]})
    await fs.writeFile(receipt,JSON.stringify(j));assert.match((await toggleMod(root,client,false)).error,/recibo/i);await fs.writeFile(receipt,orig)
    const alias=path.join(root,'alias-bytes');await fs.link(p,alias)
    assert.equal((await readState(root)).mods.find(m=>m.id===client).optional,false)
    await fs.unlink(alias);assert.equal((await readState(root)).mods.find(m=>m.id===client).optional,true)
    assert.equal((await makeInstanceTools({format:1,mods:[policy.mods[0],policy.mods[0]]}).readState(root)).mods.find(m=>m.id===client).optional,false)
    assert.deepEqual(await fs.readFile(p),payload)
})

test('mudança de conteúdo após inventário quente não autoriza alterar arquivo de mesmo tamanho',async t=>{
    const {root,mods}=await fixture(t),p=path.join(mods,client)
    assert.equal((await readState(root)).mods[0].optional,true)
    const st=await fs.stat(p);await fs.writeFile(p,Buffer.from([1,2,3,4]));await fs.utimes(p,st.atime,st.mtime)
    assert.match((await toggleMod(root,client,false)).error,/auditado/i)
    assert.deepEqual(await fs.readFile(p),Buffer.from([1,2,3,4]))
})

test('preferência .jar.disabled sobrevive ao sync por arquivo e à validação offline sem baixar/reativar',async t=>{
    const {installFiles,verifyInstalled}=require('../app/lunar/pack-files.cjs')
    const {root,mods}=await fixture(t)
    assert.equal((await toggleMod(root,client,false)).error,undefined)
    const manifest={format:2,id:'floas-smp',minecraft:'1.20.1',loader:'forge-47.4.28',version:'fixture-1',configFiles:[],
        files:[{path:'mods/'+client,size:payload.length,sha256:digest,url:'https://fixture.example.org/build.bin'}]}
    let requests=0
    const result=await installFiles(manifest,root,{fetchImpl:async()=>{requests++;throw Error('Transferência inesperada')}})
    assert.equal(result.downloadedFiles,0);assert.equal(requests,0)
    assert.equal(await verifyInstalled(root),true)
    assert.deepEqual(await fs.readFile(path.join(mods,client+'.disabled')),payload)
    await assert.rejects(fs.access(path.join(mods,client)),{code:'ENOENT'})
    assert.equal((await toggleMod(root,client,true)).error,undefined)
    assert.deepEqual(await fs.readFile(path.join(mods,client)),payload)
})

test('sem perfil, manifesto corrompido ou ausente resultam em estado recuperável', async t => {
    const { root, manifest } = await fixture(t)
    for (const p of [undefined, null, 'pasta-relativa']) {
        const state = await readState(p)
        assert.equal(state.instance, null)
        assert.deepEqual(state.mods, [])
        assert.ok(state.error)
    }
    await fs.writeFile(manifest, '{')
    assert.ok((await readState(root)).error)
    await fs.unlink(manifest)
    assert.ok((await readState(root)).error)
})

test('catálogo distribuído da T3 tem 232 nomes exclusivos com SHA, classificação e motivo',()=>{
    const c=require('../app/lunar/mod-catalog-t3.json')
    assert.equal(c.format,1);assert.equal(c.mods.length,232)
    assert.equal(new Set(c.mods.map(m=>m.filename.toLowerCase())).size,c.mods.length)
    for(const m of c.mods){
        assert.match(m.filename,/^[^/\\:\x00-\x1f]+\.jar$/i);assert.match(m.sha256,/^[a-f0-9]{64}$/)
        assert.equal(typeof m.optional,'boolean')
        for(const k of ['name','category','classification','reason'])assert.ok(typeof m[k]==='string'&&m[k].trim(),m.filename+': '+k)
    }
    assert.ok(c.mods.some(m=>m.optional)&&c.mods.some(m=>!m.optional))
})
