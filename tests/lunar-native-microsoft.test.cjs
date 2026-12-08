'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {EventEmitter}=require('node:events')
const {randomBytes,randomUUID}=require('node:crypto')
const {authorizeNative}=require('../app/lunar/native-microsoft.cjs')
const redirect='https://login.microsoftonline.com/common/oauth2/nativeclient'
const startURL='https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize'

function input(){
    const state=randomBytes(32).toString('base64url'),u=new URL(startURL)
    u.search=new URLSearchParams({client_id:randomUUID(),scope:'XboxLive.signin',prompt:'select_account',response_type:'code',
        response_mode:'query',state,redirect_uri:redirect,code_challenge_method:'S256',code_challenge:randomBytes(32).toString('base64url')})
    return {authorizeUrl:u.href,redirect,state,parent:Object.assign(new EventEmitter(),{isDestroyed:()=>false})}
}
function transport(params=input()){
    let partition,sessionOptions,win
    const deleted=[]
    const ses=Object.assign(new EventEmitter(),{
        setPermissionRequestHandler(fn){this.request=fn},setPermissionCheckHandler(fn){this.check=fn},setDevicePermissionHandler(fn){this.device=fn},
        async clearStorageData(){deleted.push('storage')},async clearCache(){deleted.push('cache')},
        async clearAuthCache(){deleted.push('auth')},async closeAllConnections(){deleted.push('connections')}
    })
    class Window extends EventEmitter{
        constructor(options){super();this.options=options;this.destroyed=false;win=this;this.titles=[]
            // No executeJavaScript, injection, input hooks, cookies, history APIs or real network provided.
            this.webContents=Object.assign(new EventEmitter(),{setWindowOpenHandler(fn){this.popups=fn}})}
        isDestroyed(){return this.destroyed}
        destroy(){this.destroyed=true;this.emit('closed')}
        async loadURL(u){this.loaded=u}
        removeMenu(){this.menuRemoved=true}
        setTitle(s){this.titles.push(s)}
        show(){this.shown=true}
    }
    const electron={session:{fromPartition(p,o){partition=p;sessionOptions=o;return ses}},BrowserWindow:Window}
    const promise=authorizeNative(params,electron)
    return {win,promise,ses,partition,sessionOptions,deleted,params}
}
function event(overrides={}){return {isMainFrame:true,blocked:false,preventDefault(){this.blocked=true},...overrides}}
const callback=(params,extra={})=>redirect+'?'+new URLSearchParams({code:'one-time-fixture',state:params.state,...extra})

test('somente a janela isolada em domínio oficial recebe o OAuth; callback aceita state único e limpa a sessão',async()=>{
    const {win,promise,ses,partition,sessionOptions,params,deleted}=transport(),w=win.webContents,p=win.options.webPreferences
    assert.equal(p.session,ses);assert.equal(p.sandbox,true);assert.equal(p.contextIsolation,true);assert.equal(p.webSecurity,true)
    for(const k of ['devTools','nodeIntegration','nodeIntegrationInWorker','nodeIntegrationInSubFrames','webviewTag','allowRunningInsecureContent'])assert.equal(p[k],false)
    assert.equal(p.preload,undefined);assert.equal(win.options.frame,true);assert.equal(win.options.show,false)
    assert.ok(!partition.startsWith('persist:'));assert.equal(sessionOptions.cache,false);assert.equal(win.loaded,params.authorizeUrl)
    assert.equal(ses.check(),false);assert.equal(ses.device(),false);assert.deepEqual(w.popups(),{action:'deny'})
    const sub=event({isMainFrame:false})
    // Object spread copies values; define a getter after construction to verify non-observation.
    Object.defineProperty(sub,'url',{get:()=>{throw Error('Subframe observado')}})
    w.emit('will-redirect',sub)
    w.emit('did-fail-load',event(),-105,'private error','https://unrelated.invalid',false)
    assert.equal(win.destroyed,false)
    for(const h of ['login.live.com','account.live.com','mysignins.microsoft.com']){
        const e=event({url:'https://'+h+'/check?private-data=do-not-show'})
        w.emit('will-frame-navigate',e);assert.equal(e.blocked,false)
        w.emit('did-navigate',event(),e.url,200)
        assert.equal(win.titles.at(-1),'Microsoft • '+h)
    }
    const title=event();win.emit('page-title-updated',title,'Login falso');assert.equal(title.blocked,true)
    win.emit('ready-to-show');assert.equal(win.shown,true)
    const e=event({url:callback(params)});w.emit('will-redirect',e)
    assert.equal(e.blocked,true);assert.deepEqual(await promise,{code:'one-time-fixture',redirect})
    assert.equal(win.destroyed,true);assert.deepEqual(deleted.sort(),['auth','cache','connections','storage'])
    assert.equal(params.parent.listenerCount('closed'),0);assert.equal(ses.listenerCount('will-download'),0)
})

