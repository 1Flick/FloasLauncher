'use strict'

const {randomUUID,timingSafeEqual}=require('node:crypto')

const REDIRECT='https://login.microsoftonline.com/common/oauth2/nativeclient'
const AUTH='https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize'
const HOSTS=new Set(['login.microsoftonline.com','login.live.com','account.live.com','signup.live.com',
    'account.microsoft.com','mysignins.microsoft.com','account.activedirectory.windowsazure.com'])
const failure=message=>Object.assign(new Error(message),{expected:true})
const cancelled=()=>failure('Entrada Microsoft cancelada.')
const invalid=()=>failure('Resposta de autenticação Microsoft inválida. Tente entrar novamente.')
const timedOut=()=>failure('O tempo para entrar com a Microsoft expirou. Tente novamente.')
const noLoad=()=>failure('Não foi possível carregar a página oficial da Microsoft. Verifique a conexão e tente novamente.')
const trusted=url=>url.protocol==='https:' && !url.username && !url.password && !url.port && HOSTS.has(url.hostname)
const same=(a,b)=>{const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y)}

function validateStart({authorizeUrl,redirect,state}){
    if(redirect!==REDIRECT || typeof state!=='string' || !/^[A-Za-z0-9_-]{22,128}$/.test(state))throw invalid()
    let u
    try{u=new URL(authorizeUrl)}catch{throw invalid()}
    if(!trusted(u)||u.origin+u.pathname!==AUTH||u.hash)throw invalid()
    const q=u.searchParams, one=(key)=>q.getAll(key).length===1?q.get(key):null
    const scope=(one('scope')||'').split(' ')
    if(one('redirect_uri')!==REDIRECT || one('state')!==state || one('response_type')!=='code' ||
        (q.has('response_mode')&&one('response_mode')!=='query') || one('code_challenge_method')!=='S256' ||
        !/^[A-Za-z0-9_-]{43}$/.test(one('code_challenge')||'') ||
        !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(one('client_id')||'') ||
        !scope.includes('XboxLive.signin') || scope.some(s=>!['XboxLive.signin','offline_access'].includes(s)) ||
        q.has('client_secret') || q.has('code_verifier') || q.has('request_uri') || q.has('request')) throw invalid()
    return u.href
}

