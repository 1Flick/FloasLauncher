'use strict'

const { app, BrowserWindow, dialog, ipcMain, shell, clipboard, safeStorage } = require('electron')
const fs = require('node:fs/promises')
const https = require('node:https')
function fetchStaffAnnouncements() {
    return new Promise((resolve, reject) => {
        const request = https.get('https://floas-smp.squareweb.app/api/launcher/announcements', {
            timeout: 6500, headers: {accept: 'application/json'}
        }, response => {
            if (response.statusCode !== 200) { response.resume(); return reject(new Error('Serviço de comunicados indisponível.')) }
            let body = ''
            response.setEncoding('utf8')
            response.on('data', chunk => {
                body += chunk
                if (body.length > 500000) request.destroy(new Error('Resposta de comunicados muito grande.'))
            })
            response.on('end', () => {
                try {
                    const data = JSON.parse(body)
                    resolve({format: 1, announcements: Array.isArray(data.announcements) ? data.announcements.slice(0, 200) : []})
                } catch { reject(new Error('Resposta inválida de comunicados.')) }
            })
        })
        request.on('timeout', () => request.destroy(new Error('Tempo de consulta esgotado.')))
        request.on('error', reject)
    })
}

const microsoftLogin=require('./app/lunar/microsoft-login.json')
const { createRuntimePrefs } = require('./app/lunar/runtime-prefs.cjs')
const { createJavaChoice } = require('./app/lunar/runtime-choice.cjs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { readState, toggleMod, ensureLunarInstance, identifyLunarInstance } = require('./app/lunar/instance.cjs')
const { gameSettings, saveGameSettings, openFolder, runtimeInfo } = require('./app/lunar/game-options.cjs')
const { authorizeNative }=require('./app/lunar/native-microsoft.cjs')
const { createAccountService } = require('./app/lunar/account.cjs')
const { createPackService } = require('./app/lunar/pack-service.cjs')
const { channelDefault } = require('./app/lunar/channel-default.cjs')
const { playInstance, preparePlaySession, assertCurrentGameSession } = require('./app/lunar/play.cjs')
const { preflightJava } = require('./app/lunar/native-runtime.cjs')
const { isManagedProfile } = require('./app/lunar/pack-install.cjs')

const assets = path.join(__dirname, 'app', 'lunar')
const page = path.join(assets, 'index.html')
const empty = () => ({ instance: null, mods: [] })
let mainWindow, selectedPath, packs, accounts, accountBoot
let closingAfterInstall = false
let runtimeEdit=false
let prefs, javaChoice, launchAbort, launchAccount=null, launchPending=false, gamePid=null, runMarker, gameGeneration=0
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
    if(running())notifyGame({phase:'running',message:'O Minecraft iniciado pelo Lunar está em execução.',busy:true})
    else gamePid=null
}
async function details(){
    const [machine,options]=await Promise.all([runtimeInfo(selectedPath,app.getVersion()),prefs.read()])
    return {...machine,...options,memoryProfile:options.memoryMiB+' MiB',javaDetail:options.javaPath?'Java escolhido por você.':options.javaProvider==='graalvm'?'GraalVM 17 · Liberica NIK.':'Eclipse Temurin 17 x64 automático.'}
}
let pending = Promise.resolve()
app.setName('Lunar SMP')
app.setAppUserModelId('br.lunarsmp.launcher')

function settingsFile() {
    return path.join(app.getPath('userData'), 'lunar-instance-choice.json')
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
    return (await ensureLunarInstance(path.join(userDir(),'instances','lunar-smp-t3'))).path
}

function state() { return selectedPath ? readState(selectedPath) : Promise.resolve(empty()) }

function handle(name, action, serial = true) {
    ipcMain.handle('lunar:' + name, (event, ...args) => {
        if (!mainWindow || event.sender !== mainWindow.webContents ||
            event.senderFrame !== mainWindow.webContents.mainFrame ||
            event.senderFrame.url !== pathToFileURL(page).href) throw new Error('Origem não autorizada.')
        // Uma escolha de pasta não pode concorrer com um clique de mod ou de jogo.
        if (!serial) return action(...args)
        const next = pending.then(() => action(...args))
        pending = next.catch(() => {})
        return next
    })
}

