'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {crc32,deflateRawSync} = require('node:zlib')
const {inspectPack,installPack,isManagedProfile} = require('../app/lunar/pack-install.cjs')

// Local ZIP fixtures; never use a real mod, network, account or registered profile.
function archive(input) {
    const body = [], table = []
    let pos = 0, centralSize=0
    for (const [name,content,over={}] of input) {
        const n = Buffer.from(name), raw=Buffer.from(content), payload = over.deflate ? deflateRawSync(raw) : raw
        const method = over.deflate ? 8 : 0, crc=over.crc ?? crc32(raw)
        const local=Buffer.alloc(30), central=Buffer.alloc(46)
        local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20,4); local.writeUInt16LE(0x800,6); local.writeUInt16LE(method,8)
        local.writeUInt32LE(crc,14); local.writeUInt32LE(payload.length,18); local.writeUInt32LE(raw.length,22); local.writeUInt16LE(n.length,26)
        central.writeUInt32LE(0x02014b50); central.writeUInt16LE(0x0314,4); central.writeUInt16LE(20,6)
        central.writeUInt16LE(0x800,8); central.writeUInt16LE(method,10); central.writeUInt32LE(crc,16)
        central.writeUInt32LE(payload.length,20); central.writeUInt32LE(over.expanded ?? raw.length,24)
        central.writeUInt16LE(n.length,28); central.writeUInt32LE(over.attrs ?? (0x81a4 * 65536),38); central.writeUInt32LE(pos,42)
        body.push(local,n,payload); table.push(central,n)
        pos += local.length+n.length+payload.length; centralSize += central.length+n.length
    }
    const end = Buffer.alloc(22)
    end.writeUInt32LE(0x06054b50); end.writeUInt16LE(input.length,8); end.writeUInt16LE(input.length,10)
    end.writeUInt32LE(centralSize,12); end.writeUInt32LE(pos,16)
    return Buffer.concat([...body,...table,end])
}
const META=['lunar-pack.json',JSON.stringify({format:1,id:'lunar-smp-t3',minecraft:'1.20.1',loader:'forge-47.4.28'})]
const LOCAL='config/appleskin-client.toml'
const mod='mods/Example-1.0.jar'
const marker='.lunar-smp-managed.json'
const lock='.lunar-smp-update'
async function fixture(t) {
    const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'lunar-pack-')))
    t.after(()=>fs.rm(dir,{recursive:true,force:true}))
    const root=path.join(dir,'perfil')
    await fs.mkdir(root)
    const zip=path.join(dir,'pacote.zip')
    const put=(...entries)=>fs.writeFile(zip,archive([META,...entries]))
    const at=n=>path.join(root,...n.split('/'))
    const read=n=>fs.readFile(at(n),'utf8')
    const write=async(n,bytes)=>{await fs.mkdir(path.dirname(at(n)),{recursive:true});await fs.writeFile(at(n),bytes)}
    const profile=JSON.stringify({format:1,id:'lunar-smp-t3',minecraft:'1.20.1',loader:'forge-47.4.28'})
    await write('lunar-instance.json',profile)
    return {dir,root,zip,put,read,write,at,profile}
}

test('instala de verdade em perfil vazio; progresso e entrada determinísticos',async t=>{
    const f=await fixture(t)
    assert.equal(await isManagedProfile(f.root),false)
    await f.put([mod,'primeiro mod',{deflate:true}],[LOCAL,'v1'],['resourcepacks/Lunar.zip','textura'])
    assert.deepEqual(await inspectPack(f.zip),{type:'lunar',minecraft:'1.20.1',loader:'forge-47.4.28',files:3})
    const progress=[]
    assert.deepEqual(await installPack(f.zip,f.root,p=>progress.push(p)),{type:'lunar',installed:3,updated:0,removed:0,preserved:0})
    assert.equal(await f.read(mod),'primeiro mod')
    assert.equal(await f.read('lunar-instance.json'),f.profile)
    assert.equal(await isManagedProfile(f.root),true)
    assert.deepEqual(progress.map(p=>p.phase),['staging','staging','staging','applying','applying','applying'])
    assert.equal((await installPack(f.zip,f.root)).preserved,3)
    assert.equal(JSON.parse(await f.read(marker)).files.length,3)
})

