'use strict'

// End-to-end test: a real Electron window, a disposable instance, no game process.
const { _electron: electron } = require('playwright-core')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')

const project = path.resolve(__dirname, '..')
const product = require('../package.json')
const floasEdition = product.name === 'floas-smp-launcher'
const apple = 'appleskin-forge-mc1.20.1-2.5.1.jar'
const library = 'CreativeCore_FORGE_v2.12.42_mc1.20.1.jar'
const appleHash = 'e12419e43e3babc810af289403c5cd96bd7f09809b389acc6bb2f122b4b2a426'
const {createHash,randomBytes} = require('node:crypto')
const fixturePassword=()=>randomBytes(18).toString('base64url')
const optionalPath = process.env.LUNAR_E2E_OPTIONAL_JAR
const optionalJava = process.env.LUNAR_E2E_JAVA17
let optionalBytes
const bytes = Buffer.from('fixture only: not a runnable jar')
const initialOptions = 'fullscreen:true\r\nrenderDistance:15\r\nsoundCategory_master:0.37\r\nfixture_other:preserve\r\n'
let testLaunch
const ACCOUNT_PATH='/lunar/api/v1/accounts/'
async function startSite(temp){
    // Exercise the same Node handler the owner deploys. Only the transport is routed
    // to loopback: no real user, production DNS, cloud account or credentials.
    const roots=[project,path.resolve(path.dirname(require.resolve('playwright-core/package.json')),'../..')]
    const f=roots.map(r=>path.join(r,'deploy','accounts','lunar-accounts.cjs')).find(k=>require('node:fs').existsSync(k))
    assert(f,'Backend de contas ausente do ambiente de testes')
    const service=require(f).createAccountsHandler({dataDir:path.join(temp,'private-account-site')})
    const seen=[]
    const server=require('node:http').createServer((req,res)=>{
        if(!req.url.startsWith(ACCOUNT_PATH)){res.writeHead(404);res.end();return}
        res.once('finish',()=>seen.push({route:req.url.slice(ACCOUNT_PATH.length),status:res.statusCode}))
        service(req,res)
    })
    await new Promise((yes,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',yes)})
    const origin='http://127.0.0.1:'+server.address().port
    return {origin,seen,async close(){const done=new Promise(resolve=>server.close(resolve));server.closeAllConnections();await done}}
}

async function prepareLaunch(temp,siteOrigin){
    const packed=process.argv.includes('--pacote')
    const isolated=path.join(temp,'electron-qa')
    const stage=path.join(project,'dist','win-unpacked')
    const harness=packed?path.join(isolated,'resources','app'):isolated
    // The QA executable uses the normal resources/app fallback; the *original*
    // release ASAR is loaded byte-for-byte from staging, after the network guard.
    if(packed){
        async function mirror(src,dest){
            await fs.mkdir(dest,{recursive:true})
            for(const entry of await fs.readdir(src,{withFileTypes:true})){
                const a=path.join(src,entry.name),b=path.join(dest,entry.name)
                if(a===path.join(stage,'resources','app.asar') || a===path.join(stage,'resources','app'))continue
                if(entry.isDirectory())await mirror(a,b)
                else if(entry.isFile()){try{await fs.link(a,b)}catch{await fs.copyFile(a,b,fs.constants.COPYFILE_EXCL)}}
            }
        }
        await mirror(stage,isolated)
    }
    await fs.mkdir(harness,{recursive:true})
    await fs.writeFile(path.join(harness,'package.json'),JSON.stringify({name:'lunar-smp-qa',version:require('../package.json').version,main:'fixture.cjs'}))
    let entry=packed?path.join(stage,'resources','app.asar','index.js'):path.join(project,'index.js')
    if(packed && siteOrigin){
        const special=path.join(temp,'Floas [teste] 100% #1 João')
        await fs.mkdir(special,{recursive:true})
        await fs.copyFile(path.join(stage,'resources','app.asar'),path.join(special,'app.asar'))
        entry=path.join(special,'app.asar','index.js')
    }
    await fs.writeFile(path.join(harness,'fixture.cjs'),`
        'use strict'
        const {app,session,dialog}=require('electron')
        const fs=require('node:fs')
        const guard=globalThis.__lunarTransportQA={blocked:0,entry:${JSON.stringify(entry)},accountOffline:process.env.LUNAR_TEST_ACCOUNT_NETWORK==='off'}
        const stop=()=>{guard.blocked++;throw Error('QA: conexão externa bloqueada antes de DNS/TLS')}
        const expected=process.env.LUNAR_SMOKE_DISPOSABLE
        if(!expected || !fs.existsSync(expected) || require('node:path').resolve(app.getPath('userData'))!==expected)throw Error('QA: userData não está isolado')
        dialog.showErrorBox=(title,detail)=>{fs.writeSync(2,title+': '+detail+'\\n');app.exit(1)}
        app.on('browser-window-created',(_event,win)=>{
            win.show=win.showInactive=win.focus=()=>{}
            win.webContents.setBackgroundThrottling(false)
        })
        for(const scheme of ['node:https','node:http']){require(scheme).request=stop;require(scheme).get=stop}
        const baseFetch=globalThis.fetch.bind(globalThis)
        const routes=['register','login','session','logout'].map(v=>'https://floas-smp.squareweb.app/lunar/api/v1/accounts/'+v)
        globalThis.fetch=(url,options={})=>{
            const value=String(url)
            if(!${JSON.stringify(siteOrigin)} || !routes.includes(value) || options.method!=='POST' || options.redirect!=='error')return stop()
            if(guard.accountOffline)throw Error('QA: serviço de contas indisponível')
            return baseFetch(${JSON.stringify(siteOrigin)}+new URL(value).pathname,{...options,redirect:'error'}).then(response=>{
                Object.defineProperty(response,'url',{value});return response
            })
        }
        // Only the artifact download is replaced. The real IPC, main-process commit,
        // preferences and renderer run unchanged, with a disposable userData directory.
        // The JVM archive and Forge bootstrap are independently exercised outside this UI probe.
        if (!${floasEdition}) {
        const gpath=require('node:path'),graal=require(gpath.join(gpath.dirname(guard.entry),'app','lunar','graalvm.cjs'))
        guard.graalCalls=0
        graal.ensureGraalVM=async function(opts){
            guard.graalCalls++
            if(guard.holdGraal){
                opts.onProgress?.(1024*1024,2*1024*1024)
                await new Promise(resolve=>{guard.releaseGraal=resolve})
                delete guard.releaseGraal
            }
            if(guard.rejectGraal)throw Object.assign(new Error('Download de teste indisponível.'),{publicMessage:'Download de teste indisponível.'})
            return gpath.join(expected,'graal-fixture','bin','java.exe')
        }
        }
        if(require(require('node:path').join(require('node:path').dirname(guard.entry),'package.json')).version!==app.getVersion())throw Error('QA: versão do produto divergente')
        app.whenReady().then(()=>session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_d,cb)=>cb({cancel:true})))
        require(${JSON.stringify(entry)})
    `,'utf8')
    return {packed,entry,harness,executablePath:packed?path.join(isolated,product.productName+'.exe'):(process.env.FLOAS_E2E_ELECTRON || require('electron'))}
}

async function fixture(directory, name, withMods) {
    await fs.mkdir(path.join(directory, 'mods'), {recursive:true})
    await fs.mkdir(path.join(directory, 'config'))
    await fs.writeFile(path.join(directory,'lunar-instance.json'), JSON.stringify({
        format:1,id:'lunar-smp-t3',name,minecraft:'1.20.1',loader:'forge-47.4.28'
    }))
    if (withMods) {
        await fs.writeFile(path.join(directory, 'mods', library),bytes)
        if(optionalPath) {
            optionalBytes=await fs.readFile(optionalPath)
            assert.equal(createHash('sha256').update(optionalBytes).digest('hex'),appleHash,'Fixture opcional precisa ser o build original auditado.')
            await fs.writeFile(path.join(directory,'.lunar-smp-managed.json'),JSON.stringify({
                format:1,id:'lunar-smp-t3',files:[{path:'mods/'+apple,sha256:appleHash}]
            }))
        }
        await fs.writeFile(path.join(directory,'mods',apple),optionalBytes || bytes)
    }
    await fs.writeFile(path.join(directory,'options.txt'),initialOptions)
    return directory
}

async function openTestApp(data,profile,{accountOffline=false}={}) {
    await fs.mkdir(data,{recursive:true})
    await fs.writeFile(path.join(data,floasEdition?'floas-instance-choice.json':'lunar-instance-choice.json'),JSON.stringify({instancePath:profile}))
    const env={...process.env,LUNAR_SMOKE_DISPOSABLE:path.resolve(data),LUNAR_TEST_ACCOUNT_NETWORK:accountOffline?'off':'on'}
    delete env.ELECTRON_RUN_AS_NODE
    const {entry,packed,harness,executablePath}=testLaunch
    if(packed)delete env.NODE_PATH // A release must resolve its own dependencies.
    const app = await electron.launch({args:[`--user-data-dir=${data}`,'--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost',...(packed?[]:[harness])],executablePath,cwd:project,env})
    try {
        assert.deepEqual(await app.evaluate(({app})=>[app.isPackaged,app.getVersion()]),[packed,require('../package.json').version])
        assert.equal(await app.evaluate(()=>globalThis.__lunarTransportQA?.entry),entry)
        return app
    } catch(e){await app.close();throw e}
}

async function expectEntry(page,{escape=false}={}){
    const front=page.locator('#welcome:modal')
    await front.waitFor()
    assert.equal(await page.locator('#welcome-local-hint,#continue-guest,#guest-pack-help').count(),0)
    assert.doesNotMatch(await front.textContent(),/minecraft java edition|visitante|só quer os mods|a senha protege o acesso neste dispositivo|crie uma conta com nickname e senha ou entre na sua/i)
    assert.equal(await front.locator('#welcome-local').isVisible(),true)
    assert.equal(await front.locator('#welcome-sign-in').isVisible(),true)
    assert.equal(await page.locator('#play').isVisible(),false,'O menu não deve aparecer atrás da entrada.')
    if(escape){
        await page.keyboard.press('Escape')
        assert.equal(await front.isVisible(),true,'Escape não pode liberar o menu.')
    }
    // A visible title on top of an interactive menu is not a login gate.
    assert.equal(await page.evaluate(()=>{
        const play=document.getElementById('play')
        play.focus({preventScroll:true})
        return document.activeElement===play
    }),false,'O menu atrás da tela de entrada não pode receber foco.')
}
async function enterLunar(page,name,password){
    await expectEntry(page)
    assert.equal((await page.evaluate(()=>window.lunar.accountState())).signedIn,false)
    await page.locator('#welcome-local').click()
    await page.locator('#local-login-tab').click()
    await page.locator('#local-name').fill(name)
    await page.locator('#local-password').fill(password)
    await page.locator('#local-submit').click()
    await expectSignedHome(page,name)
}
async function expectSignedHome(page,name){
    await page.locator('#welcome').waitFor({state:'hidden'})
    await page.locator('#drawer').waitFor({state:'hidden'})
    await page.locator('#hud-name').filter({hasText:name}).waitFor()
    await page.locator('#play').waitFor()
}

async function checkRememberUi(temp,site,instance){
    const data=path.join(temp,'remember-test'),name='Lembrar_QA',secret=fixturePassword()
    const count=(route,status=200)=>site.seen.filter(x=>x.route===route && x.status===status).length
    let app,page
    async function open(offline=false){
        if(app)await app.close()
        app=await openTestApp(data,instance,{accountOffline:offline})
        page=await app.firstWindow()
        page.setDefaultTimeout(12000)
    }
    try{
        await open()
        await expectEntry(page)
        const cb=page.getByRole('checkbox',{name:'Lembrar de mim neste computador'})
        await cb.waitFor();assert.equal(await cb.isChecked(),false);assert.equal(await cb.isEnabled(),true)
        await page.locator('#welcome-local').click()
        await page.locator('#local-create-tab').click()
        assert.equal(await cb.isVisible(),false,'Não se promete lembrar um cadastro antes do login.')
        await page.locator('#local-name').fill(name);await page.locator('#local-password').fill(secret)
        await page.locator('#local-confirm').fill(secret);await page.locator('#local-submit').click()
        await page.waitForFunction(()=>document.querySelector('#local-login-tab').getAttribute('aria-pressed')==='true'&&!document.querySelector('#local-password').disabled)
        await page.locator('#local-password').fill(secret);await page.locator('#local-submit').click()
        await expectSignedHome(page,name)
        await open();await expectEntry(page,{escape:true})
        assert.equal((await page.evaluate(()=>window.lunar.accountState())).signedIn,false)
        await page.locator('#welcome-remember-slot #remember-me').check()
        await page.locator('#welcome-local').click()
        const local=page.locator('#local-remember-slot #remember-me')
        assert.equal(await local.isChecked(),true,'Consentimento da entrada acompanha o formulário Lunar.')
        if(!await page.locator('#local-name').inputValue())await page.locator('#local-name').fill(name)
        await page.locator('#local-password').fill(secret);await page.locator('#local-submit').click()
        await expectSignedHome(page,name)
        const before=count('login'),sessions=count('session'),outs=count('logout',204)
        await open(true);await expectEntry(page,{escape:true})
        await page.waitForFunction(()=>!document.querySelector('#welcome-local').disabled)
        assert.equal((await page.evaluate(()=>window.lunar.accountState())).signedIn,false)
        assert.match(await page.locator('#welcome-description').innerText(),/conexão|restaurar|internet|confirmar|validar|serviço|sessão/i)
        assert.equal(await page.locator('#play').isVisible(),false)
        await open();await expectSignedHome(page,name)
        assert.equal(count('login'),before,'Restaurar não pode reenviar senha.')
        assert.equal(count('session'),sessions+1,'Um novo processo precisa revalidar com o site.')
        const view=await page.evaluate(async()=>JSON.stringify([await window.lunar.accountState(),localStorage,sessionStorage]))
        assert(!view.includes(secret));assert.doesNotMatch(view,/"(?:sessionToken|refreshToken|refresh_token|accessToken|access_token|password)"\s*:/i)
        await page.locator('#nav-account').click();await page.locator('#account-sign-out').click()
        await expectEntry(page)
        await page.waitForFunction(()=>!document.querySelector('#welcome-local').disabled)
        assert.equal(await page.locator('#remember-me').isChecked(),false)
        await open();await expectEntry(page)
        await page.waitForFunction(()=>!document.querySelector('#welcome-local').disabled)
        assert.equal((await page.evaluate(()=>window.lunar.accountState())).signedIn,false)
        assert.equal(count('session'),sessions+1);assert.equal(count('logout',204),outs+1)
        // Verify opt-in reaches the Microsoft main-process boundary, but never open OAuth for a real person.
        await app.evaluate(({ipcMain})=>{
            ipcMain.removeHandler('lunar:sign-in')
            ipcMain.handle('lunar:sign-in',(_e,remember)=>{
                globalThis.__lunarTransportQA.msRemember=remember
                return {ok:false,message:'Microsoft isolado para teste.'}
            })
        })
        await page.locator('#remember-me').check();await page.locator('#welcome-sign-in').click()
        await page.locator('#welcome-status').filter({hasText:'Microsoft isolado'}).waitFor()
        assert.equal(await app.evaluate(()=>globalThis.__lunarTransportQA.msRemember),true)
        console.log('OK: sem marcar, novo processo pede login. Com Lembrar de mim, o servidor revalidou a conta Lunar e o menu abriu sem reenviar a senha. Sem conexão o menu continuou bloqueado; após Sair, o servidor revogou a sessão e a próxima abertura pediu login. Opt-in Microsoft chegou ao IPC (sem usar conta real).')
    }finally{if(app)await app.close()}
}

async function checkFullMenu(page){
    assert.equal(await page.locator('.rail,.seal,#nav-home').count(),0)
    assert.equal(await page.locator('.game-options .option-grid button').count(),4)
    assert.equal(await page.locator('.option-grid button[data-panel="mods"]').count(),1)
    const session=await page.context().newCDPSession(page)
    try{
        for(const [width,height] of [[540,680],[850,600],[1280,800],[2560,1080]]){
            await session.send('Emulation.setDeviceMetricsOverride',{width,height,mobile:false,deviceScaleFactor:1})
            await page.waitForFunction(([w,h])=>innerWidth===w && innerHeight===h,[width,height])
            const metric=await page.evaluate(()=>{
                const rect=selector=>{
                    const r=document.querySelector(selector).getBoundingClientRect()
                    return [r.left,r.top,r.right,r.bottom]
                }
                const buttons=[...document.querySelectorAll('.option-grid button')]
                return {surface:rect('#panorama-surface'),world:rect('.lunar-panorama-viewport'),menu:rect('.option-grid'),logo:rect('.game-title'),play:rect('#play'),
                    usable:buttons.every(b=>{
                        const r=b.getBoundingClientRect()
                        return r.width>0 && r.height>=32 && r.left>=0 && r.top>=0 && r.right<=innerWidth && r.bottom<=innerHeight &&
                            b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))
                    }), scroll:document.documentElement.scrollWidth, tools:rect('.native-bar')}
            })
            assert.deepEqual(metric.surface,[0,0,width,height]);assert.deepEqual(metric.world,metric.surface)
            assert.ok(metric.usable && metric.scroll===width,'As quatro ações devem estar visíveis, clicáveis e sem rolagem horizontal: '+JSON.stringify([width,height,metric]))
            assert.ok(metric.logo[3]<metric.menu[1],'A logo não deve cobrir as ações.')
            assert.ok(metric.play[0]>=metric.menu[2] || metric.play[1]>=metric.menu[3],'Jogar não deve cobrir as ações.')
            assert.equal(metric.tools[0],0)
        }
    }finally{await session.send('Emulation.clearDeviceMetricsOverride');await session.detach()}
    for(const [name,id,panel] of [['Mods','nav-mods','mods'],['Configurações','nav-settings','settings']]){
        const button=page.locator('.option-grid').getByRole('button',{name,exact:true})
        assert.equal(await button.getAttribute('id'),id);await button.focus();await page.keyboard.press('Enter')
        await page.locator('#'+panel).waitFor();await page.keyboard.press('Escape')
        await page.locator('#drawer').waitFor({state:'hidden'})
        await page.waitForFunction(expected=>document.activeElement?.id===expected,id)
    }
    console.log('OK: sem barra lateral no DOM. Panorama de borda a borda, quatro ações visíveis em 540×680, 850×600, 1280×800 e 2560×1080; Enter abre Mods/Configurações e Escape devolve o foco ao botão central.')
}

