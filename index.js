'use strict'

const { app, BrowserWindow, WebContentsView, dialog, ipcMain, shell, clipboard, safeStorage, session } = require('electron')
const fs = require('node:fs/promises')
const os = require('node:os')
const microsoftLogin=require('./app/lunar/microsoft-login.json')
const { createRuntimePrefs, DEFAULT_JAVA_PROVIDER } = require('./app/lunar/runtime-prefs.cjs')
const { createJavaChoice } = require('./app/lunar/runtime-choice.cjs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { readState, toggleMod, ensureLunarInstance, identifyLunarInstance } = require('./app/lunar/instance.cjs')
const { gameSettings, saveGameSettings, applyPerformanceOptions, openFolder, runtimeInfo } = require('./app/lunar/game-options.cjs')
const { createPerformanceProfile } = require('./app/lunar/performance-profile.cjs')
const { authorizeNative }=require('./app/lunar/native-microsoft.cjs')
const { createAccountService } = require('./app/lunar/account.cjs')
const { createPackService } = require('./app/lunar/pack-service.cjs')
const { channelDefault } = require('./app/lunar/channel-default.cjs')
const { playInstance, preparePlaySession, assertCurrentGameSession } = require('./app/lunar/play.cjs')
const { createLauncherUpdater } = require('./app/lunar/launcher-update.cjs')
const { atStartup, createRestartCoordinator, startPack } = require('./app/lunar/floas-start.cjs')
const { preflightJava } = require('./app/lunar/native-runtime.cjs')
const { isManagedProfile } = require('./app/lunar/pack-install.cjs')
const { createPackNews } = require('./app/lunar/pack-news.cjs')
const { createAnnouncementClient } = require('./app/lunar/announcements.cjs')

const assets = path.join(__dirname, 'app', 'lunar')
// Electron loadFile and Node URL encoding differ on Windows paths containing % or brackets.
const launcherPageURL = pathToFileURL(path.join(assets, 'index.html')).href
const empty = () => ({ instance: null, mods: [] })
let mainWindow, forumWindow, embeddedForumView, selectedPath, packs, accounts, accountBoot
let launcherUpdater, launcherRestart
const launcherUnavailable=()=>({phase:'unavailable',version:null,percent:null,message:'A atualização automática não está disponível nesta cópia do launcher.'})
function launcherState(){return launcherUpdater?.state() || launcherUnavailable()}
async function checkLauncher(manual=false) {
    try {
        const status=await launcherUpdater?.check({manual})
        if (status?.phase==='ready') launcherRestart?.ready()
    } catch { /* O jogo continua disponível se o canal estiver inacessível. */ }
}
function allowStartupPack() {
    return !closingAfterInstall && !busyGame() && !launcherRestart?.stopping() &&
        !['ready','applying'].includes(launcherState().phase)
}
let closingAfterInstall = false
let runtimeEdit=false
let detectedGpuName=''
let prefs, performanceProfile, packNews, announcements, javaChoice, launchAbort, launchAccount=null, launchPending=false, gamePid=null, runMarker, gameGeneration=0
let gameView={phase:'idle',message:'',busy:false}
const notifyGame = value => {
    gameView={phase:String(value.phase||'preparing'),message:String(value.message||''),busy:!!value.busy}
    if(mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('lunar:game-status',gameView)
}
const userDir=()=>app.getPath('userData')
const running=()=>{if(!Number.isInteger(gamePid)||gamePid<=0)return false;try{process.kill(gamePid,0);return true}catch(e){return e.code==='EPERM'}}
const busyGame=()=>launchPending||running()
async function pickOldRun(){
    try{const info=JSON.parse(await fs.readFile(runMarker,'utf8'));gamePid=info.pid}catch{}
    if(running())notifyGame({phase:'running',message:'O Minecraft iniciado pelo FloasSMP está em execução.',busy:true})
    else gamePid=null
}
async function details(){
    const [machine,options]=await Promise.all([runtimeInfo(selectedPath,app.getVersion()),prefs.read()])
    return {...machine,...options,defaultJavaProvider:DEFAULT_JAVA_PROVIDER,memoryProfile:options.memoryMiB+' MiB',javaDetail:options.javaPath?'Java escolhido por você.':options.javaProvider==='temurin21'?'Eclipse Temurin 21 JRE · HotSpot x64.':options.javaProvider==='graalvm21'?'GraalVM 21 · Liberica NIK Core (BellSoft).':options.javaProvider==='graalvm'?'GraalVM 17 · Liberica NIK.':'Eclipse Temurin 17 x64 (compatibilidade).'}
}
let pending = Promise.resolve()
app.setName('FloasSMP Launcher')
if (!app.commandLine.hasSwitch('user-data-dir')) {
    const floasDir = path.join(app.getPath('appData'), 'FloasSMP Launcher')
    require('node:fs').mkdirSync(floasDir, {recursive:true})
    app.setPath('userData', floasDir)
}
app.setAppUserModelId('br.floas.launcher')

function settingsFile() {
    return path.join(app.getPath('userData'), 'floas-instance-choice.json')
}

async function hasDistribution(){
    if(!packs.snapshot().hasSource && !packs.snapshot().hasPrevious && packs.busy())await packs.settled()
    return packs.snapshot().hasSource || !!selectedPath && await isManagedProfile(selectedPath)
}
async function detectInstance() {
    try {
        const {instancePath}=JSON.parse(await fs.readFile(settingsFile(),'utf8'))
        if(typeof instancePath==='string'&&path.isAbsolute(instancePath))return (await identifyLunarInstance(instancePath)).path
    }catch{/* Não importar caminhos nem perfis de versões anteriores. */}
    return (await ensureLunarInstance(path.join(userDir(),'instances','floas-smp'))).path
}

function state() { return selectedPath ? readState(selectedPath) : Promise.resolve(empty()) }

// These calls do not start a session or write the profile. They remain available while restarting.
const readOnlyCalls=new Set(['announcements','announcements-refresh','pack-news','performance','launcher-update-state','launcher-update-check','account','game-options','runtime','game-status','state','pack','window'])
function handle(name, action, serial = true) {
    ipcMain.handle('lunar:' + name, (event, ...args) => {
        if (!mainWindow || event.sender !== mainWindow.webContents ||
            event.senderFrame !== mainWindow.webContents.mainFrame ||
            event.senderFrame.url !== launcherPageURL) throw new Error('Origem não autorizada.')
        const invoke=()=>{
            if (!serial) return action(...args)
            const next=pending.then(()=>action(...args))
            pending=next.catch(()=>{})
            return next
        }
        // Reserve queued writes and dialogs before they get their turn on the serial queue.
        return readOnlyCalls.has(name) ? invoke() : launcherRestart.protect(invoke)
    })
}

function installHandlers() {
    handle('forum',()=>{showEmbeddedForum('/forum');return {ok:true}},false)
    handle('forum-close',()=>{hideEmbeddedForum();return {ok:true}},false)
    handle('community',tab=>{showEmbeddedForum(tab==='messages'?'/community?tab=messages':tab==='notifications'?'/community?tab=notifications':'/community?tab=friends');return {ok:true}},false)
    // Native social panel shares the dedicated Discord website session, never Minecraft tokens.
    handle('social-api',async(action,friendId,payload)=>{
        const validId=id=>typeof id==='string'&&/^[0-9]{17,20}$/.test(id)
        let endpoint,method='GET',body
        if(action==='me')endpoint='/api/community/me'
        else if(action==='friends')endpoint='/api/community/me'
        else if(action==='chat'&&validId(friendId))endpoint='/api/community/messages/'+friendId
        else if(action==='send'&&validId(friendId)&&typeof payload==='string'&&payload.trim().length>0&&payload.length<=1800){
            endpoint='/api/community/messages/'+friendId;method='POST';body=JSON.stringify({body:payload})
        }else return {ok:false,error:'Operação não permitida.'}
        try{
            const guest=session.fromPartition('persist:floas-forum')
            const response=await guest.fetch('https://floas-smp.squareweb.app'+endpoint,{
                method,headers:{Accept:'application/json',...(body?{'Content-Type':'application/json',Origin:'https://floas-smp.squareweb.app'}:{})},
                ...(body?{body}:{}),cache:'no-store',signal:AbortSignal.timeout(7500)
            })
            if(response.status===401)return {ok:false,loginRequired:true,error:'Conecte sua conta Discord para usar os amigos.'}
            if(!response.ok)return {ok:false,error:'Não foi possível consultar a comunidade ('+response.status+').'}
            const result=await response.json()
            if(action==='me'||action==='friends')return {ok:true,user:result.user, friends:Array.isArray(result.friends)?result.friends.slice(0,150):[],unread:result.unread||0}
            if(action==='chat')return {ok:true,messages:Array.isArray(result.messages)?result.messages.slice(-50):[]}
            return {ok:result.ok===true}
        }catch{return {ok:false,error:'Comunidade indisponível. Confira a conexão.'}}
    },false)
    handle('community-unread',async()=>{
        try{
            const guest=session.fromPartition('persist:floas-forum')
            const response=await guest.fetch('https://floas-smp.squareweb.app/api/community/notifications',{
                method:'GET',headers:{Accept:'application/json'},signal:AbortSignal.timeout(5000),cache:'no-store'
            })
            if(!response.ok)return 0
            const result=await response.json()
            return Number.isSafeInteger(result?.unread)?Math.min(Math.max(0,result.unread),99):0
        }catch{return 0}
    },false)
    handle('launcher-update-state',launcherState,false)
    handle('launcher-update-check',()=>{void checkLauncher(true);return null},false)
    handle('launcher-update-website',async()=>{
        await shell.openExternal('https://floas-smp.squareweb.app/downloads/FloasSMP-Setup.exe')
        return null
    },false)
    const editRuntime=fn=>async (...args)=>{
        if(runtimeEdit||javaChoice.busy())return {ok:false,message:'Aguarde a alteração do Java.'}
        runtimeEdit=true
        try{return await fn(...args)}finally{runtimeEdit=false}
    }
    // A browser sign-in may take minutes. It must not lock navigation or cancellation.
    handle('account', async () => {await accountBoot;return accounts.accountState()}, false)
    handle('sign-in', async remember => {await accountBoot;return accounts.signIn(remember===true)}, false)
    handle('sign-out', () => {launchAbort?.abort();return accounts.signOutAndWait()}, false)
    handle('local-profile', async (action,payload) => {
        await accountBoot
        // The account service validates the action, payload and server-confirmed identity.
        return accounts.localProfile(action,payload)
    }, false)
    handle('announcements',()=>announcements.get())
    handle('announcements-refresh',()=>announcements.refresh(),false)
    handle('announcements-read',ids=>announcements.markRead(ids))
    handle('pack-news', () => packNews.read())
    handle('pack-news-mark-read', ids => packNews.markRead(ids))
    handle('game-options', () => gameSettings(selectedPath))
    handle('save-game-options', values => saveGameSettings(selectedPath, values, {isBusy:async()=>packs.busy()||busyGame()}))
    handle('folder', kind => openFolder(selectedPath,kind,shell))
    handle('runtime', details)
    handle('performance',()=>performanceProfile.read())
    const applyPerformance=async()=>performanceProfile.apply(selectedPath,{
        gameOptions:applyPerformanceOptions,
        readRuntime:()=>prefs.read(),
        saveRuntime:values=>prefs.save(values),
        readMods:readState,
        toggleMod:(profile,id,enabled)=>toggleMod(profile,id,enabled,()=>packs.busy()||busyGame())
    })
    handle('set-performance',async mode=>{
        if(busyGame()||packs.busy()||runtimeEdit)return {ok:false,message:'Feche o Minecraft ou aguarde a atualização do pack.'}
        try{
            const profile=await performanceProfile.set(mode)
            if(!selectedPath)return {ok:true,...profile,message:'Perfil salvo; instale o modpack para aplicar.'}
            const applied=await applyPerformance()
            return {ok:true,...profile,applied,
                message:applied.notes?.length?applied.notes.join('; '):
                applied.changedMods+' mods opcionais desativados. Abra Mods para conferir.'}
        }catch(e){return {ok:false,message:e.message||'Não foi possível aplicar o perfil.'}}
    })
    handle('save-runtime',editRuntime(async values=>{
        if(busyGame())return {ok:false,message:'Feche o Minecraft antes de trocar a memória.'}
        try{const saved=await prefs.save({memoryMiB:values?.memoryMiB});return {ok:true,message:'RAM salva: '+saved.memoryMiB+' MiB ('+(saved.memoryMiB/1024)+' GiB).',...await details()}}
        catch(e){return {ok:false,message:e.code?'Não foi possível salvar a memória.':e.message}}
    }))
    handle('choose-java',editRuntime(async reset=>{
        if(busyGame())return {ok:false,message:'Feche o Minecraft antes de trocar o Java.'}
        try{
            let javaPath=''
            if(reset!==true){
                const result=await dialog.showOpenDialog(mainWindow,{title:'Escolha o Java 17 ou 21',properties:['openFile'],...(process.platform==='win32'?{filters:[{name:'Java',extensions:['exe']}]}:{})})
                if(result.canceled||!result.filePaths[0])return {ok:false,canceled:true,message:'Seleção cancelada.'}
                javaPath=result.filePaths[0]
            }
            await prefs.save(javaPath?{javaPath}:{javaPath:'',javaProvider:DEFAULT_JAVA_PROVIDER})
            return {ok:true,message:javaPath?'Java selecionado. A versão será conferida antes da partida.':'Java automático restaurado.',...await details()}
        }catch(e){return {ok:false,message:e.code?'Não foi possível salvar o Java.':e.message}}
    }))
    handle('select-java-runtime',async provider=>{
        const result=await javaChoice.select(provider)
        return {...await details(),...result}
    },false)
    handle('game-status',()=>{if(gameView.phase==='running'&&!busyGame())notifyGame({phase:'idle',message:'Minecraft encerrado.',busy:false});return {...gameView}},false)
    handle('diagnostics',async () => {
        const [current,env]=await Promise.all([state(),details()])
        const info=[
            'FloasSMP '+env.version+' | '+env.platform,
            'Minecraft: '+(current.instance?.minecraft || 'sem perfil')+' | Loader: '+(current.instance?.loader || '—'),
            'Mods: '+current.mods.length+' / '+current.mods.filter(m=>m.enabled).length+' ativos / '+current.mods.filter(m=>m.optional).length+' opcionais',
            'RAM física: '+env.memoryGiB+' GiB | RAM do perfil: '+env.memoryProfile,
            'Java do sistema: '+(env.javaVersion||'não identificado'),
            'Distribuição: '+packs.snapshot().phase]
        clipboard.writeText(info.join('\n'))
        return {ok:true,message:'Diagnóstico copiado. Sem conta, caminhos ou link do servidor.'}
    })
    handle('state', state)
    handle('pack', () => packs.snapshot())
    handle('cancel', () => { if (['checking','downloading'].includes(packs.snapshot().phase)) packs.cancel(); return packs.snapshot() })
    handle('install', async()=>{
        if(busyGame())return {ok:false,message:'Feche o jogo antes de instalar o modpack.'}
        const result=await packs.apply()
        if(result.ok&&selectedPath&&!busyGame()&&!packs.busy()){
            try{await applyPerformance()}catch(e){console.warn('Falha no perfil após atualizar o pack:',e.message)}
        }
        return result
    })
    handle('choose', async () => {
        if (packs.busy() || busyGame()) return {...await state(),error:'Aguarde a distribuição terminar ou cancele o download antes de trocar a pasta.'}
        const result = await dialog.showOpenDialog(mainWindow, {
            title: 'Selecione outra instância do FloasSMP',
            buttonLabel: 'Usar esta instância',
            properties: ['openDirectory'],
            ...(selectedPath ? { defaultPath: path.dirname(selectedPath) } : {})
        })
        if (result.canceled || !result.filePaths[0]) return state()
        if (busyGame() || packs.busy()) return {...await state(),error:'Aguarde a operação em andamento antes de trocar a pasta.'}
        const checked = await readState(result.filePaths[0])
        if (!checked.instance || checked.error) return { ...await state(), error: checked.error || 'Perfil inválido.' }
        try {
            const file = settingsFile()
            await fs.mkdir(path.dirname(file), { recursive: true })
            await fs.writeFile(file + '.tmp', JSON.stringify({ instancePath: checked.instance.path }), 'utf8')
            await fs.rename(file + '.tmp', file)
            selectedPath = checked.instance.path
            void packs.init()
            return checked
        } catch { return { ...await state(), error: 'Não foi possível salvar a pasta. A seleção anterior foi mantida.' } }
    })
    let togglingMod=false
    handle('toggle', async (id, enabled) => {
        const inUse=()=>packs.busy()||busyGame()
        if(inUse())return {...await state(),error:'Feche o jogo ou aguarde a operação do modpack antes de alterar os mods.'}
        if(!selectedPath)return {...empty(),error:'Selecione uma instância antes de alterar mods.'}
        togglingMod=true
        try{return await toggleMod(selectedPath,id,enabled,inUse)}
        finally{togglingMod=false}
    })
    handle('play', async target => {
        if(javaChoice.busy()||runtimeEdit)return {ok:false,message:'Aguarde a alteração do Java antes de jogar.'}
        if(target!==undefined&&target!=='installed')return {ok:false,message:'Tipo de instalação inválido.'}
        if(togglingMod)return {ok:false,message:'Aguarde a alteração do mod antes de iniciar o jogo.'}
        if(busyGame())return {ok:false,message:'O launcher já está preparando ou executando o Minecraft.'}
        const session=accounts.getGameSession()
        if(!session)return {ok:false,message:'Entre com uma conta local ou Microsoft para jogar.'}
        // Reserve this launch synchronously, before checking the channel or doing any file I/O.
        const generation=++gameGeneration, ctrl=new AbortController()
        launchAbort=ctrl;launchAccount=session;launchPending=true
        notifyGame({phase:'preparing',message:session.mode==='local'?'Preparando Minecraft com a conta Lunar…':'Preparando o Minecraft…',busy:true})
        let ended=false
        try{
            let runtimeDir=path.join(userDir(),'runtime'),gamePath,options
            if(target==='installed'){
                const settings=await prefs.read()
                ctrl.signal.throwIfAborted();assertCurrentGameSession(session,accounts.getGameSession)
                const installed=await require('./app/lunar/installed-versions.cjs').chooseInstalled({dialog,parent:mainWindow,settings,signal:ctrl.signal,userDir:userDir()})
                if(!installed){notifyGame({phase:'idle',message:'Seleção cancelada.',busy:false});return {ok:false,canceled:true,message:'Seleção cancelada.'}}
                gamePath=installed.gamePath;runtimeDir=installed.runtimeDir
                options={...settings,session,installed:true,prepare:async()=>installed,workDir:installed.workDir}
            }else{
                options=await preparePlaySession({session,getSession:accounts.getGameSession,preparePack:packs.prepareForPlay,
                readOptions:prefs.read,signal:ctrl.signal,hasDistribution,prepareJava:args=>preflightJava({...args,runtimeDir,
                    onStatus:notifyGame})})
                gamePath=selectedPath
                try{
                    await performanceProfile.apply(gamePath,{
                        gameOptions:applyPerformanceOptions,
                        readRuntime:()=>prefs.read(),saveRuntime:values=>prefs.save(values),
                        readMods:readState,toggleMod
                    })
                    options.memoryMiB=(await prefs.read()).memoryMiB
                }catch(e){console.warn('Perfil automático não aplicado:',e.message)}
            }
            const outcome=await playInstance(gamePath,{runtimeDir,...options,getSession:accounts.getGameSession,
                signal:ctrl.signal,onStatus:status=>{if(generation===gameGeneration&&!ended)notifyGame({...status,busy:true})},
                onExit:({code,signal}={})=>{
                    if(generation!==gameGeneration)return
                    ended=true;gamePid=null
                    void fs.rm(runMarker,{force:true}).catch(()=>{})
                    notifyGame({phase:(code||signal)?'error':'idle',message:(code||signal)?'O Minecraft fechou com erro. Confira o log da instância.':'Minecraft encerrado.',busy:false})
                }})
            if(outcome.ok&&!ended){
                gamePid=outcome.pid
                if(session.mode==='local')try{accounts.markGameUse(session)}catch{/* The game is running even if the timestamp could not be saved. */}
                if(gamePid)await fs.writeFile(runMarker,JSON.stringify({pid:gamePid}),{mode:0o600}).catch(()=>{})
                notifyGame({phase:'running',message:session.mode==='local'?'Minecraft em execução com perfil local.':'Minecraft em execução.',busy:true})
            }else if(!outcome.ok)notifyGame({phase:'error',message:outcome.message,busy:false})
            return {ok:!!outcome.ok,message:outcome.message}
        }catch(e){notifyGame({phase:'error',message:e?.code?'Não foi possível preparar o jogo. Confira a pasta da instância e o Java selecionado.':(e?.message||'Não foi possível preparar o jogo.'),busy:false});return {ok:false,message:gameView.message}}
        finally{launchPending=false;launchAbort=null;launchAccount=null}
    },false)
    handle('window', action => {
        if (action === 'minimize') mainWindow.minimize()
        if (action === 'maximize') mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize()
        if (action === 'close') mainWindow.close()
    })
}


// Website is rendered in an isolated view inside the launcher, below the native titlebar.
// Keeping a dedicated partition preserves Discord login without exposing Minecraft credentials.
function embeddedForumBounds(){
    if(!mainWindow || !embeddedForumView)return
    const [width,height]=mainWindow.getContentSize()
    embeddedForumView.setBounds({x:0,y:79,width:Math.max(1,width),height:Math.max(1,height-79)})
}
function hideEmbeddedForum(){
    if(!mainWindow || mainWindow.isDestroyed())return
    if(embeddedForumView)try{mainWindow.contentView.removeChildView(embeddedForumView)}catch{}
    mainWindow.webContents.send('floas:forum-state',false)
}
function showEmbeddedForum(destination='/forum'){
    if(!mainWindow || mainWindow.isDestroyed())return
    const origin='https://floas-smp.squareweb.app'
    if(!embeddedForumView){
        const view=new WebContentsView({webPreferences:{
            sandbox:true,contextIsolation:true,nodeIntegration:false,webviewTag:false,
            partition:'persist:floas-forum'
        }})
        embeddedForumView=view
        view.setBackgroundColor('#141121')
        const allowed=url=>{try{
            const u=new URL(url)
            return u.protocol==='https:'&&[origin,'https://discord.com','https://discordapp.com'].includes(u.origin)
        }catch{return false}}
        view.webContents.setWindowOpenHandler(()=>({action:'deny'}))
        view.webContents.on('will-navigate',(event,url)=>{if(!allowed(url))event.preventDefault()})
        view.webContents.on('will-redirect',(event,url)=>{if(!allowed(url))event.preventDefault()})
        view.webContents.session.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false))
    }
    if(!mainWindow.contentView.children.includes(embeddedForumView))mainWindow.contentView.addChildView(embeddedForumView)
    embeddedForumBounds()
    mainWindow.webContents.send('floas:forum-state',true)
    void embeddedForumView.webContents.loadURL(origin+destination).catch(()=>{})
}
// The forum uses the same HTTPS website inside a separate, sandboxed launcher window.
// OAuth sessions are isolated from game credentials and other external browsers.
function openForumWindow(page='/forum'){
    const destination=['/forum','/community','/community?tab=messages','/community?tab=notifications'].includes(page)?page:'/forum'
    if(forumWindow&&!forumWindow.isDestroyed()){
        forumWindow.show();forumWindow.focus()
        void forumWindow.loadURL('https://floas-smp.squareweb.app'+destination).catch(()=>{})
        return
    }
    const origin='https://floas-smp.squareweb.app'
    const allowed=url=>{
        try{
            const parsed=new URL(url)
            return parsed.protocol==='https:'&&(
                parsed.origin===origin||
                parsed.origin==='https://discord.com'||parsed.origin==='https://discordapp.com'
            )
        }catch{return false}
    }
    const win=new BrowserWindow({
        title:'Comunidade • FloasSMP',width:1030,height:790,minWidth:760,minHeight:600,
        parent:mainWindow||undefined,modal:false,show:false,autoHideMenuBar:true,
        icon:path.join(assets,'assets','floas-mark-2026.png'),
        webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,
            webviewTag:false,partition:'persist:floas-forum'}
    })
    forumWindow=win
    win.removeMenu()
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}))
    win.webContents.on('will-navigate',(event,url)=>{if(!allowed(url))event.preventDefault()})
    win.webContents.on('will-redirect',(event,url)=>{if(!allowed(url))event.preventDefault()})
    win.webContents.session.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false))
    win.on('closed',()=>{if(forumWindow===win)forumWindow=null})
    win.once('ready-to-show',()=>win.show())
    void win.loadURL(origin+destination).catch(()=>{if(!win.isDestroyed())win.show()})
}

