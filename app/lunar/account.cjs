'use strict'

const http = require('node:http')
const {offlineUuid}=require('./local-identities.cjs')
const {centralAccount,centralSession,historyStore,idFor}=require('./central-accounts.cjs')
const {sessionVault,validRefresh,MONTH}=require('./session-vault.cjs')

const { randomBytes, createHash } = require('node:crypto')



const AUTH = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/'
const SCOPE = 'XboxLive.signin'
const LEGACY_ID='52a394c2-2284-4a97-ad09-3d6b46bdf5e4'
const NATIVE_REDIRECT='https://login.microsoftonline.com/common/oauth2/nativeclient'
function authMode(id){return (id||'').toLowerCase()===LEGACY_ID?'native':'system'}
function authorizeURL(clientId,redirect,state,verifier,scope){
    const u=new URL(AUTH+'authorize')
    u.search=new URLSearchParams({client_id:clientId,redirect_uri:redirect,response_type:'code',response_mode:'query',
        scope,state,prompt:'select_account',code_challenge_method:'S256',code_challenge:hash(verifier).digest('base64url')})
    return u.href
}
const MC = 'https://api.minecraftservices.com/'
const ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
const fail = message => Object.assign(new Error(message), { expected:true })
const cancelled = () => fail('Entrada cancelada.')
const opaque = n => randomBytes(n).toString('base64url')
const hash = s => createHash('sha256').update(s)