// Renderer contract only: replace IPC handlers in this disposable Electron
// process. Never authenticate a fake player with the game or fetch a real pack.
async function checkPlayUi(app,page) {
    await app.evaluate(({ipcMain,BrowserWindow})=>{
        const wc=BrowserWindow.getAllWindows()[0].webContents
        const f=globalThis.__lunarUiFlow={
            calls:[],remote:[],account:{configured:true,available:true,authMode:'native',signedIn:true,status:'signedIn',provider:'microsoft',displayName:'Fixture UI',microsoftAvailable:true,microsoftName:'Fixture UI',localProfiles:[{id:'lunar:nick_qa',username:'Nick_QA',type:'lunar'}]},
            pack:{phase:'checking',stage:'index',hasSource:true,hasPrevious:false,canInstall:false,message:'Consultando o índice do servidor…'}
        }
        wc.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(details,cb)=>{f.remote.push(details.url);cb({cancel:true})})
        const replace=(name,fn)=>{ipcMain.removeHandler('lunar:'+name);ipcMain.handle('lunar:'+name,fn)}
        const push=(phase,stage,props={})=>{
            f.pack={hasSource:f.pack.hasSource,hasPrevious:false,canInstall:phase==='ready',phase,stage,...props}
            wc.send('lunar:pack-status',f.pack)
        }
        f.push=push
        replace('state',()=>({instance:null,mods:[]}))
        replace('pack',()=>f.pack)
        replace('game-status',()=>({phase:'idle',message:'',busy:false}))
        replace('account',()=>f.account)
        replace('local-profile',(_evt,action,payload)=>{
            if(!['selectMicrosoft','login'].includes(action)) throw Error('Unexpected fixture operation')
            const ms=action==='selectMicrosoft'
            if(!ms && ((payload?.id!=='lunar:nick_qa' && payload?.name!=='Nick_QA') || !payload.password))throw Error('Invalid fixture ID')
            f.calls.push(action); f.account={...f.account,provider:ms?'microsoft':'lunar',activeLocalId:ms?null:'lunar:nick_qa',displayName:ms?'Fixture UI':'Nick_QA'}
            wc.send('lunar:account-changed',f.account)
            return {ok:true,account:f.account,message:'Conta selecionada.'}
        })
        replace('cancel',()=>{
            f.calls.push('cancel');f.canceled=true
            push('ready',null,{message:'Download cancelado.'})
            f.finishInstall?.();return f.pack
        })
        replace('install',async()=>{
            const provider=f.account.provider
            if(!provider)throw Error('Download inesperado pela tela de entrada')
            f.calls.push('install:'+provider)
            if(provider==='lunar' && !f.progressTested){
                push('downloading','downloading',{progress:50,hasPrevious:true})
                await new Promise(done=>{f.finishInstall=done}); f.progressTested=true
                if(f.canceled)return {ok:false,message:'Download cancelado.'}
            }
            push('current',null,{hasPrevious:true,message:'Pack público atualizado.'})
            return {ok:true,message:'Download manual: '+provider}
        })
        replace('play',async()=>{
            f.calls.push('play:'+f.account.provider)
            if(f.account.provider==='lunar') return {ok:true,message:'Partida local simulada.'}
            wc.send('lunar:game-status',{phase:'preparing',busy:true,message:'Verificando a instalação…'})
            push('checking','verifying',{done:1,total:4,message:'Conferindo arquivos'})
            await new Promise(resolve=>{f.finish=resolve})
            push('current',null,{hasPrevious:true,message:'Instalação pronta.'})
            wc.send('lunar:game-status',{phase:'idle',busy:false,message:''})
            return {ok:true,message:'Preparação de teste concluída.'}
        })
    })
    const calls=()=>app.evaluate(()=>globalThis.__lunarUiFlow.calls)
    const update=(phase,stage,values)=>app.evaluate((_e,[p,s,v])=>globalThis.__lunarUiFlow.push(p,s,v),[phase,stage,values])
    await page.reload()
    await page.locator('#hud-name').filter({hasText:'Fixture UI'}).waitFor()
    await page.locator('#pack-indicator').filter({hasText:'Consultando índice'}).waitFor()
    assert.doesNotMatch(await page.locator('#profile-version').textContent(),/minecraft java edition/i)
    assert.deepEqual(await calls(),[],'O renderer não iniciou download ou instalação ao abrir.')
    assert.equal(await page.locator('#launch-progress').isVisible(),false)
    // Checking the index must never block the first play on an empty machine.
    await page.locator('#play').click()
    await page.locator('#pack-indicator').filter({hasText:'Conferindo arquivos · 25%'}).waitFor()
    assert.equal(await page.locator('#launch-progress').evaluate(el=>el.value),25)
    assert.equal(await page.locator('#play').isDisabled(),true)
    await update('downloading','downloading',{done:1,total:2,received:12,bytesTotal:30})
    await page.locator('#pack-indicator').filter({hasText:'Baixando arquivos · 40%'}).waitFor()
    await page.locator('#pack-indicator').click()
    await page.locator('#mods').waitFor()
    assert.match(await page.locator('#library-pack-state').innerText(),/1\/2 arquivos/)
    assert.equal(await page.locator('#library-pack-progress').evaluate(el=>el.value),40)
    assert.equal(await page.locator('#cancel-pack').isVisible(),false,'A preparação iniciada por Jogar não deve ser cancelada como download manual.')
    await update('installing','applying',{progress:90,done:9,total:10})
    await page.waitForFunction(()=>document.querySelector('#library-pack-progress').value===90)
    await app.evaluate(()=>globalThis.__lunarUiFlow.finish())
    await page.locator('#library-pack-state').filter({hasText:'Instalação pronta'}).waitFor()
    assert.deepEqual(await calls(),['play:microsoft'])
    await update('error',null,{hasPrevious:true,message:'Falha: https://oculto.fixture.invalid/canal.json?dummy=1'})
    await page.locator('#library-pack-state').filter({hasText:'instalação local foi mantida'}).waitFor()
    assert.doesNotMatch(await page.locator('body').evaluate(el=>el.outerHTML),/oculto\.fixture|canal\.json/)
    await update('unconfigured',null,{hasSource:false,hasPrevious:false})
    await page.locator('#library-pack-state').filter({hasText:'indisponível'}).waitFor()
    assert.equal(await page.locator('#mods-install-pack').isDisabled(),true)
    await update('ready',null,{hasSource:true,canInstall:true,hasPrevious:true})
    await page.keyboard.press('Escape')
    await page.locator('#nav-account').click()
    await page.getByRole('button',{name:'Entrar em Nick_QA',exact:true}).click()
    await page.locator('#local-password').fill(fixturePassword());await page.locator('#local-submit').click()
    await page.locator('#account-name').filter({hasText:'Nick_QA'}).waitFor()
    await page.keyboard.press('Escape')
    await page.locator('#home-install-pack').click()
    await page.locator('#pack-indicator').filter({hasText:'Baixando arquivos · 50%'}).waitFor()
    assert.equal(await page.locator('#launch-progress').evaluate(el=>el.value),50)
    assert.equal(await page.locator('#play').isDisabled(),true)
    await page.locator('#pack-indicator').click()
    await page.getByRole('button',{name:'Cancelar download',exact:true}).click()
    await page.locator('#notice-text').filter({hasText:'Download cancelado.'}).waitFor()
    assert.equal((await page.evaluate(()=>window.lunar.accountState())).provider,'lunar')
    await page.keyboard.press('Escape')
    await page.getByRole('button',{name:'Jogar',exact:true}).click()
    await page.locator('#notice-text').filter({hasText:'Partida local simulada'}).waitFor()
    await page.locator('#nav-mods').click()
    await page.context().setOffline(true)
    await page.locator('#library-pack-state').filter({hasText:'não há conexão'}).waitFor()
    await page.context().setOffline(false)
    await page.keyboard.press('Escape');await page.locator('#nav-account').click()
    await page.getByRole('button',{name:'Usar Fixture UI',exact:true}).click()
    await page.locator('#account-name').filter({hasText:'Fixture UI'}).waitFor()
    await page.getByRole('button',{name:'Entrar em Nick_QA',exact:true}).click()
    await page.locator('#local-password').fill(fixturePassword());await page.locator('#local-submit').click()
    await page.locator('#account-name').filter({hasText:'Nick_QA'}).waitFor()
    await page.keyboard.press('Escape');await page.locator('#nav-mods').click()
    await page.locator('#mods-install-pack').click()
    await page.locator('#notice-text').filter({hasText:'Download manual: lunar'}).waitFor()
    await app.evaluate(({BrowserWindow})=>{
        const f=globalThis.__lunarUiFlow
        f.account={...f.account,provider:null,signedIn:false,status:'signedOut',displayName:null,activeLocalId:null}
        BrowserWindow.getAllWindows()[0].webContents.send('lunar:account-changed',f.account)
    })
    await expectEntry(page,{escape:true})
    assert.equal(await page.locator('#home-install-pack').isVisible(),false)
    assert.equal((await page.evaluate(()=>window.lunar.accountState())).signedIn,false)
    assert.deepEqual(await calls(),['play:microsoft','login','install:lunar','cancel','play:lunar','selectMicrosoft','login','install:lunar'])
    assert.deepEqual(await app.evaluate(()=>globalThis.__lunarUiFlow.remote),[])
    console.log('OK (fixture IPC): início e Mods mantêm download público; progresso e cancelamento manual na biblioteca, alerta de conexão, sem URL em erros nem ações de distribuição nas configurações.')
}