test('não aceita origem parecida, porta estranha, protocolos externos, nem callback de subframe',async()=>{
    for(const url of ['https://login.microsoftonline.com.evil.invalid/common/oauth2/nativeclient',
        'https://login.live.com@outside.invalid/', 'https://login.live.com:5443/', 'http://login.live.com/', 'file:///tmp/local']){
        const {win,promise,params}=transport(),w=win.webContents
        w.emit('will-redirect',event({isMainFrame:false,url:callback(params)}));assert.equal(win.destroyed,false)
        const e=event({url});w.emit('will-redirect',e);await assert.rejects(promise,/fora dos domínios/);assert.equal(e.blocked,true)
    }
})
test('erro do provedor, state errado, code duplicado, state duplicado e fragmentos nunca são aceitos nem registrados',async()=>{
    for(const caseName of ['denied','state','duplicate-state','duplicate-code','missing-code','both','fragment']){
        const {win,promise,params}=transport()
        let u=callback(params)
        if(caseName==='denied')u=redirect+'?'+new URLSearchParams({state:params.state,error:'access_denied',error_description:'do-not-echo'})
        if(caseName==='state')u=callback(params,{state:'invalid-do-not-echo'})
        if(caseName==='duplicate-state')u+='&state='+params.state
        if(caseName==='duplicate-code')u+='&code=extra'
        if(caseName==='missing-code')u=redirect+'?state='+params.state
        if(caseName==='both')u+='&error=bad'
        if(caseName==='fragment')u+='#sensitive'
        win.webContents.emit('will-navigate',event({url:u}))
        await assert.rejects(promise,e=>e.expected&&!e.message.includes('do-not-echo')&&!e.message.includes('one-time-fixture'))
        assert.ok(win.destroyed)
    }
})
test('local de retorno precisa ser exato; usuário, janela pai, timeout e falha principal encerram a interação',async()=>{
    for(const source of ['close','parent','abort','timeout','main-error','renderer-gone']){
        const ctrl=new AbortController(),params={...input(),signal:ctrl.signal}
        const {win,promise,deleted}=transport(params)
        win.webContents.emit('will-redirect',event({url:callback(params).replace('nativeclient?','nativeclient/extra?')}))
        assert.equal(win.destroyed,false)
        if(source==='close')win.destroy()
        if(source==='parent')params.parent.emit('closed')
        if(source==='abort')ctrl.abort()
        if(source==='timeout')ctrl.abort(new DOMException('private','TimeoutError'))
        if(source==='main-error')win.webContents.emit('did-fail-load',event(),-105,'network','https://private.invalid/',true)
        if(source==='renderer-gone')win.webContents.emit('render-process-gone')
        await assert.rejects(promise,e=>e.expected&&!e.message.includes('private'));assert.equal(win.destroyed,true);assert.equal(deleted.length,4)
    }
})
test('rejeita parâmetros iniciais adulterados antes mesmo de criar sessão ou janela',async()=>{
    for(const k of ['redirect','auth','state','secret','pkce','scope']){
        const p=input(),u=new URL(p.authorizeUrl)
        if(k==='redirect')p.redirect='http://localhost'
        if(k==='auth')u.hostname='notmicrosoft.invalid'
        if(k==='state')u.searchParams.set('state','wrong')
        if(k==='secret')u.searchParams.set('client_secret','never')
        if(k==='pkce')u.searchParams.delete('code_challenge_method')
        if(k==='scope')u.searchParams.set('scope','Mail.Read')
        p.authorizeUrl=u.href
        const fake=transport(p)
        await assert.rejects(fake.promise,/inválida/);assert.equal(fake.win,undefined);assert.equal(fake.partition,undefined)
    }
})
