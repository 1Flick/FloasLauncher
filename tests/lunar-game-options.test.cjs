'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const {gameSettings,saveGameSettings,openFolder,runtimeInfo} = require('../app/lunar/game-options.cjs')

async function fixture(t){
    const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'lunar-game-options-')))
    t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:3}))
    await require('../app/lunar/instance.cjs').ensureLunarInstance(root)
    return {root,file:path.join(root,'options.txt')}
}
const sample={fullscreen:true,renderDistance:16,masterVolume:.25}
test('opções reais: preserva BOM, CRLF, comentários, campos do modpack e aceita zero para volume',async t=>{
    const {root,file}=await fixture(t)
    await fs.writeFile(file,'\uFEFFversion:3465\r\nmod:valor:extra\r\nfullscreen:false\r\nrenderDistance:8\r\n# uma nota\r\nsoundCategory_master:1.0\r\n')
    const first=await gameSettings(root)
    assert.equal(first.ok,true); assert.equal(first.renderDistance,8)
    assert.equal((await saveGameSettings(root,{...sample,masterVolume:0,revision:first.revision})).ok,true)
    assert.equal(await fs.readFile(file,'utf8'),'\uFEFFversion:3465\r\nmod:valor:extra\r\nfullscreen:true\r\nrenderDistance:16\r\n# uma nota\r\nsoundCategory_master:0\r\n')
    assert.equal((await gameSettings(root)).masterVolume,0)
})
test('arquivo inexistente tem padrões, só é criado ao salvar e a revisão protege de alterações externas',async t=>{
    const {root,file}=await fixture(t)
    const empty=await gameSettings(root);assert.equal(empty.revision,'new')
    await assert.rejects(fs.stat(file),{code:'ENOENT'})
    assert.equal((await saveGameSettings(root,{...sample,revision:'new'})).ok,true)
    const old=(await gameSettings(root)).revision
    await fs.appendFile(file,'someModKeep:true\n')
    const before=await fs.readFile(file)
    assert.equal((await saveGameSettings(root,{...sample,revision:old})).ok,false)
    assert.deepEqual(await fs.readFile(file),before)
})
test('rejeita dados inválidos, jogo aberto e gravação fora de uma pasta de perfil',async t=>{
    const {root,file}=await fixture(t)
    for(const values of [{...sample,renderDistance:100},{...sample,masterVolume:NaN},{...sample,fullscreen:'true'}]) assert.equal((await saveGameSettings(root,values)).ok,false)
    assert.equal((await saveGameSettings(root,sample,{isBusy:async()=>true})).ok,false)
    await assert.rejects(fs.stat(file),{code:'ENOENT'})
    assert.equal((await gameSettings('relative')).ok,false)
    await fs.unlink(path.join(root,'floas-instance.json'))
    assert.equal((await saveGameSettings(root,sample)).ok,false)
})
test('atalhos só abrem as pastas locais permitidas; diagnóstico informa RAM do perfil sem dados privados',async t=>{
    const {root}=await fixture(t);const calls=[]
    const shell={openPath:async f=>{calls.push(f);return ''}}
    assert.equal((await openFolder(root,'mods',shell)).ok,true)
    assert.equal((await openFolder(root,'screenshots',shell)).ok,false)
    assert.equal((await openFolder(root,'../',shell)).ok,false)
    assert.deepEqual(calls,[path.join(root,'mods')])
    const info=await runtimeInfo(root,'vTeste');assert.equal(info.memoryProfile,'Gerenciada pelo launcher');assert.equal(info.version,'vTeste')
    assert.ok(info.memoryGiB>0)
})