async function run() {
    const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'lunar-ui-')))
    let app,site
    try {
        site=await startSite(temp);testLaunch=await prepareLaunch(temp,site.origin)
        const pw=fixturePassword(), pwB=fixturePassword(), wrong=fixturePassword()
        const data = path.join(temp, 'user-data')
        const profile = await fixture(path.join(data, 'instances', 'lunar-smp-t3'), 'Lunar QA', true)
        const empty = await fixture(path.join(temp, 'Lunar vazio'), 'Lunar vazio', false)
        await checkRememberUi(temp,site,profile)
        if(process.argv.includes('--lembrar'))return
        const pref = path.join(data, 'lunar-instance-choice.json')
        app = await openTestApp(data,profile)
        const page = await app.firstWindow()
        page.setDefaultTimeout(9000)
        const errors = []
        page.on('pageerror', e => errors.push(e.message))
        assert.equal(path.resolve(await app.evaluate(({ app }) => app.getPath('userData'))), data)
        // Abort before any click unless the *actual* renderer is bound to our disposable folder.
        await page.waitForFunction(() => typeof window.lunar?.getState === 'function')
        assert.equal((await page.evaluate(() => window.lunar.getState())).instance?.path, profile)
        const effective=await page.evaluate(()=>window.lunar.accountState())
        assert.equal(effective.configured,true);assert.equal(effective.signedIn,false)
        assert.equal(effective.authMode,'native')
        assert.equal('clientId' in effective,false,'A interface não deve receber o identificador do aplicativo.')
        const obsoleteUI='#microsoft-setup,#client-id,#save-client-id,#restore-client-id,#export-client-id,#manage-microsoft-app,#review-microsoft-app,#welcome-setup,#account-config-info'
        assert.equal(await page.locator(obsoleteUI).count(),0,'Não basta ocultar controles antigos: eles não devem existir.')
        const obsoleteAPI=await page.evaluate(()=>['setMicrosoftClientId','openMicrosoftSetup','exportMicrosoftConfig'].filter(key=>key in window.lunar))
        assert.deepEqual(obsoleteAPI,[])
        assert.doesNotMatch(await page.locator('body').textContent(),/Azure|Entra ID|Configurar login Microsoft|ID do aplicativo|segredo de cliente|clientId/i)
        await page.waitForFunction(()=>!document.getElementById('welcome-sign-in').disabled)
        assert.equal(await page.locator('#welcome-description').isVisible(),false)
        assert.equal(await page.locator('#welcome-sign-in').isDisabled(),false)
        assert.doesNotMatch(await page.locator('.welcome-banner').evaluate(b=>getComputedStyle(b).backgroundImage),/url\(/i)
        assert.equal(await page.locator('.welcome-banner img').evaluate(img=>img.complete && img.naturalWidth>0),true)
        await app.evaluate(({ shell, dialog }, selection) => {
            globalThis.__lunarSmokeLinks = []
            const capture = async url => { globalThis.__lunarSmokeLinks.push(url) }
            const rejectFallback = async () => 'disabled during smoke test'
            const pickFixture = async (_win,options) => {
                if(options.properties.includes('openDirectory'))return {canceled:false,filePaths:[selection]}
                if(options.title?.includes('Java') && globalThis.__lunarSmokeJava) return {canceled:false,filePaths:[globalThis.__lunarSmokeJava]}
                globalThis.__lunarSmokeCanceledFile = (globalThis.__lunarSmokeCanceledFile || 0) + 1
                return {canceled:true,filePaths:[]}
            }
            shell.openExternal = capture
            shell.openPath = rejectFallback
            dialog.showOpenDialog = pickFixture

            if (shell.openExternal !== capture || shell.openPath !== rejectFallback ||
                dialog.showOpenDialog !== pickFixture) throw new Error('Não foi possível isolar os aplicativos externos.')
        }, empty)
        assert.match(await page.locator('#welcome-local').innerText(),/conta lunar/i)
        assert.equal(await page.locator('#welcome-local').isEnabled(),true)
        assert.equal(await page.locator('#welcome-sign-in').isEnabled(),true)
        await expectEntry(page,{escape:true})
        assert.equal(await page.locator('#welcome-offline,#offline-info,#account-offline,#forget-offline').count(),0)
        assert.deepEqual(await page.evaluate(()=>['accountOffline','forgetOffline'].filter(k=>k in window.lunar)),[])
        assert.deepEqual(await app.evaluate(()=>globalThis.__lunarSmokeLinks),[])
        console.log('OK: acesso Microsoft nativo separado de Conta Lunar. Nenhuma credencial real enviada.')
        await page.locator('#welcome-local').click()
        await page.locator('#local-form').waitFor()
        await page.keyboard.press('Escape')
        await page.locator('#welcome').waitFor()
        await page.locator('#welcome-local').click()
        await page.locator('#local-create-tab').click()
        for(const invalid of ['ab','Nome com espaço','Árvore','abcdefghijklmnopq',' Jogador']){
            await page.locator('#local-name').fill(invalid);assert.equal(await page.locator('#local-submit').isDisabled(),true)
            assert.equal(await page.locator('#local-name').getAttribute('aria-invalid'),'true')
        }
        async function submit(target,secret){await target.locator('#local-password').fill(secret);await target.locator('#local-submit').click()}
        await page.locator('#local-name').fill('Lunar_QA');await page.locator('#local-password').fill('curta')
        await page.locator('#local-confirm').fill('curta');assert.equal(await page.locator('#local-submit').isDisabled(),true)
        await page.locator('#local-password').fill(pw);assert.equal(await page.locator('#local-submit').isDisabled(),true)
        const registrations=site.seen.filter(x=>x.route==='register'&&x.status===201).length
        await page.locator('#local-confirm').fill(pw);await page.locator('#local-submit').click()
        await page.waitForFunction(()=>document.getElementById('local-login-tab').getAttribute('aria-pressed')==='true' && !document.getElementById('local-password').disabled && document.getElementById('local-password').value==='')
        assert.equal(site.seen.filter(x=>x.route==='register'&&x.status===201).length,registrations+1)
        assert.equal((await page.evaluate(()=>window.lunar.accountState())).signedIn,false)
        assert.equal(await page.locator('#play').isVisible(),false)
        await submit(page,wrong);await page.locator('#notice.error').waitFor()
        assert.equal((await page.evaluate(()=>window.lunar.accountState())).signedIn,false)
        await submit(page,pw);await expectSignedHome(page,'Lunar_QA')
        await page.locator('#nav-account').click();await page.locator('#account-name').filter({hasText:'Lunar_QA'}).waitFor()
        assert.equal(await page.getByRole('button',{name:/^(editar|excluir) lunar_qa/i}).count(),0)
        await page.locator('#account-sign-out').click();await expectEntry(page,{escape:true})
        await enterLunar(page,'Lunar_QA',pw)
        const publicView=await page.evaluate(async()=>JSON.stringify([await window.lunar.accountState(),localStorage,sessionStorage]))
        for(const secret of [pw,pwB,wrong])assert.ok(!publicView.includes(secret))
        console.log('OK: cadastro no backend não abre o menu; senha incorreta é recusada, senha correta abre, logout bloqueia. Nenhuma credencial da fixture no estado público.')
        await checkFullMenu(page)
        await page.locator('#nav-scenes').click()
        const gallery=page.locator('#gallery-host [data-scene-id]')
        const catalog=await page.evaluate(()=>window.LunarPanoramas.scenes.map(({id,kind})=>({id,kind})))
        assert.ok(catalog.length>=5 && catalog.every(s=>s.kind==='cube'))
        assert.deepEqual(await gallery.evaluateAll(nodes=>nodes.map(n=>n.dataset.sceneId)),catalog.map(s=>s.id))
        const cubeLoaded=id=>{
            const v=document.querySelector('.lunar-panorama-viewport'),faces=v?.querySelectorAll('.lunar-panorama-world img') || []
            return v?.dataset.scene===id && v.dataset.mode==='cube' && faces.length===6 && [...faces].every(img=>img.complete && img.naturalWidth>0)
        }
        for(let i=0;i<catalog.length;i++){
            await gallery.nth(i).click();await page.waitForFunction(cubeLoaded,catalog[i].id)
        }
        const sceneId=catalog.at(-1).id,sceneName=await gallery.last().locator('strong').innerText()
        await page.keyboard.press('Escape')
        await page.locator('#drawer').waitFor({state:'hidden'})
        assert.equal(await page.locator('#scene-caption').innerText(),sceneName)
        await page.reload()
        await enterLunar(page,'Lunar_QA',pw)
        await page.locator('#scene-caption').filter({hasText:sceneName}).waitFor()
        await page.waitForFunction(cubeLoaded,sceneId)
        assert.equal((await page.evaluate(()=>window.lunar.accountState())).provider,'lunar')
        console.log('OK: os '+catalog.length+' panoramas da galeria carregaram seis faces locais cada; a escolha permaneceu após reload. Sem PNG estático como fundo de boas-vindas.')
        await page.locator('#profile-name').filter({ hasText: 'Lunar QA' }).waitFor()
        assert.match(await page.locator('#profile-version').innerText(), /1\.20\.1/)
        assert.match(await page.locator('#profile-version').innerText(), /Forge 47\.4\.28/)
        const initialPack=await page.evaluate(()=>window.lunar.getPack())
        assert.equal(initialPack.hasSource,true)
        assert.equal('source' in initialPack,false)
        assert.ok(await app.evaluate(()=>globalThis.__lunarTransportQA.blocked)>0,'A consulta inicial foi interceptada antes de qualquer acesso de rede.')
        assert.deepEqual(await page.evaluate(()=>['setPackSource','checkPack','installLocalPack'].filter(k=>k in window.lunar)),[])
        assert.equal(await page.locator('#settings-distribution,#source-url,#check-pack,#install-local-pack,[data-setting-page="distribution"],input[type="url"]').count(),0)
        console.log('OK: canal interno confirmado apenas por booleano. Consulta interceptada antes de DNS/TLS, sem rede; URL, edição, verificação manual e importação ZIP ausentes da interface e da bridge.')
        console.log('OK: janela Electron conectada à instância temporária; versão e inventário exibidos.')

        await page.locator('#nav-mods').click()
        const list = page.locator('#mod-list')
        const filter = page.locator('#filter'), search = page.locator('#search')
        assert.match(await page.locator('#mod-overview').innerText(), /2/)
        await list.getByText('AppleSkin', { exact: true }).waitFor()
        await list.getByText(library, { exact: true }).waitFor()
        const appRow=list.locator('article').filter({has:page.getByText(apple,{exact:true})})
        const libRow=list.locator('article').filter({has:page.getByText(library,{exact:true})})
        assert.ok((await appRow.locator('.mod-reason').innerText()).trim())
        assert.ok((await libRow.locator('.mod-reason').innerText()).trim())
        assert.equal(await libRow.getByRole('switch').count(),0)
        if(!optionalBytes)assert.match(await appRow.locator('.mod-guard').innerText(),/recibo|auditado/i)
        await filter.selectOption('locked')
        await list.getByText(library, { exact: true }).waitFor()
        assert.equal(await list.getByText('AppleSkin', {exact:true}).count(),optionalBytes ? 0 : 1)
        await filter.selectOption('optional')
        assert.equal(await list.getByRole('switch').count(),optionalBytes ? 1 : 0)
        await filter.selectOption('all')
        await search.fill('appleskin-forge')
        await list.getByText('AppleSkin',{exact:true}).waitFor()
        assert.equal(await list.getByText(library,{exact:true}).count(),0)
        await search.fill('sem-resultado-12345')
        await list.getByText('Nenhum resultado').waitFor()
        await search.fill('')
        const switched=path.join(profile,'mods',apple+'.disabled')
        if(optionalBytes){
            await list.getByRole('switch').click()
            await page.waitForFunction(async()=>(await window.lunar.getState()).mods.find(m=>m.name==='AppleSkin')?.enabled===false)
            assert.deepEqual(await fs.readFile(switched),optionalBytes)
            await assert.rejects(fs.access(path.join(profile,'mods',apple)),{code:'ENOENT'})
            await page.locator('#filter').selectOption('disabled')
            assert.equal(await list.getByRole('switch').getAttribute('aria-checked'),'false')
            await page.reload();await enterLunar(page,'Lunar_QA',pw);await page.locator('#nav-mods').click();await filter.selectOption('disabled')
            await list.getByText('AppleSkin',{exact:true}).waitFor()
            await list.getByRole('switch').click()
            await page.waitForFunction(async()=>(await window.lunar.getState()).mods.find(m=>m.name==='AppleSkin')?.enabled===true)
            assert.deepEqual(await fs.readFile(path.join(profile,'mods',apple)),optionalBytes)
            await assert.rejects(fs.access(switched),{code:'ENOENT'})
            console.log('OK: build opcional autêntico habilitado/desabilitado em disco temporário; persistência após reload.')
        } else {
            assert.equal(await list.getByRole('switch').count(),0)
            const refusal=await page.evaluate(id=>window.lunar.toggleMod(id,false),apple)
            assert.ok(refusal.error);assert.deepEqual(await fs.readFile(path.join(profile,'mods',apple)),bytes)
            console.log('OK: arquivo não verificado com nome conhecido ficou protegido; filtro e busca conferidos.')
        }
        assert.deepEqual(await fs.readFile(path.join(profile,'mods',library)),bytes)
        await page.keyboard.press('Escape')
        await page.locator('#drawer').waitFor({state:'hidden'})
        // Never call a real local game launch: checkPlayUi covers the button in a dry-run renderer fixture.
        assert.equal((await page.evaluate(()=>window.lunar.accountState())).provider,'lunar')
        assert.deepEqual(await app.evaluate(()=>globalThis.__lunarSmokeLinks),[])
        await page.locator('#nav-settings').click()
        assert.equal(await page.locator('#settings-game').getAttribute('aria-pressed'),'true')
        assert.deepEqual(await page.locator('.settings-tabs button').allTextContents(),['Jogo','Aparência'])
        await page.locator('#settings-appearance').click()
        await page.locator('#animations').waitFor()
        await page.locator('#settings-game').click()
        await page.locator('#distance-value').filter({hasText:'15 chunks'}).waitFor()
        assert.equal(await page.locator('#volume-value').innerText(),'37%')
        assert.equal(await page.locator('#game-fullscreen').isChecked(),true)
        const originalRuntime=await page.evaluate(()=>window.lunar.runtimeInfo())
        const ram=page.locator('#ram-mib')
        const javaLabel=page.locator('#java-path')
        assert.equal(originalRuntime.javaPath,'','o perfil temporário deve iniciar no Java gerenciado')
        const automaticLabel=(await javaLabel.filter({hasText:/Temurin/i}).innerText()).trim()
        assert.match(automaticLabel,/\b17\b/)
        assert.match(automaticLabel,/automático|gerenciado/i)
        const floorGiB=Math.ceil(originalRuntime.minMemoryMiB/1024)*1024
        const ceilingGiB=Math.floor(originalRuntime.maxMemoryMiB/1024)*1024
        assert.ok(floorGiB<=ceilingGiB)
        await ram.fill('1');await page.locator('#save-runtime').click()
        assert.equal(await ram.evaluate(el=>el.validity.valid),false)
        const exact=Math.min(8192,ceilingGiB)
        const normalized=Math.min(10240,ceilingGiB)
        const raw=Math.max(floorGiB,normalized-240)
        async function saveRam(typed,expected,withEnter){
            await ram.fill(String(typed))
            assert.equal(await ram.inputValue(),String(typed),'não reescrever enquanto digita')
            if(withEnter)await ram.press('Enter');else await page.locator('#save-runtime').click()
            await page.waitForFunction(v=>{
                const field=document.querySelector('#ram-mib')
                return !field.disabled && field.valueAsNumber===v
            },expected)
            await page.waitForFunction(async v=>(await window.lunar.runtimeInfo()).memoryMiB===v,expected)
            const disk=JSON.parse(await fs.readFile(path.join(data,'lunar-runtime.json'),'utf8'))
            assert.equal(disk.memoryMiB,expected)
        }
        await saveRam(raw,normalized,false)
        await page.keyboard.press('Escape');await page.locator('#drawer').waitFor({state:'hidden'})
        await page.locator('#nav-settings').click()
        await page.waitForFunction(v=>!document.querySelector('#ram-mib').disabled && document.querySelector('#ram-mib').valueAsNumber===v,normalized)
        await saveRam(exact,exact,true)
        console.log('OK: RAM no perfil temporário: '+raw+' MiB → '+normalized+' MiB ao salvar; persistiu no disco e ao reabrir. Enter manteve '+exact+' MiB exatos.')
        const selector=page.getByLabel('Distribuição do Java 17',{exact:true}),javaStatus=page.locator('#java-download-status')
        assert.equal(await selector.inputValue(),'temurin')
        assert.match((await selector.locator('option[value="graalvm"]').textContent()),/GraalVM 17/)
        await app.evaluate(()=>{const g=globalThis.__lunarTransportQA;g.holdGraal=true;g.rejectGraal=true})
        await selector.selectOption('graalvm')
        await javaStatus.filter({hasText:/GraalVM 17/i}).waitFor()
        assert.equal(await selector.isDisabled(),true)
        assert.equal(await selector.inputValue(),'temurin','não exibir a troca como concluída antes de baixar')
        await page.waitForFunction(()=>document.querySelector('#java-provider').disabled)
        await app.evaluate(async()=>{
            const g=globalThis.__lunarTransportQA,until=Date.now()+8000
            while(!g.releaseGraal&&Date.now()<until)await new Promise(r=>setTimeout(r,20))
            if(!g.releaseGraal)throw Error('IPC não chegou ao preparador GraalVM')
            g.releaseGraal();g.holdGraal=false
        })
        await page.waitForFunction(()=>!document.querySelector('#java-provider').disabled)
        assert.equal(await selector.inputValue(),'temurin')
        assert.equal((await page.evaluate(()=>window.lunar.runtimeInfo())).javaProvider,'temurin')
        assert.ok(await javaStatus.textContent(),'a falha deve ser informada no controle usado')
        await app.evaluate(()=>{globalThis.__lunarTransportQA.rejectGraal=false})
        await selector.selectOption('graalvm')
        await javaLabel.filter({hasText:/GraalVM/}).waitFor()
        await page.waitForFunction(()=>!document.querySelector('#java-provider').disabled)
        assert.equal(await selector.inputValue(),'graalvm')
        const chosen=await page.evaluate(()=>window.lunar.runtimeInfo())
        assert.equal(chosen.javaProvider,'graalvm');assert.equal(chosen.javaPath,'');assert.equal(chosen.memoryMiB,exact)
        assert.equal(JSON.parse(await fs.readFile(path.join(data,'lunar-runtime.json'),'utf8')).javaProvider,'graalvm')
        const attempts=await app.evaluate(()=>globalThis.__lunarTransportQA.graalCalls)
        assert.equal(attempts,2,'cada seleção iniciou exatamente uma preparação')
        await selector.selectOption('temurin')
        await page.waitForFunction(()=>!document.querySelector('#java-provider').disabled&&document.querySelector('#java-provider').value==='temurin')
        assert.equal((await page.evaluate(()=>window.lunar.runtimeInfo())).javaProvider,'temurin')
        assert.equal(await app.evaluate(()=>globalThis.__lunarTransportQA.graalCalls),attempts,'voltar ao Temurin não transfere GraalVM')
        console.log('OK: seletor manteve Temurin durante a preparação e após falha simulada; repetição confirmou GraalVM via IPC e disco, sem mudar RAM; voltar ao Temurin não preparou GraalVM.')
        await page.locator('#choose-java').click()
        await page.locator('#notice-text').filter({hasText:/cancelada/i}).waitFor()
        assert.equal((await page.evaluate(()=>window.lunar.runtimeInfo())).javaPath,'')
        assert.equal((await javaLabel.innerText()).trim(),automaticLabel)
        console.log('OK: RAM inválida recusada; o Java padrão nas Configurações é Temurin 17 automático. Cancelar escolha manual preservou esse padrão.')
        if(optionalJava) {
            const supplied=path.resolve(optionalJava)
            assert.ok((await fs.stat(supplied)).isFile())
            await app.evaluate((_e,java)=>{globalThis.__lunarSmokeJava=java},supplied)
            await page.locator('#choose-java').click()
            await page.waitForFunction(async java=>(await window.lunar.runtimeInfo()).javaPath===java,supplied)
            await javaLabel.filter({hasText:supplied}).waitFor()
            assert.equal(await selector.inputValue(),'manual')
            await page.locator('#reset-java').click()
            await page.waitForFunction(async()=>(await window.lunar.runtimeInfo()).javaPath==='')
            await page.waitForFunction(s=>document.querySelector('#java-path').textContent.trim()===s,automaticLabel)
            await app.evaluate(()=>{delete globalThis.__lunarSmokeJava})
            console.log('OK: caminho de um Java local selecionado na fixture e modo automático restaurado, sem iniciar a JVM.')
        }
        await selector.selectOption('graalvm')
        await page.waitForFunction(()=>!document.querySelector('#java-provider').disabled&&document.querySelector('#java-provider').value==='graalvm')
        await page.locator('#game-volume').focus()
        await page.keyboard.press('ArrowRight')
        assert.equal(await page.locator('#volume-value').innerText(),'38%')
        await page.locator('#game-distance').focus()
        await page.keyboard.press('ArrowRight')
        assert.equal(await page.locator('#distance-value').innerText(),'16 chunks')
        await page.locator('#save-game').click()
        const saveNotice=page.locator('#notice-text').filter({hasText:/Opções salvas|Feche o Minecraft/})
        await saveNotice.waitFor()
        const actual=await fs.readFile(path.join(profile,'options.txt'),'utf8')
        if ((await saveNotice.innerText()).includes('Opções salvas')) {
            assert.equal(actual,initialOptions.replace('15','16').replace('0.37','0.38'))
            console.log('OK: distância e volume da fixture exibidos, alterados e salvos sem afetar opções independentes.')
        } else {
            assert.equal(actual,initialOptions)
            console.log('OK: distância e volume da fixture exibidos; a proteção para Java ativo recusou salvar, mantendo o arquivo intacto.')
        }
        await page.locator('#profile-path').click()
        await page.locator('#instance-path').filter({hasText:'Lunar vazio'}).waitFor()
        await page.keyboard.press('Escape')
        await page.locator('#drawer').waitFor({state:'hidden'})
        await page.locator('#profile-name').filter({ hasText: 'Lunar vazio' }).waitFor()
        await page.locator('#nav-mods').click()
        await filter.selectOption('all')
        assert.equal(await list.getByRole('switch').count(), 0)
        assert.ok((await list.innerText()).trim().length > 0, 'Biblioteca vazia precisa de instruções.')
        assert.equal(JSON.parse(await fs.readFile(pref, 'utf8')).instancePath, empty)
        assert.deepEqual(errors, [])
        console.log('OK: troca de pasta, preferência salva e biblioteca vazia, sem exceções no renderer.')
        await page.evaluate(()=>localStorage.setItem('lunar.welcome-complete','yes'))
        await app.close()
        app=null
        app=await openTestApp(data,profile)
        const returned=await app.firstWindow()
        await expectEntry(returned,{escape:true})
        const saved=await returned.evaluate(()=>window.lunar.accountState())
        assert.equal(saved.signedIn,false);assert.equal(saved.provider,null);assert.equal(saved.activeLocalId,null)
        assert.deepEqual(saved.localProfiles.map(p=>p.username),['Lunar_QA'])
        assert.equal((await returned.evaluate(()=>window.lunar.play())).ok,false)
        await enterLunar(returned,'Lunar_QA',pw)
        await returned.locator('#nav-settings').click()
        await returned.locator('#java-path').filter({hasText:/GraalVM 17/}).waitFor()
        assert.equal(await returned.locator('#java-provider').inputValue(),'graalvm')
        assert.equal(await app.evaluate(()=>globalThis.__lunarTransportQA.graalCalls),0,'reabrir Configurações não inicia download')
        await returned.locator('#reset-java').click()
        await returned.waitForFunction(()=>!document.querySelector('#java-provider').disabled&&document.querySelector('#java-provider').value==='temurin')
        assert.equal((await returned.evaluate(()=>window.lunar.runtimeInfo())).memoryMiB,exact)
        console.log('OK: outro processo com o mesmo perfil de teste leu GraalVM 17 sem reinstalar; Restaurar Temurin preservou a RAM.')
        await app.close();app=null
        const ancient='{"version":1,"profiles":[],"lastSelection":null,"activeLocalId":null,"nextId":1}'
        const pc2=path.join(temp,'second-computer')
        await fs.mkdir(pc2);await fs.writeFile(path.join(pc2,'local-profiles.json'),ancient)
        app=await openTestApp(pc2,empty)
        const second=await app.firstWindow();second.setDefaultTimeout(9000)
        await expectEntry(second,{escape:true})
        assert.equal((await second.evaluate(()=>window.lunar.accountState())).localProfiles.length,0)
        await second.locator('#welcome-local').click();await second.locator('#local-create-tab').click()
        await second.locator('#local-name').fill('lUnAr_Qa');await second.locator('#local-password').fill(pwB)
        await second.locator('#local-confirm').fill(pwB);await second.locator('#local-submit').click()
        await second.locator('#notice.error').waitFor();assert(site.seen.some(x=>x.route==='register'&&x.status===409))
        await second.locator('#local-login-tab').click();await second.locator('#local-name').fill('Lunar_QA')
        await submit(second,pwB);await second.locator('#notice.error').waitFor()
        assert.equal((await second.evaluate(()=>window.lunar.accountState())).signedIn,false)
        await app.evaluate(()=>{globalThis.__lunarTransportQA.accountOffline=true})
        await submit(second,pw);await second.locator('#notice.error').waitFor()
        await second.waitForFunction(()=>!document.getElementById('local-password').disabled && document.getElementById('local-password').value==='')
        assert.equal((await second.evaluate(()=>window.lunar.accountState())).signedIn,false)
        assert.equal((await second.evaluate(()=>window.lunar.play())).ok,false)
        await app.evaluate(()=>{globalThis.__lunarTransportQA.accountOffline=false})
        await submit(second,pw);await expectSignedHome(second,'Lunar_QA')
        assert.equal((await second.evaluate(()=>window.lunar.accountState())).localProfiles[0].uuid,saved.localProfiles[0].uuid)
        assert.equal(await fs.readFile(path.join(pc2,'local-profiles.json'),'utf8'),ancient)
        const history=await fs.readFile(path.join(pc2,'lunar-account-history.json'),'utf8')
        for(const secret of [pw,pwB,wrong])assert(!history.includes(secret))
        assert.doesNotMatch(history,/"(?:hash|salt|token|password|verifier)"\s*:/i)
        console.log('OK: outro processo e outro userData, sem cadastro prévio: apelido duplicado recusado pelo site; senha errada recusada, site fora do ar não libera; senha original entra com o mesmo UUID. Dados locais antigos preservados e histórico sem credenciais.')
        await app.close();app=null
        const rememberedData=path.join(temp,'remembered-ms-data')
        await fs.mkdir(rememberedData)
        const lastStore=JSON.parse(history);lastStore.lastSelection={type:'microsoft'}
        await fs.writeFile(path.join(rememberedData,'lunar-account-history.json'),JSON.stringify(lastStore))
        app=await openTestApp(rememberedData,empty)
        const remembered=await app.firstWindow()
        assert.equal(path.resolve(await app.evaluate(({app})=>app.getPath('userData'))),rememberedData)
        await remembered.waitForFunction(()=>typeof window.lunar?.getState==='function')
        assert.equal((await remembered.evaluate(()=>window.lunar.getState())).instance?.path,empty)
        const previous=await remembered.evaluate(()=>window.lunar.accountState())
        assert.deepEqual(previous.lastSelection,{type:'microsoft'})
        assert.equal(previous.signedIn,false);assert.equal(previous.provider,null);assert.equal(previous.microsoftAvailable,false)
        await expectEntry(remembered,{escape:true})
        assert.equal(await remembered.locator('#hud-name').textContent(),'Sem sessão')
        assert.equal(await remembered.locator('#home-install-pack').isVisible(),false)
        assert.equal((await remembered.evaluate(()=>window.lunar.play())).ok,false)
        await remembered.reload()
        await expectEntry(remembered,{escape:true})
        await enterLunar(remembered,'Lunar_QA',pw)
        await remembered.locator('#profile-name').filter({hasText:'Lunar vazio'}).waitFor()
        console.log('OK: o histórico de nomes Microsoft, sozinho, não abre o menu nem autoriza a partida. Sem descrição local, botão ou texto de visitante. Reabrir exibe as duas opções de conta; login Lunar dá acesso ao modpack.')
        await checkPlayUi(app,remembered)
        await app.close();app=null
        const runningData=path.join(temp,'running-data')
        await fs.mkdir(runningData,{recursive:true})
        // The QA runner is a live, harmless PID, not a Minecraft process. Exercise
        // the real launcher's "profile already in use" branch against fixture files.
        await fs.writeFile(path.join(runningData,'lunar-running.json'),JSON.stringify({pid:process.pid}))
        app=await openTestApp(runningData,profile)
        const runningWindow=await app.firstWindow()
        const selected=await runningWindow.evaluate(()=>window.lunar.getState())
        assert.equal(selected.instance?.path,profile)
        assert.equal((await runningWindow.evaluate(()=>window.lunar.gameStatus())).busy,true)
        await expectEntry(runningWindow,{escape:true})
        assert.equal(await runningWindow.locator('#nav-mods').isVisible(),false)
        const refused=await runningWindow.evaluate(id=>window.lunar.toggleMod(id,false),apple)
        assert.match(refused.error,/feche o jogo/i)
        assert.deepEqual(await fs.readFile(path.join(profile,'mods',apple)),optionalBytes||bytes)
        await assert.rejects(fs.access(path.join(profile,'mods',apple+'.disabled')),{code:'ENOENT'})
        console.log('OK: perfil em uso simulado por PID do próprio teste; sem sessão o menu Mods ficou oculto e o IPC recusou o toggle, sem alterar o JAR.')
    } finally {
        try { if (app) await app.close() }
        finally { if(site) await site.close(); await fs.rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 180 }) }
    }
}