test('atualiza, conserva .disabled em nova versão e remove só obsoletos gerenciados',async t=>{
    const f=await fixture(t)
    await f.put([mod,'v1'],['shaderpacks/A.zip','A'],[LOCAL,'v1'])
    await installPack(f.zip,f.root)
    await fs.rename(f.at(mod),f.at(mod+'.disabled'))
    await f.write('shaderpacks/Pessoal.zip','pessoal')
    await f.write('saves/mundo/level.dat','salvo')
    const newMod='mods/Example-1.1.jar'
    await f.put([newMod,'v2'],[LOCAL,'v2'])
    const got=await installPack(f.zip,f.root)
    assert.deepEqual(got,{type:'lunar',installed:1,updated:1,removed:2,preserved:0})
    assert.equal(await f.read(newMod+'.disabled'),'v2')
    for(const file of [mod+'.disabled',newMod,'shaderpacks/A.zip']) await assert.rejects(f.read(file),{code:'ENOENT'})
    assert.equal(await f.read(LOCAL),'v2')
    assert.equal(await f.read('saves/mundo/level.dat'),'salvo')
    assert.equal(await f.read('shaderpacks/Pessoal.zip'),'pessoal')
    await f.put([newMod,'v3'])
    await installPack(f.zip,f.root)
    assert.equal(await f.read(newMod+'.disabled'),'v3')
})

test('config local editada/pessoal nunca é sobrescrita nem adotada para limpeza futura',async t=>{
    const f=await fixture(t)
    await f.write('config/oculus.properties','do jogador')
    await f.put([mod,'a'],[LOCAL,'padrão'],['config/oculus.properties','nova'])
    await installPack(f.zip,f.root)
    await f.write(LOCAL,'ajuste do jogador')
    await f.put([mod,'b'],[LOCAL,'outra'],['config/oculus.properties','novíssima'])
    await installPack(f.zip,f.root)
    assert.equal(await f.read(LOCAL),'ajuste do jogador')
    assert.equal(await f.read('config/oculus.properties'),'do jogador')
    assert.deepEqual(JSON.parse(await f.read(marker)).files.map(f=>f.path),[mod])
    await f.put([mod,'b'])
    await installPack(f.zip,f.root)
    assert.equal(await f.read(LOCAL),'ajuste do jogador')
})

test('migra jar local idêntico sem reescrever; próxima versão preserva .disabled, diferença bloqueia',async t=>{
    const f=await fixture(t); await f.write(mod,'manual')
    await f.put([mod,'outro'])
    await assert.rejects(installPack(f.zip,f.root),/nunca gerenciado/)
    assert.equal(await f.read(mod),'manual')
    assert.equal(await isManagedProfile(f.root),false)
    await fs.rename(f.at(mod),f.at(mod+'.disabled'))
    const original=await fs.stat(f.at(mod+'.disabled'),{bigint:true})
    await f.put([mod,'manual'])
    assert.equal((await installPack(f.zip,f.root)).preserved,1)
    assert.equal(JSON.parse(await f.read(marker)).files[0].path,mod)
    const migrated=await fs.stat(f.at(mod+'.disabled'),{bigint:true})
    assert.equal(migrated.ino,original.ino);assert.equal(migrated.mtimeNs,original.mtimeNs)
    await f.put(['mods/Example-1.1.jar','nova'])
    await installPack(f.zip,f.root)
    assert.equal(await f.read('mods/Example-1.1.jar.disabled'),'nova')
    await assert.rejects(f.read(mod+'.disabled'),{code:'ENOENT'})
    await f.write('mods/Example-1.2.jar','meu arquivo')
    await f.put(['mods/Example-1.3.jar','mais nova'])
    await assert.rejects(installPack(f.zip,f.root),/outra versão/)
})