/** Main-process only. There is deliberately no preload, renderer binding, or page inspection. */
async function authorizeNative(input, electron=require('electron')) {
    const start=validateStart(input),{parent,state,signal}=input
    if(signal?.aborted||parent?.isDestroyed?.())throw cancelled()
    const session=electron.session.fromPartition('lunar-ms-'+randomUUID(),{cache:false})
    const denyDownload=e=>e.preventDefault()
    let win
    try{
        session.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false))
        session.setPermissionCheckHandler(()=>false)
        session.setDevicePermissionHandler(()=>false)
        session.on('will-download',denyDownload)
        win=new electron.BrowserWindow({
            ...(parent?{parent,modal:true}:{}),title:'Microsoft • login.microsoftonline.com',
            width:610,height:750,minWidth:380,minHeight:480,frame:true,show:false,autoHideMenuBar:true,
            fullscreenable:false,backgroundColor:'#ffffff',
            webPreferences:{session,sandbox:true,contextIsolation:true,nodeIntegration:false,nodeIntegrationInWorker:false,
                nodeIntegrationInSubFrames:false,webviewTag:false,webSecurity:true,allowRunningInsecureContent:false,
                disableDialogs:true,devTools:false,spellcheck:false,navigateOnDragDrop:false}
        })
        return await new Promise((resolve,reject)=>{
            const wc=win.webContents,bindings=[]
            let done=false,timer
            const on=(sender,name,fn)=>{sender.on(name,fn);bindings.push([sender,name,fn])}
            function finish(error,value){
                if(done)return
                done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort)
                for(const [target,event,fn] of bindings)target.removeListener(event,fn)
                if(!win.isDestroyed())win.destroy()
                if(error)reject(error);else resolve(value)
            }
            const abort=()=>finish(signal?.reason?.name==='TimeoutError'?timedOut():cancelled())
            function inspect(event,raw,committed=false){
                if(done)return
                let u
                try{u=new URL(raw)}catch{}
                function deny(error){
                    if(!committed)event.preventDefault()
                    finish(error)
                }
                if(!u || !trusted(u))return deny(failure('A entrada foi interrompida: destino fora dos domínios permitidos da Microsoft.'))
                if(u.origin+u.pathname!==REDIRECT){
                    // The OS title bar shows only the committed origin, never page-supplied text or query strings.
                    if(committed)win.setTitle('Microsoft • '+u.hostname)
                    return
                }
                if(!committed)event.preventDefault()
                const q=u.searchParams
                if(u.hash || q.getAll('state').length!==1 || !same(q.get('state'),state) || (q.has('error')&&q.has('code')))return finish(invalid())
                if(q.has('error'))return finish(q.getAll('error').length===1&&q.get('error')==='access_denied'?cancelled():invalid())
                const code=q.get('code')
                if(q.getAll('code').length!==1||!code||code.length>16384||/[\x00-\x20\x7f]/.test(code))return finish(invalid())
                finish(null,{code,redirect:REDIRECT})
            }
            // Only read URLs of *main-frame* navigations, never subframe URLs, request bodies,
            // form controls, page HTML, cookies, passwords, MFA codes, or unrelated accounts.
            function willFrame(event,legacyURL,_same,legacyMain){
                if((event.isMainFrame??legacyMain)!==true)return
                inspect(event,event.url??legacyURL)
            }
            wc.setWindowOpenHandler(()=>({action:'deny'}))
            win.removeMenu()
            on(wc,'will-frame-navigate',willFrame)
            on(wc,'will-redirect',willFrame)
            on(wc,'will-navigate',(event,legacyURL)=>{if(event.isMainFrame!==false)inspect(event,event.url??legacyURL)})
            on(wc,'did-navigate',(event,url,status)=>{
                if(event.isMainFrame===false)return
                if(status>=400)return finish(noLoad())
                inspect(event,event.url??url,true)
            })
            on(wc,'did-fail-load',(_event,code,_desc,_url,isMain)=>{
                // ERR_ABORTED is also generated by Chromium during normal redirect/replacement.
                if(isMain===true&&code!==-3)finish(noLoad())
            })
            on(wc,'render-process-gone',()=>finish(noLoad()))
            on(wc,'will-attach-webview',event=>event.preventDefault())
            on(win,'page-title-updated',event=>event.preventDefault())
            on(win,'ready-to-show',()=>{if(!done)win.show()})
            on(win,'closed',()=>finish(cancelled()))
            if(parent)on(parent,'closed',()=>finish(cancelled()))
            signal?.addEventListener('abort',abort,{once:true})
            timer=setTimeout(()=>finish(timedOut()),180000)
            timer.unref?.()
            if(signal?.aborted)return abort()
            try{Promise.resolve(win.loadURL(start)).catch(e=>{if(e?.code!=='ERR_ABORTED'&&e?.errno!==-3)finish(noLoad())})}
            catch{finish(noLoad())}
        })
    }catch(e){throw e?.expected?e:noLoad()}
    finally{
        if(win&&!win.isDestroyed())win.destroy()
        session.removeListener('will-download',denyDownload)
        // Anonymous partition is never persistent or shared. Explicit deletion also
        // clears its in-memory auth cache immediately instead of waiting for app exit.
        await Promise.allSettled([()=>session.closeAllConnections(),()=>session.clearStorageData(),()=>session.clearCache(),
            ()=>session.clearAuthCache()].map(fn=>Promise.resolve().then(fn)))
    }
}

module.exports={authorizeNative}