function installHandlers() {
    const editRuntime=fn=>async (...args)=>{
        if(runtimeEdit||javaChoice.busy())return {ok:false,message:'Aguarde a alteração do Java.'}
        runtimeEdit=true
        try{return await fn(...args)}finally{runtimeEdit=false}
    }
    // A browser sign-in may take minutes. It must not lock navigation or cancellation.
    handle('announcements', fetchStaffAnnouncements, false)
    handle('account', async () => {await accountBoot;return accounts.accountState()}, false)
    handle('sign-in', async remember => {await accountBoot;return accounts.signIn(remember===true)}, false)
    handle('sign-out', () => {launchAbort?.abort();return accounts.signOutAndWait()}, false)
    handle('local-profile', async (action,payload) => {await accountBoot;return accounts.localProfile(action,payload)}, false)
    handle('game-options', () => gameSettings(selectedPath))
    handle('save-game-options', values => saveGameSettings(selectedPath, values, {isBusy:async()=>packs.busy()||busyGame()}))
    handle('folder', kind => openFolder(selectedPath,kind,shell))
    handle('runtime', details)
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
                const result=await dialog.showOpenDialog(mainWindow,{title:'Escolha o Java 17',properties:['openFile'],...(process.platform==='win32'?{filters:[{name:'Java 17',extensions:['exe']}]}:{})})
                if(result.canceled||!result.filePaths[0])return {ok:false,canceled:true,message:'Seleção cancelada.'}
                javaPath=result.filePaths[0]
            }
            await prefs.save({javaPath,javaProvider:'temurin'})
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
            'Lunar SMP '+env.version+' | '+env.platform,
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
    handle('install', () => busyGame()?{ok:false,message:'Feche o jogo antes de instalar o modpack.'}:packs.apply())
    handle('choose', async () => {
        if (packs.busy() || busyGame()) return {...await state(),error:'Aguarde a distribuição terminar ou cancele o download antes de trocar a pasta.'}
        const result = await dialog.showOpenDialog(mainWindow, {
            title: 'Selecione outra instância do Lunar SMP',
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
        if(busyGame())return {ok:false,message:'O Lunar já está preparando ou executando o Minecraft.'}
        const session=accounts.getGameSession()
        if(!session)return {ok:false,message:'Entre na conta Lunar ou com a Microsoft para jogar.'}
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

function showLauncher() {
    const win = new BrowserWindow({
        title: 'Lunar SMP', width: 1180, height: 780, minWidth: 850, minHeight: 600,
        backgroundColor: '#0c101e', frame: false, show: false, autoHideMenuBar: true,
        icon: path.join(assets, 'assets', 'temporada.png'),
        webPreferences: {
            preload: path.join(assets, 'bridge.cjs'), sandbox: true,
            nodeIntegration: false, contextIsolation: true, webviewTag: false
        }
    })
    mainWindow = win
    win.removeMenu()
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
    win.on('closed', () => { if (mainWindow === win){mainWindow=null;accounts.lockLocalSession()} })
    win.loadFile(page)
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
    app.on('second-instance', () => {
        if (!mainWindow) return
        if (mainWindow.isMinimized()) mainWindow.restore()
        mainWindow.focus()
    })
    app.whenReady().then(async () => {
        prefs=createRuntimePrefs(userDir())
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
        accounts = createAccountService({app,shell,safeStorage,dataDir:userDir(),clientId:microsoftLogin.clientId,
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
            ensureProfile: async()=>selectedPath=(await ensureLunarInstance(selectedPath||path.join(userDir(),'instances','lunar-smp-t3'))).path,
            onChange: status => {
                if(mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('lunar:pack-status',status)
            }
        })
        void packs.init()
        installHandlers()
        showLauncher()
        app.on('activate', () => { if (!mainWindow) showLauncher() })
    })
    app.on('will-quit', () => accounts?.dispose())
    app.on('before-quit', event => {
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