test('configFiles autoriza caminhos precisos, conserva edição e permite remover somente antiga gerenciada',async t=>{
    const f=await fixture(t)
    const a='config/alexsmobs/creatures/habilidades.json', b='defaultconfigs/batalha/configuracao.toml'
    const first = ['lunar-pack.json',JSON.stringify({...JSON.parse(META[1]),configFiles:[a,b]})]
    await fs.writeFile(f.zip,archive([first,[mod,'a'],['config/alexsmobs/','',{attrs:0x41ed*65536}], [a,'{"vida":30}'],[b,'dificuldade = 2']]))
    await installPack(f.zip,f.root)
    assert.deepEqual(JSON.parse(await f.read(marker)).configFiles,[a,b])
    await f.write(a,'{"vida":80}')
    const second = ['lunar-pack.json',JSON.stringify({...JSON.parse(META[1]),configFiles:[a]})]
    await fs.writeFile(f.zip,archive([second,[mod,'a'],[a,'{"vida":35}']]))
    await installPack(f.zip,f.root)
    assert.equal(await f.read(a),'{"vida":80}')
    await assert.rejects(f.read(b),{code:'ENOENT'})
    assert.deepEqual(JSON.parse(await f.read(marker)).configFiles,[])
})

test('configFiles não autoriza credenciais, scripts, binários, fora da pasta ou permissões latentes',async t=>{
    const f=await fixture(t)
    const run=async (list,entries)=>{
        const hdr=['lunar-pack.json',JSON.stringify({...JSON.parse(META[1]),configFiles:list})]
        await fs.writeFile(f.zip,archive([hdr,[mod,'a'],...entries]))
        await assert.rejects(installPack(f.zip,f.root)); assert.equal(await isManagedProfile(f.root),false)
    }
    for (const rel of ['config/mytokens.json','config/servers.json','config/logins/credentials.json','config/kubejs/recipes.cfg',
        'config/run.exe','saves/config.toml','config/../config/O.cfg','config/MyMod/private_key.json']){
        await run([rel],[[rel,'ok']])
    }
    for(const body of ['{"api_key":"fixture"}','{"serverAddress":"servidor.invalid"}','password=fixture',
        '{"shellCommand":"fixture"}',Buffer.from([255,0,44])]){
        await run(['config/mypack/skin.json'],[['config/mypack/skin.json',body]])
    }
    await run(['config/mypack/skin.json'],[])
    await run(['config/prefs.toml','config/PREFS.toml'],[['config/prefs.toml','x']])
})

test('falha durante atualização restaura todos os bytes alterados e o marcador',async t=>{
    const f=await fixture(t); await f.put([mod,'a'],[LOCAL,'padrão'])
    await installPack(f.zip,f.root); const oldMarker=await f.read(marker)
    await f.put([mod,'b'],['shaderpacks/Outro.zip','B'])
    await assert.rejects(installPack(f.zip,f.root,p=>{if(p.phase==='applying'&&p.done===2)throw Error('falha simulada')}),/falha simulada/)
    assert.equal(await f.read(mod),'a'); assert.equal(await f.read(LOCAL),'padrão')
    assert.equal(await f.read(marker),oldMarker)
    await assert.rejects(f.read('shaderpacks/Outro.zip'),{code:'ENOENT'})
    await assert.rejects(fs.stat(f.at(lock)),{code:'ENOENT'})
})

test('queda brusca anterior: falha fechada sem apagar backups; perfil incorreto idem',async t=>{
    const f=await fixture(t); await f.put([mod,'a'])
    await f.write(lock+'/backup/0','backup anterior')
    await assert.rejects(installPack(f.zip,f.root),/interrompida/)
    assert.equal(await f.read(lock+'/backup/0'),'backup anterior')
    assert.equal(await isManagedProfile(f.root),false)
    await f.write('lunar-instance.json',JSON.stringify({gameVersion:'1.18.2'}))
    await assert.rejects(installPack(f.zip,f.root),/47.4.28/)
})

test('manifesto externo sem binários é rejeitado sem gravar nada ou encaminhar a outro app',async t=>{
    const f=await fixture(t)
    await fs.writeFile(f.zip,archive([['manifest.json',JSON.stringify({files:[{id:42}]})]]))
    await assert.rejects(inspectPack(f.zip),/fora das seis pastas/)
    await assert.rejects(installPack(f.zip,f.root))
    assert.deepEqual(await fs.readdir(f.root),['lunar-instance.json'])
})