function showLauncher() {
    const win = new BrowserWindow({
        title: 'FloasSMP Launcher', width: 1180, height: 780, minWidth: 850, minHeight: 600,
        backgroundColor: '#101123', frame: false, show: false, autoHideMenuBar: true,
        icon: path.join(assets, 'assets', 'floas-mark-2026.png'),
        webPreferences: {
            preload: path.join(assets, 'bridge.cjs'), sandbox: true,
            nodeIntegration: false, contextIsolation: true, webviewTag: false
        }
    })
    mainWindow = win
    win.removeMenu()
    win.on('resize',embeddedForumBounds)
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', event => event.preventDefault())
    // The login belongs to this document, not to a restored/reloaded renderer.
    let loaded=false
    win.webContents.once('did-finish-load',()=>{loaded=true})
    win.webContents.on('did-start-navigation',event=>{
        if(loaded&&event.isMainFrame&&!event.isSameDocument)accounts.lockLocalSession()
    })
    win.webContents.on('render-process-gone',()=>accounts.lockLocalSession())
    win.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    win.once('ready-to-show', () => win.show())
    win.on('focus', () => {
        if(gameView.phase==='running'&&!busyGame())notifyGame({phase:'idle',message:'Minecraft encerrado.',busy:false})
    })
    win.on('close', event => {
        launcherRestart?.stop()
        launchAbort?.abort()
        if(javaChoice?.busy()){
            event.preventDefault()
            void javaChoice.cancel().then(()=>{if(!win.isDestroyed())win.close()})
            return
        }
        if (!packs.busy()) return
        event.preventDefault()
        if (!closingAfterInstall) {
            closingAfterInstall = true
            if(packs.snapshot().phase!=='installing')packs.cancel()
            void packs.settled().finally(() => { closingAfterInstall = false; if (!win.isDestroyed()) win.close() })
        }
    })
    win.on('closed', () => { if (mainWindow === win){mainWindow=null;accounts.lockLocalSession();if(embeddedForumView){embeddedForumView.webContents.close();embeddedForumView=null}} })
    win.loadURL(launcherPageURL)
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
    app.on('second-instance', () => {
        if (!mainWindow) return
        if (mainWindow.isMinimized()) mainWindow.restore()
        mainWindow.focus()
    })
    app.whenReady().then(async () => {
        try{
            launcherUpdater=createLauncherUpdater({app,userDir:userDir(),onState:status=>{
                const wc=mainWindow?.webContents
                if(wc&&!wc.isDestroyed()&&wc.getURL()===launcherPageURL)wc.send('lunar:launcher-update',status)
            }})
        }catch{ /* A indisponibilidade do atualizador não impede abrir o launcher. */ }
        prefs=createRuntimePrefs(userDir())
        packNews=createPackNews(path.join(userDir(),'distribution-v2'))
        announcements=createAnnouncementClient(path.join(userDir(),'distribution-v2'))
        performanceProfile=createPerformanceProfile(userDir(),{hardware:()=>({totalMem:os.totalmem(),cpus:os.cpus(),gpuName:detectedGpuName})})
        // GPU detection is best-effort; do not block opening the launcher.
        void app.getGPUInfo('basic').then(info=>{
            const devices=Array.isArray(info?.gpuDevice)?info.gpuDevice:[]
            const vendor=v=>Number(v?.vendorId)
            if(devices.length && devices.every(d=>vendor(d)===0x8086))detectedGpuName='Intel UHD Graphics'
            else if(devices.some(d=>vendor(d)===0x10de))detectedGpuName='NVIDIA'
            else if(devices.some(d=>vendor(d)===0x1002))detectedGpuName='AMD Radeon'
        }).catch(()=>{})
        javaChoice=createJavaChoice({
            runtimeDir:path.join(userDir(),'runtime'),prefs,isBusy:()=>busyGame()||runtimeEdit,
            install:options=>require('./app/lunar/graalvm.cjs').ensureGraalVM(options),
            onProgress:progress=>{
                if(mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed())mainWindow.webContents.send('lunar:java-download',progress)
            }
        })
        runMarker=path.join(userDir(),'lunar-running.json')
        await pickOldRun()
        try {selectedPath = await detectInstance()} catch {selectedPath=null}
        accounts = createAccountService({app,shell,safeStorage,dataDir:userDir(),clientId:microsoftLogin.clientId, lunarFetch:fetch,
            nativeTransport: request=>authorizeNative({...request,parent:mainWindow}),
            onChange: value => {
                if(launchAbort&&launchAccount){
                    try{assertCurrentGameSession(launchAccount,accounts.getGameSession)}
                    catch{launchAbort.abort(new Error('A conta mudou. Entre novamente para jogar.'))}
                }
                if(mainWindow && !mainWindow.isDestroyed()&&!mainWindow.webContents.isDestroyed())mainWindow.webContents.send('lunar:account-changed',value)
            }})
        // Show the window while a saved session is checked. Account reads wait for the verdict.
        accountBoot=accounts.init().catch(()=>{accounts.lockLocalSession()})
        packs = createPackService({
            dataDir: path.join(userDir(),'distribution-v2'), checkRunning:async({forPlay}={})=>running()||(!forPlay&&launchPending), defaultSource: channelDefault(),
            getProfile: () => selectedPath,
            ensureProfile: async()=>selectedPath=(await ensureLunarInstance(selectedPath||path.join(userDir(),'instances','floas-smp'))).path,
            onChange: status => {
                if(mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('lunar:pack-status',status)
            },
            onApplied:async details=>{
                const added=await packNews.record(details)
                if(added&&mainWindow&&!mainWindow.isDestroyed()&&!mainWindow.webContents.isDestroyed())
                    mainWindow.webContents.send('lunar:pack-news-changed')
            }
        })
        launcherRestart=createRestartCoordinator({
            busy:()=>busyGame() || packs.busy() || runtimeEdit || javaChoice.busy() || accounts.accountState().status==='waiting',
            apply:signal=>launcherUpdater.applyAndRestart({signal}),
            quit:()=>app.quit(),
            resume:()=>startPack(packs,allowStartupPack)
        })
        installHandlers()
        showLauncher()
        // Announcements are fetched separately and never block sign-in or gameplay.
        void announcements.refresh().then(()=>{
            if(mainWindow&&!mainWindow.isDestroyed()&&!mainWindow.webContents.isDestroyed())
                mainWindow.webContents.send('lunar:announcements-changed')
        }).catch(()=>{})
        // Query both manifests immediately. Only the automatic pack installation waits on
        // the launcher update. Players may still browse, sign in, update the pack or play.
        void atStartup(packs,allowStartupPack,checkLauncher)
            .then(async()=>{
                if(selectedPath&&!busyGame()&&!packs.busy()&&packs.snapshot().phase==='current'){
                    try{await performanceProfile.apply(selectedPath,{
                        gameOptions:applyPerformanceOptions,readRuntime:()=>prefs.read(),
                        saveRuntime:values=>prefs.save(values),readMods:readState,
                        toggleMod:(profile,id,enabled)=>toggleMod(profile,id,enabled,()=>packs.busy()||busyGame())
                    })}catch(e){console.warn('Falha na otimização automática:',e.message)}
                }
            })
            .catch(()=>console.warn('Falha ao preparar o modpack na inicialização.'))
        app.on('activate', () => { if (!mainWindow) showLauncher() })
    })
    app.on('will-quit', () => {
        try{launcherUpdater?.close()}catch{ /* Falha de atualização não impede o fechamento normal. */ }
        accounts?.dispose()
    })
    app.on('before-quit', event => {
        launcherRestart?.stop()
        launchAbort?.abort()
        if(javaChoice?.busy()){event.preventDefault();void javaChoice.cancel().then(()=>app.quit());return}
        if (packs?.busy()) {
            event.preventDefault()
            if(packs.snapshot().phase!=='installing')packs.cancel()
            void packs.settled().finally(()=>app.quit())
        }
    })
    app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
}