function authorizationCode({ clientId, shell, signal, verifier, scope }) {
    return new Promise((resolve,reject) => {
        const state = opaque(32)
        let redirect, settled = false
        const server = http.createServer({maxHeaderSize:16384, requestTimeout:15000, headersTimeout:10000}, (req,res) => {
            const answer = (code,msg) => {
                res.writeHead(code,{ 'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store',
                    'X-Content-Type-Options':'nosniff', 'Referrer-Policy':'no-referrer',
                    'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",Connection:'close' })
                res.end(msg)
            }
            if (!redirect || req.method !== 'GET' || req.socket.remoteAddress !== '127.0.0.1' ||
                req.headers.host !== new URL(redirect).host || !req.url.startsWith('/?')) return answer(404,'Não encontrado.')
            const q = new URLSearchParams(req.url.slice(2))
            if (q.getAll('state').length !== 1 || q.get('state') !== state) return answer(400,'Resposta não reconhecida.')
            if (q.has('error')) {
                answer(200,'Você pode voltar ao FloasSMP.')
                return end(q.get('error') === 'access_denied' ? cancelled() : fail('A Microsoft não autorizou a entrada.'))
            }
            const code = q.get('code')
            if (q.getAll('code').length !== 1 || !code || code.length > 12000) return answer(400,'Resposta incompleta.')
            answer(200,'Resposta recebida. Volte ao FloasSMP para conferir a entrada.')
            end(null,{code,redirect})
        })
        server.maxConnections = 10
        server.setTimeout(10000,s => s.destroy())
        function end(error, result) {
            if (settled) return
            settled = true
            signal.removeEventListener('abort', abort)
            server.close()
            if (error) { server.closeAllConnections(); reject(error) }
            else resolve(result)
        }
        function abort() { end(signal.reason) }
        if (signal.aborted) return abort()
        signal.addEventListener('abort',abort,{once:true})
        server.once('error',() => end(fail('Não foi possível abrir o retorno local da Microsoft.')))
        server.listen({host:'127.0.0.1',port:0,exclusive:true,signal},async () => {
            if (settled) return
            redirect = 'http://localhost:' + server.address().port
            try { await shell.openExternal(authorizeURL(clientId,redirect,state,verifier,scope)) }
            catch { end(fail('Não foi possível abrir o navegador do sistema.')) }
        })
    })
}

async function codeGrant(clientId,shell,signal,nativeTransport,scope){
    const verifier=opaque(48),state=opaque(32)
    let answer
    if(authMode(clientId)==='native'){
        if(typeof nativeTransport!=='function')throw fail('Janela de login da Microsoft indisponível nesta instalação.')
        answer=await nativeTransport({authorizeUrl:authorizeURL(clientId,NATIVE_REDIRECT,state,verifier,scope),redirect:NATIVE_REDIRECT,state,signal})
        if(answer?.redirect!==NATIVE_REDIRECT || typeof answer.code!=='string' || !answer.code || answer.code.length>12000)
            throw fail('Resposta da Microsoft inválida.')
    }else answer=await authorizationCode({clientId,shell,signal,verifier,scope})
    const {code,redirect}=answer
    return {grant_type:'authorization_code',code,redirect_uri:redirect,code_verifier:verifier}
}
async function identity(clientId,shell,fetchImpl,signal,nativeTransport,{remember=false,refresh=null}={}) {
    const scope=remember?SCOPE+' offline_access':SCOPE
    const grant=refresh?{grant_type:'refresh_token',refresh_token:refresh}:await codeGrant(clientId,shell,signal,nativeTransport,scope)
    signal.throwIfAborted()
    const options = {redirect:'error', credentials:'omit', signal:AbortSignal.any([signal,AbortSignal.timeout(30000)])}
    const response = await fetchImpl(AUTH+'token',{...options,method:'POST',body:new URLSearchParams({
        client_id:clientId,...grant,scope
    })})
    if (!response.ok) {
        const e=fail('A Microsoft recusou a entrada. Entre novamente para continuar.')
        if(refresh&&[400,401,403].includes(response.status)){
            const reason=await response.json().catch(()=>({}))
            e.invalidSession=['invalid_grant','interaction_required','consent_required','login_required','invalid_client','unauthorized_client'].includes(reason?.error)
        }
        throw e
    }
    const token = await response.json()
    if (typeof token.access_token !== 'string' || !/^[a-zA-Z0-9._~+/=-]{1,65536}$/.test(token.access_token) ||
        token.token_type?.toLowerCase() !== 'bearer') throw fail('A Microsoft não devolveu uma autorização válida.')
    const read = async (url, body, bearer, label) => {
        const headers = {Accept:'application/json'}
        if(body) headers['Content-Type']='application/json'
        if(bearer) headers.Authorization='Bearer '+bearer
        const resp=await fetchImpl(url,{redirect:'error',credentials:'omit',
            signal:AbortSignal.any([signal,AbortSignal.timeout(30000)]),headers,
            ...(body?{method:'POST',body:JSON.stringify(body)}:{})})
        if(!resp.ok) {
            if(url===MC+'minecraft/profile' && resp.status===404) throw fail('Nenhum perfil Minecraft Java encontrado. Crie seu nome de jogador no site oficial do Minecraft.')
            if(url.includes('xsts.auth')) throw fail('O Xbox não autorizou esta conta. Confira se ela tem um perfil Xbox e se a família permite jogar.')
            throw fail(label+' não autorizou a entrada ('+resp.status+'). Confira a conta e o cadastro do aplicativo Lunar.')
        }
        return resp.json()
    }
    const xbox=await read('https://user.auth.xboxlive.com/user/authenticate',
        {Properties:{AuthMethod:'RPS',SiteName:'user.auth.xboxlive.com',RpsTicket:'d='+token.access_token},RelyingParty:'http://auth.xboxlive.com',TokenType:'JWT'},null,'Xbox Live')
    const validToken = val => typeof val==='string' && /^[a-zA-Z0-9._~+/=-]{1,65536}$/.test(val)
    if(!validToken(xbox.Token)) throw fail('O Xbox não devolveu uma autorização válida.')
    const xsts=await read('https://xsts.auth.xboxlive.com/xsts/authorize',
        {Properties:{SandboxId:'RETAIL',UserTokens:[xbox.Token]},RelyingParty:'rp://api.minecraftservices.com/',TokenType:'JWT'},null,'Xbox Live')
    const claim=xsts.DisplayClaims?.xui?.[0]
    if(!validToken(xsts.Token) || !/^[0-9]{1,32}$/.test(String(claim?.uhs||''))) throw fail('Não foi possível confirmar a autorização Xbox.')
    const game=await read(MC+'authentication/login_with_xbox',{identityToken:'XBL3.0 x='+claim.uhs+';'+xsts.Token},null,'Minecraft Services')
    if(!validToken(game.access_token) || !(Number.isFinite(game.expires_in)&&game.expires_in>0))
        throw fail('O Minecraft não devolveu uma sessão válida.')
    const [entitlements,profile]=await Promise.all([read(MC+'entitlements/mcstore',null,game.access_token,'Minecraft'),
        read(MC+'minecraft/profile',null,game.access_token,'Minecraft')])
    if(!Array.isArray(entitlements?.items) || !entitlements.items.some(i=>['product_minecraft','game_minecraft'].includes(i?.name))) {
        const error=fail('Esta conta não retornou uma licença ativa do Minecraft Java. Confira sua compra ou assinatura.')

        throw error
    }
    if(!/^[a-f0-9]{32}$/i.test(profile?.id||'') || !/^[A-Za-z0-9_]{1,16}$/.test(profile?.name||'')) throw fail('Perfil de jogador inválido.')
    return {refreshToken:remember?(validRefresh(token.refresh_token)?token.refresh_token:refresh):null,session:{uuid:profile.id,name:profile.name,accessToken:game.access_token,clientId,
        xuid:/^\d{1,24}$/.test(String(claim.xid||''))?String(claim.xid):'',
        expiresAt:Date.now()+Math.min(game.expires_in,86400)*1000}}
}

function createAccountService({clientId:registeredId='',dataDir,safeStorage,shell,nativeTransport,now=Date.now,onChange=()=>{},fetchImpl=fetch,lunarFetch=fetch,timeoutMs=180000,restoreTimeoutMs=15000}) {
    const clientId=typeof registeredId==='string'&&ID.test(registeredId)&&!/^0{8}-0{4}-0{4}-0{4}-0{12}$/i.test(registeredId)?registeredId:''
    const history=historyStore(dataDir),vault=sessionVault(dataDir,safeStorage)
    let kind=null,cachedMS=null,active=null,disposed=false,localGrant=null,localJob=null
    let restore=null,initJob=null,saved=null,rememberMessage='',logoutJob=Promise.resolve()
    const couldNotSave='Entrada concluída, mas não foi possível lembrar deste computador. Na próxima vez, entre novamente.'
    function revokeRemote(record){
        if(record?.provider!=='lunar')return Promise.resolve()
        return centralSession('logout',record,AbortSignal.timeout(4000),lunarFetch).catch(()=>{})
    }
    function forget(){
        const old=saved;saved=null
        let cleared=true
        try{vault.clear()}catch{cleared=false}
        logoutJob=revokeRemote(old)
        return cleared
    }
    async function store(record,signal){
        const old=saved
        await vault.write(record,signal)
        signal.throwIfAborted();saved=record
        if(old&&old.token!==record.token)void revokeRemote(old)
    }
    function grantLunar(verified){
        history.remember(verified.username)
        localGrant={username:verified.username,uuid:verified.uuid,id:verified.id,expiresAt:verified.expiresAt,sessionId:opaque(24)}
        kind='local'
    }
    function revokeLocal(){localGrant=null;if(kind==='local')kind=null}
    function checkExpiry(){
        if(cachedMS && now()+60000>=cachedMS.expiresAt){cachedMS=null;if(kind==='microsoft')kind=null}
        if(localGrant?.expiresAt&&now()>=localGrant.expiresAt){revokeLocal();rememberMessage='Sua sessão Lunar expirou. Entre novamente.'}
    }
    function accountState(){
        checkExpiry()
        const nick=kind==='microsoft'?cachedMS?.name:kind==='local'?localGrant?.username:null
        return {configured:!!clientId,available:!!clientId,authMode:authMode(clientId),signedIn:!!nick,
            provider:nick?(kind==='local'?'lunar':kind):null,displayName:nick||null,minecraftUuid:kind==='microsoft'&&cachedMS?.uuid||null,status:active||restore?'waiting':nick?'signedIn':'signedOut',
            rememberAvailable:vault.available(),rememberMessage,
            activeLocalId:kind==='local'?localGrant?.id||null:null,
            localProfiles:history.names().map(username=>({id:idFor(username),username,uuid:offlineUuid(username),type:'lunar'})),
            lastSelection:history.last(),microsoftAvailable:!!cachedMS,microsoftName:cachedMS?.name||null,
            detail:restore?'Verificando a sessão salva.':active?'Entrada em andamento.':kind==='microsoft'?'Conta Minecraft Java confirmada para jogar.':
                kind==='local'?'Conta Lunar confirmada pelo site.':'Entre na sua conta Lunar ou com a Microsoft.'}
    }
    const notify=()=>onChange(accountState())
    const result=(ok,message)=>{const account=accountState();return {ok,message,account,...account}}
    function init(){
        if(initJob)return initJob
        if(disposed)return Promise.resolve(accountState())
        const ctrl=new AbortController();restore=ctrl
        const signal=AbortSignal.any([ctrl.signal,AbortSignal.timeout(restoreTimeoutMs)])
        initJob=(async()=>{
            try{
                if(!(await vault.prepare()))return
                signal.throwIfAborted()
                let record
                try{record=await vault.read()}catch{throw Object.assign(fail('Sessão salva indisponível. Entre novamente.'),{invalidSession:true})}
                signal.throwIfAborted()
                if(!record)return
                saved=record
                if(record.expiresAt<=now()||record.expiresAt>now()+MONTH+300000||(record.provider==='microsoft'&&record.clientId!==clientId)){
                    throw Object.assign(fail('A sessão salva expirou. Entre novamente.'),{invalidSession:true})
                }
                if(record.provider==='lunar'){
                    const verified=await centralSession('session',record,signal,lunarFetch)
                    signal.throwIfAborted()
                    if(verified.expiresAt<=now())throw Object.assign(fail('Sessão Lunar expirada.'),{invalidSession:true})
                    grantLunar(verified)
                }else{
                    const {session,refreshToken}=await identity(clientId,shell,fetchImpl,signal,nativeTransport,{remember:true,refresh:record.token})
                    signal.throwIfAborted()
                    if(session.uuid.toLowerCase()!==record.uuid.toLowerCase())throw Object.assign(fail('A conta foi alterada.'),{invalidSession:true})
                    await store({...record,token:refreshToken},signal);signal.throwIfAborted()
                    cachedMS=session;useMS()
                }
            }catch(e){
                if(ctrl.signal.aborted||disposed)return
                if(e.invalidSession){forget();rememberMessage='Sua sessão salva não é mais válida. Entre novamente.'}
                else rememberMessage='Não foi possível confirmar a sessão salva. Confira a conexão e reabra o launcher ou entre novamente.'
            }finally{if(restore===ctrl){restore=null;if(!disposed)notify()}}
        })().then(accountState)
        return initJob
    }
    function useMS(){
        checkExpiry()
        if(!cachedMS)return result(false,'Entre com a Microsoft para selecionar essa conta.')
        history.remember(null);revokeLocal();kind='microsoft';return result(true,'Conta Minecraft Java selecionada.')
    }
    async function signIn(remember=false){
        if(disposed)return result(false,'Launcher fechado.')
        if(typeof remember!=='boolean')return result(false,'Opção de sessão inválida.')
        if(active||localJob||restore)return result(false,'Já há uma entrada em andamento.')
        if(!clientId)return result(false,'O administrador ainda não configurou o login Microsoft do Lunar.')
        checkExpiry()
        if(cachedMS&&(!remember||saved?.provider==='microsoft'&&saved.uuid===cachedMS.uuid)){
            rememberMessage=''
            if(!remember&&!forget())rememberMessage='Não foi possível apagar a sessão salva neste dispositivo.'
            const r=useMS();notify();return r
        }
        const ctrl=new AbortController();active=ctrl;notify()
        const timer=setTimeout(()=>ctrl.abort(fail('O tempo para entrar expirou. Tente novamente.')),timeoutMs)
        timer.unref?.()
        let ok=false,message='',rememberFailed=false
        try{
            const wantsTicket=remember&&vault.available()
            const {session,refreshToken}=await identity(clientId,shell,fetchImpl,ctrl.signal,nativeTransport,{remember:wantsTicket})
            ctrl.signal.throwIfAborted()
            if(wantsTicket&&refreshToken){
                try{await store({provider:'microsoft',uuid:session.uuid,clientId,token:refreshToken,expiresAt:now()+MONTH},ctrl.signal)}
                catch{ctrl.signal.throwIfAborted();forget();rememberFailed=true}
            }else rememberFailed=!forget()||remember
            ctrl.signal.throwIfAborted();rememberMessage=rememberFailed?couldNotSave:''
            cachedMS=session;useMS();ok=true;message=rememberMessage||'Conta Minecraft Java conectada.'
        }catch(e){const err=ctrl.signal.aborted?ctrl.signal.reason:e;message=err?.expected?err.message:'Não foi possível concluir a entrada. Tente novamente.'}
        finally{clearTimeout(timer);if(active===ctrl){active=null;notify()}}
        return {...result(ok,message),...(rememberFailed?{rememberFailed:true}:{})}
    }
    function signOut(){
        const pending=!!active||!!localJob||!!restore
        restore?.abort();restore=null;active?.abort(cancelled());active=null;localJob?.abort();revokeLocal();cachedMS=null;kind=null
        const cleared=forget();rememberMessage=cleared?'':'Não foi possível apagar a sessão salva neste dispositivo.'
        notify();return result(cleared,rememberMessage||(pending?'Entrada cancelada.':'Você saiu do FloasSMP.'))
    }
    async function signOutAndWait(){const r=signOut();await logoutJob;return r}
    async function localProfile(action,payload={}){
        if(disposed)return result(false,'Launcher fechado.')
        if(active||localJob||restore)return result(false,'Aguarde o término da operação de conta em andamento.')
        if(!payload||typeof payload!=='object'||Array.isArray(payload))return result(false,'Dados de conta inválidos.')
        if((action==='list'||action==='selectMicrosoft')&&!Object.keys(payload).length){
            if(action==='list')return result(true,'Contas recentes neste dispositivo.')
            if(!cachedMS)return useMS()
            return signIn(false)
        }
        if(action!=='create'&&action!=='login')return result(false,'Esta operação não é permitida para contas Lunar.')
        const byId=action==='login'&&Object.hasOwn(payload,'id')
        const remember=payload.remember===true
        if(Object.hasOwn(payload,'remember')&&(action!=='login'||typeof payload.remember!=='boolean'))return result(false,'Opção de sessão inválida.')
        const keys=Object.keys(payload).filter(k=>k!=='remember').sort().join()
        if(keys!==(byId?'id,password':'name,password'))return result(false,'Dados de conta inválidos.')
        const name=byId?history.names().find(n=>idFor(n)===payload.id):payload.name
        const ctrl=new AbortController();localJob=ctrl
        try{
            const wantsTicket=remember&&vault.available()
            const verified=await centralAccount(action==='create'?'register':'login',name,payload.password,ctrl.signal,lunarFetch,wantsTicket)
            const ticket=verified.token?{provider:'lunar',token:verified.token,expiresAt:Math.min(now()+MONTH,verified.expiresAt),username:verified.username,uuid:verified.uuid}:null
            if(disposed||ctrl.signal.aborted){void revokeRemote(ticket);throw cancelled()}
            let rememberFailed=false
            if(action==='login'){
                if(ticket&&ticket.expiresAt>now()){
                    try{await store(ticket,ctrl.signal)}
                    catch{void revokeRemote(ticket);ctrl.signal.throwIfAborted();forget();rememberFailed=true}
                }else {if(ticket)void revokeRemote(ticket);rememberFailed=!forget()||remember}
                ctrl.signal.throwIfAborted()
                rememberMessage=rememberFailed?couldNotSave:''
                grantLunar({...verified,expiresAt:saved?.provider==='lunar'?saved.expiresAt:undefined})
            }
            notify();return {...result(true,action==='create'?'Conta Lunar criada no site. Entre com seu nickname e senha.':rememberMessage||'Conta Lunar conectada.'),...(rememberFailed?{rememberFailed:true}:{})}
        }catch(e){return result(false,ctrl.signal.aborted?'Entrada cancelada.':e.expected?e.message:'Não foi possível acessar o serviço de contas Lunar.')}
        finally{if(localJob===ctrl)localJob=null}
    }
    function getGameSession(){
        checkExpiry()
        if(kind==='microsoft'&&cachedMS)return {...cachedMS}
        return kind==='local'&&localGrant?{mode:'local',name:localGrant.username,uuid:localGrant.uuid,sessionId:localGrant.sessionId}:null
    }
    function markGameUse(expected){return !!(!disposed&&kind==='local'&&localGrant&&expected?.mode==='local'&&expected.name===localGrant.username&&expected.uuid===localGrant.uuid&&expected.sessionId===localGrant.sessionId)}
    function lockLocalSession(){localJob?.abort();const changed=!!localGrant;revokeLocal();if(changed)notify()}
    function dispose(){disposed=true;restore?.abort();restore=null;active?.abort(cancelled());active=null;localJob?.abort();revokeLocal();cachedMS=null;kind=null;saved=null}
    return {init,accountState,signIn,signOut,signOutAndWait,getGameSession,markGameUse,lockLocalSession,localProfile,dispose}
}
module.exports={createAccountService}
