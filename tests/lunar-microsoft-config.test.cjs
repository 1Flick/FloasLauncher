'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),vm=require('node:vm')
const root=path.resolve(__dirname,'..')
test('a ponte oferece Microsoft e perfis locais sem segredo; não expõe recibos ou configuração de tokens',()=>{
 let api;const ipc={invoke:(...args)=>args}
 vm.runInNewContext(fs.readFileSync(path.join(root,'app/lunar/bridge.cjs'),'utf8'),{require:()=>({contextBridge:{exposeInMainWorld(name,data){assert.equal(name,'lunar');api=data}},ipcRenderer:ipc})})
 assert.equal(api.accountSignIn()[0],'lunar:sign-in');assert.equal(api.accountOffline,undefined);assert.equal(api.forgetOffline,undefined)
 assert.deepEqual(api.localProfile('login',{id:'local-1',password:'fixture'}),['lunar:local-profile','login',{id:'local-1',password:'fixture'}])
 assert.deepEqual(api.play({password:'fixture'}),['lunar:play']);assert.deepEqual(api.playInstalled({password:'fixture'}),['lunar:play','installed'])
 assert.deepEqual(api.play(),['lunar:play']);assert.deepEqual(api.playInstalled(),['lunar:play','installed'])
 assert.deepEqual(Object.keys(api).filter(k=>/MicrosoftSetup|MicrosoftConfig|MicrosoftClientId/i.test(k)),[])
 const main=fs.readFileSync(path.join(root,'index.js'),'utf8');assert.doesNotMatch(main,/handle\('(microsoft-config|microsoft-setup|export-microsoft)'/)
 assert.equal(require('../app/lunar/microsoft-login.json').clientId,'52a394c2-2284-4a97-ad09-3d6b46bdf5e4')
})