test('pasta compactada: reconhece dentro das seis raízes, instala conteúdo aprovado e conta exclusões',async t=>{
    const f=await fixture(t)
    const files=[[mod,'mod'],[LOCAL,'mostrar=true'],['config/minhapack/hud.json','{"hud":true}'],
        ['config/fancymenu/assets/logo.png','imagem'],['resourcepacks/Lua.zip','textura'],
        ['config/defaultoptions/options.txt','não implantar'],['mods/Setup.exe','não implantar'],
        ['config/minhapack/dados.json','{"password":"exemplo"}'],['config/servers.json','{}'],
        ['config/fancymenu/customization/title_screen_layout.txt','layout modificado sem auditoria']]
    await fs.writeFile(f.zip,archive(files))
    assert.deepEqual(await inspectPack(f.zip),{type:'lunar',layout:'folders',minecraft:'1.20.1',loader:'forge-47.4.28',files:5,skipped:5})
    assert.deepEqual(await installPack(f.zip,f.root),{type:'lunar',layout:'folders',installed:5,updated:0,removed:0,preserved:0,skipped:5})
    assert.equal(await f.read('config/minhapack/hud.json'),'{"hud":true}')
    assert.equal(await isManagedProfile(f.root),true)
    for(const [n] of files.slice(5)) await assert.rejects(f.read(n),{code:'ENOENT'})
    const trustedMarker=await f.read(marker)
    for (const bad of [['saves/world/level.dat','x'],['lunar-instance.json','{}'],['config/../config/Z.json','{}'],
        ['config/credenciais.link','link',{attrs:0xa1ff*65536}]]){
        await fs.writeFile(f.zip,archive([...files,bad]))
        await assert.rejects(installPack(f.zip,f.root))
        assert.equal(await f.read(marker),trustedMarker)
    }
    await fs.writeFile(f.zip,archive([['resourcepacks/somente.zip','x']]))
    await assert.rejects(inspectPack(f.zip),/pelo menos/)
})

test('recusa travessia, scripts, perfis, config desconhecida, link, bomba e colisão case-insensitive',async t=>{
    const f=await fixture(t)
    for(const bad of [
        ['../escape','x'],['mods/../escape.jar','x'],['mods/a.jar:fluxo','x'],['mods/CON.jar','x'],
        ['config/fancymenu/assets/setup.exe','x'],['config/oculus-unknown.json','x'],['lunar-instance.json','x'],
        ['config/defaultoptions/options.txt','x'],['saves/meu/level.dat','x'],['mods/B.jar','x',{attrs:0xa1ff*65536}],
        ['mods/B.jar','x',{deflate:true,expanded:1024*1024*1024}],['mods/example-1.0.jar','x']
    ]){
        await f.put([mod,'ok'],bad)
        await assert.rejects(installPack(f.zip,f.root))
        assert.deepEqual(await fs.readdir(f.root),['lunar-instance.json'])
    }
    await f.put([mod,'conteúdo corrompido',{crc:1}])
    await assert.rejects(installPack(f.zip,f.root),/CRC/)
    assert.deepEqual(await fs.readdir(f.root),['lunar-instance.json'])
})

test('não segue junction/link de destino nem sobrescreve .disabled em conflito',async t=>{
    const f=await fixture(t), outside=path.join(f.dir,'fora'); await fs.mkdir(outside)
    await fs.symlink(outside,f.at('mods'),process.platform==='win32'?'junction':'dir')
    await f.put([mod,'zip'])
    await assert.rejects(installPack(f.zip,f.root),/inseguro/)
    assert.deepEqual(await fs.readdir(outside),[])
    await fs.unlink(f.at('mods')); await f.write(mod,'ligado'); await f.write(mod+'.disabled','desligado')
    await assert.rejects(installPack(f.zip,f.root),/mesmo tempo/)
    assert.equal(await f.read(mod),'ligado');assert.equal(await f.read(mod+'.disabled'),'desligado')
})