async function checkLocalRegistration(temp) {
    const site = await startSite(temp)
    let app
    try {
        const instance = path.join(temp,'accounts-instance')
        await require('../app/lunar/instance.cjs').ensureLunarInstance(instance)
        testLaunch = await prepareLaunch(temp,site.origin)
        app = await openTestApp(path.join(temp,'accounts-data'),instance)
        const page = await app.firstWindow()
        page.setDefaultTimeout(9000)
        await page.waitForFunction(()=>!document.querySelector('#welcome-sign-in').disabled)
        assert.equal((await page.evaluate(()=>window.lunar.accountState())).available,true)
        const name = 'FloasTest'
        const password = fixturePassword()
        await page.locator('#welcome-local').click()
        async function register() {
            await page.locator('#local-create-tab').click()
            await page.locator('#local-name').fill(name)
            await page.locator('#local-password').fill(password)
            await page.locator('#local-confirm').fill(password)
            await page.locator('#local-submit').click()
            await page.waitForFunction(()=>!document.querySelector('#local-password').disabled)
            assert.equal(await page.locator('#local-password').inputValue(),'')
            assert.equal(await page.locator('#local-confirm').inputValue(),'')
        }
        await register()
        assert.match(await page.locator('#notice-text').textContent(),/criada/i)
        assert.equal(await page.locator('#local-name').inputValue(),name)
        assert.equal(await page.locator('#local-login-tab').getAttribute('aria-pressed'),'true')
        assert.equal((await page.evaluate(()=>window.lunar.accountState())).signedIn,false)
        await register()
        assert.match(await page.locator('#notice-text').textContent(),/reservado/i)
        await page.locator('#local-login-tab').click()
        await page.locator('#local-name').fill(name)
        await page.locator('#local-password').fill(password)
        await page.locator('#local-submit').click()
        await page.waitForFunction(()=>!document.querySelector('#drawer').open)
        const state = await page.evaluate(()=>window.lunar.accountState())
        assert.equal(state.signedIn,true)
        assert.equal(state.displayName,name)
        assert.deepEqual(site.seen.slice(0,3).map(x=>x.status),[201,409,200])
        assert.equal(state.provider,'lunar')
        // Keep the real account and renderer. Stop at the play IPC boundary before downloading the game.
        await app.evaluate(({ipcMain})=>{
            globalThis.__floasPlayCalls=[]
            ipcMain.removeHandler('lunar:play')
            ipcMain.handle('lunar:play',(_event,...args)=>{
                globalThis.__floasPlayCalls.push(args.length)
                return {ok:true,message:'Partida local solicitada.'}
            })
        })
        await page.locator('#play').click()
        await page.locator('#notice-text').filter({hasText:'Partida local solicitada.'}).waitFor()
        assert.deepEqual(await app.evaluate(()=>globalThis.__floasPlayCalls),[0])
        assert.equal(await page.locator('#drawer').isVisible(),false)
        console.log('OK: cadastro, nickname reservado, login local e clique em Jogar até o IPC.')
    } finally {
        try { if (app) await app.close() } finally { await site.close() }
    }
}

async function runFloas() {
    const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'floas-ui-')))
    let app
    try {
        await checkLocalRegistration(await fs.mkdtemp(path.join(temp, 'local-')))
        const instance = path.join(temp, 'instance')
        const data = path.join(temp, 'user-data')
        const mods = path.join(instance, 'mods')
        const animation = 'floas-animation-ram-1.0.0-forge-1.20.1.jar'
        const bubble = 'BubbleChat-0.2.4-beta-Ovo.1-Forge-1.20.1.jar'
        const sha256 = '1c57f15e6ac99b73b0d41a99c76bf6ec81201857186c6f7fe5cbcf9003e385d5'
        const fixturePath = process.env.FLOAS_E2E_OPTIONAL_JAR
        const original = fixturePath ? await fs.readFile(fixturePath) : bytes
        if (fixturePath) assert.equal(createHash('sha256').update(original).digest('hex'), sha256)
        await require('../app/lunar/instance.cjs').ensureLunarInstance(instance)
        const official = fixturePath ? original : Buffer.from('build oficial do teste')
        const manifest = {
            format:2, id:'floas-smp', minecraft:'1.20.1', loader:'forge-47.4.28', version:'1.0.3',
            files: [
                {path:'mods/'+animation, optional:true, modId:'floasanimram', size:official.length,
                    sha256:createHash('sha256').update(official).digest('hex'), url:'https://fixture.example.org/animation'},
                {path:'mods/'+bubble, optional:false, size:bytes.length,
                    sha256:createHash('sha256').update(bytes).digest('hex'), url:'https://fixture.example.org/bubble'}
            ]
        }
        await require('../app/lunar/pack-files.cjs').installFiles(manifest, instance, {
            fetchImpl:async url=>new Response(url.endsWith('/animation') ? official : bytes)
        })
        if (!fixturePath) await fs.writeFile(path.join(mods, animation), original)
        testLaunch = await prepareLaunch(temp, null)
        app = await openTestApp(data, instance)
        const page = await app.firstWindow()
        const errors = []
        page.on('pageerror', e => errors.push(e.message))
        page.setDefaultTimeout(15000)
        const prefs = await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences())
        assert.equal(prefs.contextIsolation, true)
        assert.equal(prefs.nodeIntegration, false)
        assert.equal(prefs.sandbox, true)
        await page.locator('#welcome:modal #welcome-title').filter({hasText:'Entrar no FloasSMP'}).waitFor()
        await page.keyboard.press('Escape')
        assert.equal(await page.locator('#welcome:modal').isVisible(), true)
        assert.equal(await page.locator('#welcome-local').isVisible(), true)
        assert.match(await page.locator('#welcome-local').innerText(),/nickname|conta local/i)
        assert.equal(await page.locator('#menu-toggle').count(),1)
        assert.equal(await page.locator('.top-quick-actions .quick-action').count(),3)
        assert.equal(await page.locator('#launcher-menu').isVisible(),false)
        assert.equal(await page.locator('#welcome-sign-in').isVisible(), true)
        assert.equal(await page.evaluate(() => typeof window.require), 'undefined')
        assert.equal((await page.evaluate(() => window.lunar.accountState())).signedIn, false)
        assert.match((await page.evaluate(() => window.lunar.play())).message, /Microsoft/)
        await page.locator('#browse-pack').click()
        const animationRow = page.locator('.mod-row').filter({hasText:animation})
        const bubbleRow = page.locator('.mod-row').filter({hasText:bubble})
        await animationRow.waitFor()
        await bubbleRow.locator('.protected').waitFor()
        assert.equal(await bubbleRow.getByRole('switch').count(), 0)
        const denied = await page.evaluate(file => window.lunar.toggleMod(file, false), bubble)
        assert.ok(denied.error)
        assert.deepEqual(await fs.readFile(path.join(mods, bubble)), bytes)
        const control = animationRow.getByRole('switch')
        if (fixturePath) {
            await control.click()
            await page.waitForFunction(() => !!document.querySelector('.mod-row [role=switch][aria-checked=false]'))
            assert.deepEqual(await fs.readFile(path.join(mods, animation+'.disabled')), original)
            await page.locator('#filter').selectOption('disabled')
            assert.equal(await bubbleRow.count(), 0)
            await page.locator('#filter').selectOption('all')
            await control.click()
            await page.waitForFunction(() => !!document.querySelector('.mod-row [role=switch][aria-checked=true]'))
            assert.deepEqual(await fs.readFile(path.join(mods, animation)), original)
        } else {
            await animationRow.locator('.protected').waitFor()
            const rejected = await page.evaluate(file => window.lunar.toggleMod(file, false), animation)
            assert.ok(rejected.error, 'Um arquivo com hash errado precisa continuar protegido.')
        }
        await page.locator('#search').fill('BubbleChat')
        await bubbleRow.waitFor()
        assert.equal(await animationRow.count(), 0)
        assert.equal((await page.evaluate(() => window.lunar.playInstalled())).ok, false)
        assert.deepEqual(errors, [])
        console.log('FloasSMP '+product.version+' OK: interface real, login obrigatório para jogar, consulta de mods sem conta, BubbleChat protegido, busca e isolamento do renderer. '+(fixturePath?'Opcional oficial desligado e religado pela interface.':'Arquivo fora do hash oficial permaneceu protegido.'))
    } finally {
        try { if (app) await app.close() }
        finally { await fs.rm(temp, {recursive:true, force:true, maxRetries:5}) }
    }
}

;(floasEdition ? runFloas() : run()).catch(error => { console.error(error); process.exitCode = 1 })
