'use strict'

const $ = id => document.getElementById(id)
const api = window.lunar
const ns = 'http://www.w3.org/2000/svg'
const state = { instance: null, mods: [] }
let currentView = 'home'
let busy = false
let gameSession={phase:'idle',message:'',busy:false}
let noticeTimer

function icon(name) {
    const svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('class', 'ico')
    svg.setAttribute('aria-hidden', 'true')
    const use = document.createElementNS(ns, 'use')
    use.setAttribute('href', '#ico-' + name)
    svg.append(use)
    return svg
}

function element(tag, className, text) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
}

let pack = {phase:'unconfigured',hasSource:false}
let manualPackBusy = false
let cancelPending = false
let opener = null
let refreshToken = 0
let refreshAfterCurrent = false
const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')

function playerMessage(value, fallback) {
    const text=String(value || '')
    // Transport errors are not player-facing connection details.
    return !text || /(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.|\b[\w-]+(?:\.[\w-]+)+(?=[:/]))/i.test(text) ? fallback : text
}
function showNotice(message, error = false) {
    message=playerMessage(message,'Não foi possível concluir a operação. Confira sua conexão e tente novamente.')
    clearTimeout(noticeTimer)
    const notice = $('notice')
    if ($('welcome').open) {
        $('welcome-status').textContent = message
        return
    }
    const host = $('drawer').open ? document.querySelector('.drawer-sheet') : document.body
    if (notice.parentNode !== host) host.append(notice)
    $('notice-text').textContent = message
    notice.classList.toggle('error', error)
    notice.hidden = false
    if (!error) noticeTimer = setTimeout(() => { notice.hidden = true }, 8000)
}

function renderButtons() {
    const checking = pack.phase === 'checking'
    const copying = ['downloading','installing'].includes(pack.phase) || (checking && pack.stage === 'verifying')
    const working = gameSession.busy || manualPackBusy
    const cancelable = !gameSession.busy && !!api?.cancelPack && ['checking','downloading'].includes(pack.phase)
    document.querySelectorAll('[data-choose], #refresh, #play, button.switch').forEach(button => {
        const changesFiles = button.classList.contains('switch') || button.hasAttribute('data-choose')
        button.disabled = busy || !api || (changesFiles && (working || checking || copying)) || (button.id === 'play' && (working || copying))
    })
    $('play').querySelector('span').textContent = gameSession.busy ? (gameSession.phase === 'running' ? 'Em jogo' : 'Aguarde…') : 'Jogar'
    $('play').title = account.provider==='lunar' ? 'Iniciar com a conta Lunar. Servidores que exigem sessão Microsoft continuam exigindo uma conta oficial.' : 'Preparar a instalação e iniciar o Minecraft'
    $('cancel-pack').hidden=!cancelable
    $('cancel-pack').disabled=!cancelable || cancelPending
    $('cancel-pack').textContent=pack.phase==='downloading'?'Cancelar download':'Cancelar verificação'
    for(const action of document.querySelectorAll('[data-manage-pack]')){
        action.disabled = busy || working || checking || copying || !api?.installPack || !pack.hasSource
        action.querySelector('span').textContent=pack.hasPrevious ? 'Atualizar modpack' : 'Baixar modpack'
        action.title=pack.hasSource?'Verificar arquivos e baixar o que falta, sem abrir o Minecraft':'O modpack está indisponível no momento.'
    }
}

function applyState(next) {
    if (!next || !Array.isArray(next.mods)) throw new Error('O launcher não conseguiu ler a configuração da instância.')
    const changedInstance = state.instance?.path !== next.instance?.path
    state.instance = next.instance || null
    state.mods = next.mods
    renderHome()
    if (currentView === 'mods') renderMods()
    if (changedInstance && currentView === 'settings' && settingCategory === 'game') readGame()
    if (next.error) showNotice(next.error, true)
}

function renderHome() {
    const instance = state.instance
    const active = state.mods.filter(mod => mod.enabled).length
    const extras = state.mods.filter(mod => mod.optional).length
    $('profile-name').textContent = instance?.name || 'Nenhuma instância selecionada'
    const version = [instance?.minecraft && 'Minecraft ' + instance.minecraft, instance?.loader].filter(Boolean).join('  ·  ')
    $('profile-version').textContent = version
    $('profile-version').hidden = !version
    $('instance-path').textContent = instance?.path || 'Nenhuma pasta selecionada.'
    $('mod-overview').textContent = instance ? active + (active === 1 ? ' mod ativo' : ' mods ativos') : 'Nenhuma instância'
    $('mod-subtitle').textContent = instance ? state.mods.length + ' no perfil · ' + extras + (extras === 1 ? ' opcional disponível' : ' opcionais disponíveis') + '. Suas escolhas são salvas neste perfil. Feche o jogo para alterar os mods.' : 'Selecione o perfil gerenciado para carregar os mods.'
    renderButtons()
}

function openPanel(view, from) {
    const labels = { settings:'Configurações', mods:'Mods', account:'Conta', scenes:'Cenários', announcements:'Anúncios', notifications:'Notificações', changelogs:'Changelog' }
    if (!Object.hasOwn(labels, view)) return
    const dialog = $('drawer')
    if (!dialog.open) opener = from || document.activeElement
    currentView = view
    $('notice').hidden = true
    for (const section of Object.keys(labels)) $(section).hidden = section !== view
    $('panel-title').textContent = labels[view]
    if (view === 'settings') selectSettings('game')
    if (view === 'account') refreshAccount()
    if (view === 'scenes') renderGallery()
    if (view === 'mods') renderMods()
    if (['announcements','notifications','changelogs'].includes(view)) window.dispatchEvent(new CustomEvent('floas:news-open',{detail:{view}}))
    if (!dialog.open) dialog.showModal()
    $('drawer-scroll').scrollTop = 0
    ;(view === 'mods' ? $('search') : $('panel-close')).focus({ preventScroll: true })
}

function packMessage(p) {
    const defaults = {unconfigured:'O modpack está indisponível no momento.',checking:'Consultando o índice…',downloading:'Baixando o modpack…',installing:'Preparando os arquivos…',ready:'Modpack disponível para baixar.',current:'Modpack disponível neste computador.',error:'Não foi possível verificar o modpack.'}
    const label=defaults[p.phase] || 'Aguardando verificação.'
    return p.phase==='unconfigured' ? label : playerMessage(p.message,label)
}

function applyPack(next) {
    if (!next || typeof next.phase !== 'string') return
    const previousPhase = pack.phase
    pack={...next,hasSource:next.hasSource===true}
    drawPack()
    renderButtons()
    if (pack.phase === 'current' && previousPhase !== 'current' && api?.getState) {
        refreshAfterCurrent = true
        refreshFromPack()
    }
}

function drawPack() {
    const clamp = n => Math.max(0,Math.min(100,Math.round(n)))
    const fileCounts = Number.isInteger(pack.done) && Number.isInteger(pack.total) && pack.total>0
    const progress = Number.isFinite(pack.progress) ? clamp(pack.progress)
        : pack.phase==='downloading' && pack.bytesTotal>0 && Number.isFinite(pack.received) ? clamp(100*pack.received/pack.bytesTotal)
        : fileCounts ? clamp(100*pack.done/pack.total) : null
    const processing = ['downloading','installing'].includes(pack.phase) || (pack.phase==='checking' && pack.stage==='verifying')
    const detail = fileCounts && processing ? ' · '+pack.done+'/'+pack.total+' arquivos' : ''
    const stage = {index:'Consultando índice',verifying:'Conferindo arquivos',downloading:'Baixando arquivos',staging:'Preparando arquivos',applying:'Aplicando arquivos'}[pack.stage]
    const brief = {checking:'Consultando índice',downloading:'Baixando o modpack',installing:'Instalando o modpack',ready:pack.hasPrevious?'Atualização disponível':'Instalação disponível',error:'Ver detalhes do modpack'}
    const label=(processing || pack.phase==='checking' ? stage : '') || brief[pack.phase] || ''
    let note=processing ? (label || packMessage(pack)) + (progress!==null?' · '+progress+'%':'') + detail : packMessage(pack)
    if(pack.phase==='error' && pack.hasPrevious)note+=' A instalação local foi mantida.'
    if(navigator.onLine===false)note+=' O sistema indica que não há conexão. Reconecte-se para baixar os mods.'
    $('library-pack-state').textContent=note
    $('library-pack-state').hidden=false
    for(const bar of [$('launch-progress'),$('library-pack-progress')]){
        bar.hidden = !processing
        if (progress === null) bar.removeAttribute('value')
        else bar.value = progress
        bar.setAttribute('aria-label',label || 'Preparação do modpack')
    }
    const indicator = $('pack-indicator')
    indicator.hidden = !label
    indicator.querySelector('span').textContent = label + (processing ? progress !== null ? ' · ' + progress + '%' : detail : '')
    indicator.title = packMessage(pack)
}
window.addEventListener('online',drawPack)
window.addEventListener('offline',drawPack)

function refreshFromPack() {
    if (busy || !refreshAfterCurrent) return
    refreshAfterCurrent = false
    const token = ++refreshToken
    api.getState().then(nextState => {
        if (token !== refreshToken) return
        if (busy) refreshAfterCurrent = true
        else applyState(nextState)
    }).catch(() => {})
}

const fold = text => String(text || '').toLocaleLowerCase('pt-BR').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
function renderDuplicates() {
    const groups = new Map()
    for (const mod of state.mods) {
        if (!mod.enabled) continue
        const key = mod.filename.match(/^(.+?)[-_]v?[0-9]+\.[0-9]+/i)?.[1]?.toLowerCase()
        if (!key) continue
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key).push(mod.filename)
    }
    const suspected = Array.from(groups.values()).filter(files => files.length > 1)
    const files = suspected.flat()
    $('duplicates').hidden = !files.length
    if (!files.length) $('duplicates').open = false
    $('duplicate-count').textContent = files.length + ' arquivos'
    $('duplicate-files').replaceChildren(...files.map(file => element('li', '', file)))
}

function renderMods() {
    renderDuplicates()
    const query = fold($('search').value.trim())
    const filter = $('filter').value
    const matches = state.mods.filter(mod => {
        const inFilter = filter === 'all' || (filter === 'enabled' && mod.enabled) ||
            (filter === 'disabled' && !mod.enabled) || (filter === 'optional' && mod.optional) ||
            (filter === 'locked' && !mod.optional) || (filter === 'client' && mod.clientOnly)
        return inFilter && (!query || [mod.name,mod.filename,mod.category,mod.classification].some(value=>fold(value).includes(query)))
    })
    $('results').textContent = matches.length + (matches.length === 1 ? ' resultado' : ' resultados')
    const fragment = document.createDocumentFragment()
    const groups=[
        {id:'optional',title:'Opcionais no seu cliente',desc:'Escolha quais destes mods usar na sua instância.',rows:[]},
        {id:'clientDeps',title:'Só no cliente · dependências',desc:'Outros mods precisam destes arquivos. Por isso, ficam protegidos.',rows:[]},
        {id:'pack',title:'Demais mods do modpack',desc:'Mods obrigatórios do pack e arquivos adicionados ao perfil por fora do launcher.',rows:[]}
    ]
    for(const mod of matches)groups[(mod.optionalBuild||mod.optional)?0:mod.clientOnly?1:2].rows.push(mod)
    for(const group of groups){
        if(!group.rows.length)continue
        const section=element('section','mods-section'),head=element('h3','mods-group-title',group.title)
        head.id='mods-group-'+group.id
        section.setAttribute('aria-labelledby',head.id)
        const count=element('span','mods-group-count',String(group.rows.length))
        count.setAttribute('aria-label',group.rows.length+' mods');head.append(count)
        section.append(head,element('p','mods-group-help',group.desc));fragment.append(section)
        for (const mod of group.rows) {
        const row = element('article', 'mod-row' + (mod.optional ? ' optional' : ''))
        const badge = element('span', 'mod-badge')
        badge.append(icon('box'))
        const details = element('div', 'mod-details')
        const name = mod.name || mod.filename
        const heading = element('h3', '', name)
        heading.title = name
        details.append(heading, element('p', 'mod-file', mod.filename))
        if (mod.category || mod.classification) details.append(element('p','mod-category',[mod.category,mod.classification].filter(Boolean).join(' · ')))
        if(mod.reason)details.append(element('p','mod-reason',mod.reason))
        if(mod.guard)details.append(element('p','mod-guard',mod.guard))
        const enabledLabel = mod.enabled ? 'Ativado' : 'Desativado'
        let control
        if (mod.optional) {
            control = element('button', 'switch')
            control.type = 'button'
            control.dataset.id = mod.id
            control.setAttribute('role', 'switch')
            control.setAttribute('aria-label', name)
            control.setAttribute('aria-checked', String(!!mod.enabled))
            control.disabled = busy || gameSession.busy || manualPackBusy || ['checking','downloading','installing'].includes(pack.phase) || !api
            control.append(element('span', '', enabledLabel), element('span', 'track'))
        } else {
            control = element('span', 'protected')
            control.title = 'Mod protegido · ' + enabledLabel + (mod.guard || mod.reason ? '. ' + (mod.guard || mod.reason) : '')
            control.setAttribute('aria-label', control.title)
            control.append(icon('lock'), document.createTextNode(enabledLabel))
        }
        row.append(badge, details, control)
        section.append(row)
        }
    }
    if (!matches.length) {
        const empty = element('div', 'empty')
        const noProfile = !state.instance
        const filtered = !!query || filter !== 'all'
        empty.append(element('h3', '', noProfile ? 'Nenhuma instância vinculada' : filtered ? 'Nenhum resultado' : 'Nenhum mod encontrado'))
        empty.append(element('p', '', noProfile ? 'Escolha a pasta do perfil para carregar sua biblioteca.' : filtered ? 'Tente outro nome ou altere o filtro.' : 'A pasta de mods deste perfil está vazia.'))
        if (noProfile || filtered) {
            const action = element('button', 'quiet-btn', noProfile ? 'Escolher instância' : 'Limpar filtros')
            action.disabled = noProfile && (busy || !api)
            action.addEventListener('click', noProfile ? choose : () => { $('search').value = ''; $('filter').value = 'all'; renderMods(); $('search').focus() })
            empty.append(action)
        }
        fragment.append(empty)
    }
    $('mod-list').replaceChildren(fragment)
}

async function run(operation) {
    if (busy || !api) return
    busy = true
    renderButtons()
    try {
        await operation()
    } catch (error) {
        showNotice(error?.message || 'Não foi possível concluir a operação.', true)
    } finally {
        busy = false
        renderButtons()
        refreshFromPack()
        const emptyButton = document.querySelector('.empty .quiet-btn')
        if (emptyButton) emptyButton.disabled = false
    }
}

function choose() {
    return run(async () => {
        const next = await api.chooseInstance()
        if (next) applyState(next)
    })
}

$('mod-list').addEventListener('click', async event => {
    const btn = event.target.closest('button.switch')
    if (!btn || btn.disabled) return
    const id = btn.dataset.id
    const mod = state.mods.find(item => String(item.id) === id)
    if (!mod || !mod.optional) return
    await run(async () => {
        const next = await api.toggleMod(mod.id, !mod.enabled)
        applyState(next)
        if (!next.error) showNotice(mod.name + (mod.enabled ? ' desativado.' : ' ativado.'))
    })
    const changed = Array.from(document.querySelectorAll('button.switch')).find(button => button.dataset.id === id)
    if (changed) changed.focus({ preventScroll: true })
    else $('filter').focus({ preventScroll: true })
})


$('play').addEventListener('click', () => {
    if (gameSession.busy) return
    if (!account.signedIn || account.provider !== 'microsoft') {
        openPanel('account',$('play'))
        showNotice('Entre com a conta Microsoft que possui o Minecraft para jogar.')
        return
    }
    // Public pack updates do not grant or change a Minecraft session.
    run(async () => {
        const result = await api.play()
        showNotice(result?.message || 'Não foi possível iniciar o perfil.', !result?.ok)
    })
})
const menuToggle=$('menu-toggle'),menuPanel=$('launcher-menu'),menuBackdrop=$('launcher-menu-backdrop')
// Keep the drawer mounted so CSS can animate it when closing.
menuPanel.hidden=false
menuPanel.inert=true
menuPanel.setAttribute('aria-hidden','true')
function setLauncherMenu(open,restoreFocus=false){
    menuPanel.classList.toggle('is-open',open)
    menuPanel.inert=!open
    menuPanel.setAttribute('aria-hidden',String(!open))
    menuBackdrop.hidden=!open
    menuToggle.setAttribute('aria-expanded',String(open))
    menuToggle.setAttribute('aria-label',open?'Fechar menu do launcher':'Abrir menu do launcher')
    menuToggle.title=open?'Fechar menu':'Abrir menu'
    if(open) menuPanel.querySelector('.game-option')?.focus({preventScroll:true})
    else if(restoreFocus) menuToggle.focus({preventScroll:true})
}
menuToggle.addEventListener('click',()=>setLauncherMenu(!menuPanel.classList.contains('is-open'),true))
menuBackdrop.addEventListener('click',()=>setLauncherMenu(false,true))
document.addEventListener('pointerdown',event=>{
    if(menuPanel.classList.contains('is-open')&&!event.target.closest('.launcher-menu-anchor')&&!event.target.closest('#launcher-menu-backdrop'))setLauncherMenu(false)
})
document.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&menuPanel.classList.contains('is-open')){
        event.preventDefault()
        event.stopPropagation()
        setLauncherMenu(false,true)
    }
})
menuPanel.querySelectorAll('button').forEach(button=>button.addEventListener('click',()=>setLauncherMenu(false)))
$('nav-forum').addEventListener('click',async()=>{try{await api?.openForum?.()}catch(e){showNotice('Não foi possível abrir o fórum.',true)}})
$('forum-back').addEventListener('click',()=>api?.closeForum?.())
api?.onForumState?.(visible=>{document.body.classList.toggle('forum-mode',!!visible);$('forum-navigation').hidden=!visible;window.dispatchEvent(new CustomEvent('floas:forum-visible',{detail:{visible:!!visible}}))})
$('nav-friends').addEventListener('click',()=>window.dispatchEvent(new CustomEvent('floas:social-open',{detail:{tab:'friends'}})))
$('nav-messages').addEventListener('click',()=>window.dispatchEvent(new CustomEvent('floas:social-open',{detail:{tab:'messages'}})))
$('nav-notifications').addEventListener('click',async()=>{try{await api?.openCommunity?.('notifications')}catch(e){showNotice('Não foi possível abrir as notificações.',true)}})
document.querySelectorAll('[data-panel]').forEach(button => button.addEventListener('click', () => openPanel(button.dataset.panel, button)))
document.querySelectorAll('[data-window]').forEach(button => button.addEventListener('click', () => api?.windowAction(button.dataset.window)))
document.querySelectorAll('[data-choose]').forEach(button => button.addEventListener('click', choose))
$('panel-close').addEventListener('click', () => $('drawer').close())
$('drawer').addEventListener('click', event => {
    if (event.target === $('drawer') && event.clientX < $('drawer').getBoundingClientRect().left) $('drawer').close()
})
$('drawer').addEventListener('close', () => {
    entryAccountForm = false
    currentView = 'home'
    $('notice').hidden = true
    $('mods').hidden = true
    $('settings').hidden = true
    $('account').hidden = true
    $('scenes').hidden = true
    $('announcements').hidden = true
    $('notifications').hidden = true
    $('changelogs').hidden = true
    resetAccountPanels()
    if (welcomePending) showWelcome()
    else opener?.focus({preventScroll:true})
})
$('dismiss').addEventListener('click', () => { $('notice').hidden = true })
$('filter').addEventListener('change', renderMods)
$('search').addEventListener('input', renderMods)
$('refresh').addEventListener('click', () => run(async () => {
    const next = await api.getState()
    applyState(next)
    if (!next.error) showNotice('Lista de mods atualizada.')
}))
$('cancel-pack').addEventListener('click',async()=>{
    if($('cancel-pack').hidden || $('cancel-pack').disabled || !api?.cancelPack)return
    cancelPending=true;renderButtons()
    try{applyPack(await api.cancelPack())}
    catch{showNotice('Não foi possível cancelar a operação do modpack.',true)}
    finally{cancelPending=false;renderButtons()}
})
document.querySelectorAll('[data-manage-pack]').forEach(button=>button.addEventListener('click',async()=>{
    if(button.disabled || gameSession.busy || manualPackBusy || !pack.hasSource)return
    manualPackBusy=true;renderButtons()
    try{
        const result=await api.installPack()
        if(result?.ok && api.getState)applyState(await api.getState())
        if(api.getPack)applyPack(await api.getPack())
        showNotice(playerMessage(result?.message,result?.ok?'Modpack pronto.':'Não foi possível preparar o modpack.'),!result?.ok)
    }catch{showNotice('Falha ao preparar o modpack. Confira sua conexão e tente novamente.',true)}
    finally{manualPackBusy=false;renderButtons()}
}))

function configureMotion() {
    let enabled = true
    try { enabled = localStorage.getItem('lunar-scenes-motion') !== 'off' } catch {}
    $('animations').checked = enabled && !motionQuery.matches
    $('animations').disabled = motionQuery.matches
    $('animations').title = motionQuery.matches ? 'O sistema está configurado para reduzir movimentos.' : ''
    document.body.classList.toggle('motion-off', !$('animations').checked)
    sceneController?.setMotion?.($('animations').checked)
    scheduleScenes()
}
$('animations').addEventListener('change', () => {
    const enabled = $('animations').checked
    try {localStorage.setItem('lunar-scenes-motion', enabled ? 'on' : 'off')} catch {}
    document.body.classList.toggle('motion-off', !enabled)
    sceneController?.setMotion?.(enabled)
    scheduleScenes()
})

const storage = {
    get(key) { try { return localStorage.getItem(key) } catch { return null } },
    set(key,value) { try { localStorage.setItem(key,value) } catch {} }
}

let account = {signedIn:false,available:false,provider:null}
let accountEditor = { mode: 'list', id: null }
let accountReady = false
let accountReadFailed = false
let authLock = false
let accountReads = 0
let pollAccount
// The home menu is available only after the account service confirms a session.
let welcomePending = true
let entryAccountForm = false
const signInApi = api?.accountSignIn || api?.signIn
const signOutApi = api?.accountSignOut || api?.signOut
const rememberMe = $('remember-me')
// Preserve Minecraft sessions across launcher binary updates when Windows secure storage is available.
// The user can still uncheck this before logging in.
rememberMe.checked = true
let rememberDefaultApplied=false
function rememberRequested() {
    return account.rememberAvailable === true && rememberMe.checked
}
function drawRememberChoice() {
    const mode=accountEditor.mode
    const inPanel=currentView === 'account' && $('drawer').open
    const slot=inPanel && mode==='login' ? 'local-remember-slot' : inPanel && mode==='pick' ? 'picker-remember-slot' : 'welcome-remember-slot'
    const control=$('remember-control')
    if(control.parentNode!== $(slot)) $(slot).append(control)
    control.hidden=!accountReady || account.status==='waiting'
    rememberMe.disabled=!accountReady || account.rememberAvailable!==true || authLock
    if(accountReady&&!rememberDefaultApplied){rememberMe.checked=account.rememberAvailable===true;rememberDefaultApplied=true}
    if(accountReady&&account.rememberAvailable!==true) rememberMe.checked=false
    $('remember-help').hidden=!accountReady || account.rememberAvailable!==false
}

function showWelcome() {
    if (!welcomePending || account.signedIn || $('drawer').open) return
    if (!$('welcome').open) {
        $('welcome-status').textContent = ''
        $('welcome').showModal()
        $('welcome-title').focus({preventScroll:true})
    }
    $('welcome').scrollTop = 0
}
function gateHome(required) {
    welcomePending = required
    $('home').inert = required
    document.body.toggleAttribute('data-entry-pending',required)
}
function enterAuthenticatedHome() {
    if (!account.signedIn) return
    gateHome(false)
    if ($('welcome').open) $('welcome').close()
    if (entryAccountForm && $('drawer').open) $('drawer').close()
}
function setAccount(next) {
    if (!next || (typeof next.signedIn !== 'boolean' && !next.status && typeof next.available !== 'boolean' && typeof next.configured !== 'boolean')) return
    const wasSignedIn = account.signedIn
    account = { ...next, signedIn: next.signedIn ?? next.status === 'signedIn', available: next.microsoftConfigured ?? next.available ?? next.configured ?? false }
    if (account.signedIn && welcomePending) {
        enterAuthenticatedHome()
        if (!$('drawer').open) $('player-hud').focus({preventScroll:true})
    } else if (wasSignedIn && !account.signedIn) {
        gateHome(true)
        if ($('drawer').open) $('drawer').close()
        showWelcome()
    }
}
function updateMinecraftHead(){
    const uuid = account.signedIn && account.provider === 'microsoft' && /^[0-9a-f]{32}$/i.test(account.minecraftUuid||'') ? account.minecraftUuid.toLowerCase() : null
    const avatars=[$('player-hud').querySelector('.avatar-pixel'),document.querySelector('.profile-head .avatar-pixel')]
    function updateAvatar(el){
        if(!el)return
        if(el.dataset.skinUuid===(uuid||''))return
        el.dataset.skinUuid=uuid||''
        el.classList.remove('has-minecraft-skin')
        el.querySelector('.minecraft-skin-head')?.remove()
        if(!uuid)return
        const image=document.createElement('img')
        image.className='minecraft-skin-head'
        image.alt=''
        image.decoding='async'
        image.onerror=()=>{image.remove();el.classList.remove('has-minecraft-skin')}
        image.onload=()=>{if(el.dataset.skinUuid===uuid)el.classList.add('has-minecraft-skin')}
        image.src='https://mc-heads.net/avatar/'+uuid+'/64'
        el.append(image)
    }
    avatars.forEach(updateAvatar)
    for(const el of document.querySelectorAll('#account-list .account-row[data-type="microsoft"] .avatar-pixel'))updateAvatar(el)
}
function drawAccount() {
    const name = account.signedIn ? account.displayName || 'Jogador' : 'Sem sessão'
    const waiting = account.status === 'waiting'
    const lastMicrosoft = !account.signedIn && !waiting && account.lastSelection?.type === 'microsoft'
        ? 'Última conta: Microsoft. Entre novamente para jogar com ela.' : ''
    const lastLocal = !account.signedIn && !waiting && account.lastSelection?.type==='lunar' && localById(account.lastSelection.id)
    const lastHint=lastMicrosoft || (lastLocal ? 'Última conta Lunar: '+lastLocal.username+'. Entre para continuar.' : '')
    const restoreHint=!account.signedIn && account.rememberMessage ? playerMessage(account.rememberMessage,'Não foi possível restaurar sua sessão. Entre novamente.') : ''
    $('hud-name').textContent = $('account-name').textContent = name
    $('player-hud').setAttribute('aria-label','Conta: ' + name)
    updateMinecraftHead()
    const isLocal = account.signedIn && account.provider === 'lunar'
    $('player-hud').querySelector('small').textContent = isLocal ? 'CONTA LUNAR' : account.signedIn ? 'MICROSOFT' : 'JOGADOR'
    $('active-type').textContent = isLocal ? 'CONTA LUNAR ATIVA' : account.signedIn ? 'CONTA MICROSOFT ATIVA' : 'SEM CONTA ATIVA'
    $('account-detail').textContent = isLocal ? 'Login confirmado no site do Lunar SMP. Esta não é uma sessão Microsoft.'
        : account.signedIn ? 'Você está usando sua conta Microsoft do Minecraft.' : waiting ? 'Conclua a entrada na janela da Microsoft.' : restoreHint || lastHint || 'Entre com sua conta Microsoft para jogar.'
    const actionLabel = waiting ? 'Aguardando Microsoft…' : 'Entrar com Microsoft'
    $('welcome-title').textContent=accountReady?'Entrar no FloasSMP':'Verificando sessão…'
    $('welcome-sign-in').querySelector('span').textContent = actionLabel
    const entryHint = accountReadFailed ? 'Não foi possível comunicar com o launcher. Feche e abra o aplicativo novamente.' : restoreHint || (accountReady && !account.available ? 'O login Microsoft está indisponível.' : lastHint)
    $('welcome-description').textContent = entryHint
    $('welcome-description').hidden = !entryHint
    $('account-sign-in').textContent = waiting ? actionLabel : 'Conta Microsoft'
    $('account-sign-in').disabled = $('welcome-sign-in').disabled = !accountReady || authLock || waiting || !account.available || !signInApi
    $('account-sign-out').hidden = !account.signedIn && !waiting
    $('account-sign-out').textContent = waiting ? 'Cancelar entrada' : isLocal ? 'Sair da conta Lunar' : 'Sair da conta ativa'
    $('account-sign-out').disabled = !signOutApi || (authLock && !waiting)
    $('browse-pack').disabled = waiting || authLock
    $('welcome-cancel').hidden = !waiting
    $('welcome-cancel').disabled = !signOutApi
    $('add-account').disabled = !accountReady || !account.available || !signInApi || waiting || authLock
    $('welcome-local').hidden = false
    $('welcome-local').disabled = !accountReady || authLock || waiting || gameSession.busy || !api?.localProfile
    $('choose-local').hidden = false
    $('choose-local').disabled = !accountReady || authLock || waiting || gameSession.busy || !api?.localProfile
    drawAccountList()
    drawEditor()
    drawPack()
    renderButtons()
}
async function refreshAccount() {
    const rev=++accountReads
    try {
        const next = await api?.accountState?.()
        if (rev === accountReads) {
            accountReadFailed = !next
            setAccount(next)
        }
    } catch { if (rev === accountReads) accountReadFailed = true }
    if (rev !== accountReads) return
    accountReady = true
    drawAccount()
    clearTimeout(pollAccount)
    if (account.status === 'waiting') pollAccount = setTimeout(refreshAccount,2200)
}
async function accountAction(kind) {
    if (authLock && kind !== 'out') return
    if (kind === 'in' && !account.available) return
    authLock = true
    drawAccount()
    try {
        const action = kind === 'in' ? signInApi : signOutApi
        if (!action) throw new Error('A opção de entrada não está disponível.')
        const result = kind==='in' ? await action(rememberRequested()) : await action()
        if (result?.ok) { setAccount(result.account || result); resetAccountPanels() }
        await refreshAccount()
        showNotice(result?.message || 'Conta atualizada.', result?.ok === false || result?.rememberFailed===true)
    } catch (error) { showNotice(error?.message || 'Não foi possível acessar a conta.',true) }
    finally { authLock = false; drawAccount() }
}
$('welcome-sign-in').addEventListener('click',()=>accountAction('in'))
$('browse-pack').addEventListener('click',()=>{
    if(authLock || account.status==='waiting')return;gateHome(false);$('welcome').close();openPanel('mods',$('nav-mods'))
})
$('account-sign-in').addEventListener('click',()=>account.microsoftAvailable && !rememberRequested() ? manageAccount('selectMicrosoft') : accountAction('in'))
$('account-sign-out').addEventListener('click',()=>accountAction('out'))
$('welcome-cancel').addEventListener('click',()=>accountAction('out'))
window.addEventListener('focus',()=>{if(accountReady) refreshAccount()})
$('welcome').addEventListener('cancel',event=>event.preventDefault())

const profiles = () => Array.isArray(account.localProfiles) ? account.localProfiles : []
const localById = id => profiles().find(profile=>profile.id===id)
function clearCredentials(){
    for(const id of ['local-password','local-confirm']) $(id).value=''
}
function resetAccountPanels() {
    clearCredentials()
    rememberMe.checked=account.rememberAvailable===true
    accountEditor={mode:'list',id:null}; $('local-name').value=''; drawEditor()
}
function activateEditor(mode,id=null) {
    clearCredentials()
    accountEditor={mode,id}
    $('local-name').value=mode==='login' && id ? localById(id)?.username || '' : ''
    drawEditor()
    const focus={pick:'account-sign-in',create:'local-name',login:id?'local-password':'local-name',list:'add-account'}[mode]
    if(focus) $(focus).focus()
}
function nameError() {
    const name=$('local-name').value
    if(!/^[a-zA-Z0-9_]{3,16}$/.test(name)) return 'Nickname inválido. Use de 3 a 16 letras, números ou _.'
    return ''
}
function drawEditor() {
    const {mode}=accountEditor,creating=mode==='create',loggingIn=mode==='login',editing=creating||loggingIn
    $('account-picker').hidden=mode!=='pick';$('local-form').hidden=!editing
    const locked=authLock || gameSession.busy
    $('credentials').hidden=!(creating || loggingIn)
    $('local-password').disabled=!(creating || loggingIn) || locked
    $('local-password').setAttribute('aria-describedby',creating?'password-rule credential-status':'local-form-hint')
    $('local-confirm').setAttribute('aria-describedby','credential-status')
    $('confirm-credentials').hidden=!creating; $('local-confirm').disabled=!creating || locked
    $('auth-tabs').hidden=!(creating || loggingIn)
    $('local-create-tab').setAttribute('aria-pressed',String(creating))
    $('local-login-tab').setAttribute('aria-pressed',String(loggingIn))
    drawRememberChoice()
    if(!editing)return
    const msg=nameError(), typed=$('local-name').value!==''
    const pw=$('local-password').value, confirm=$('local-confirm').value
    const validPw=Array.from(pw).length>=10 && Array.from(pw).length<=128 && /\S/u.test(pw) && !/\p{Cc}/u.test(pw)
    const mismatch=confirm!=='' && pw!==confirm
    $('credential-status').textContent=creating && pw && !validPw ? 'A senha não atende às regras acima.' : creating && mismatch ? 'As senhas não coincidem.' : ''
    $('local-password').setAttribute('aria-invalid',String(creating && !!pw && !validPw))
    $('local-confirm').setAttribute('aria-invalid',String(creating && mismatch))
    $('local-form-title').textContent=creating?'Criar conta local':'Entrar na conta local'
    $('local-form-hint').textContent='Crie uma conta local com nickname e senha antes de entrar. O cadastro fica protegido no servidor Floas. É necessária internet para autenticar.'
    $('password-label').textContent=creating?'Crie uma senha local':'Senha da conta local'
    $('local-name').readOnly=loggingIn && !!accountEditor.id
    $('name-rule').hidden=loggingIn
    $('local-submit').textContent=creating?'Registrar nickname':'Entrar na conta local'
    $('local-submit').disabled=locked || !!msg || (creating && (!validPw || !confirm || pw!==confirm)) || (loggingIn && !pw)
    $('local-name').setAttribute('aria-invalid',String(!!msg && typed)); $('name-status').dataset.error=String(!!msg)
    $('name-status').textContent=typed ? msg || (loggingIn?'':'Nickname válido.') : ''
}
function listAction(label,action,id,title){
    const b=element('button','quiet-btn',label); b.type='button'; b.dataset.accountAction=action
    if(id) b.dataset.id=id
    b.setAttribute('aria-label',label+' '+title); b.disabled=authLock || account.status==='waiting' || gameSession.busy
    return b
}
function drawAccountList(){
    const container=$('account-list'), list=profiles(), active=account.activeLocalId, inMS=account.signedIn && account.provider==='microsoft'
    const entries=[...(inMS || account.microsoftAvailable ? [{ms:true,name:account.microsoftName || (inMS && account.displayName) || 'Minecraft',active:inMS}] : []),...list.map(p=>({id:p.id,name:p.username,active:account.provider==='lunar' && active===p.id}))]
    const key=JSON.stringify([entries,authLock,account.status,gameSession.busy])
    if(container.dataset.paint===key)return
    container.dataset.paint=key
    const rows=entries.map(entry=>{
        const row=element('div','account-row'), identity=element('div','account-identity'), actions=element('div','actions')
        row.dataset.active=String(entry.active);row.dataset.type=entry.ms?'microsoft':'local'
        if(entry.id)row.dataset.id=entry.id
        const av=element('span','avatar-pixel');av.setAttribute('aria-hidden','true')
        identity.append(element('strong','',entry.name),element('small','',(entry.ms?'Microsoft':'Lunar')+(entry.active?' · Ativa':'')))
        if(!entry.active)actions.append(listAction(entry.ms?'Usar':'Entrar em',entry.ms?'selectMicrosoft':'login',entry.id,entry.name))
        row.append(av,identity,actions);return row
    })
    container.replaceChildren(...rows);$('account-empty').hidden=rows.length>0
    updateMinecraftHead()
}
async function manageAccount(action,payload={}) {
    if(authLock || !api?.localProfile || gameSession.busy) return
    authLock=true;drawAccount()
    let result
    const name=payload.name
    try {
        try {
            const request=api.localProfile(action,payload)
            payload=null
            clearCredentials()
            result=await request
        } catch (err) {
            const refused=String(err?.message||'').includes('Origem não autorizada')
            showNotice(refused
                ? 'O launcher bloqueou a comunicação com a tela. Reabra pelo instalador atualizado.'
                : 'A comunicação com o launcher foi interrompida. Reabra o aplicativo e confira a conta.',true)
            return
        }
        if(result?.ok) {
            setAccount(result.account || result);resetAccountPanels()
            if(action==='create'){
                const entry=profiles().find(p=>p.username===name)
                activateEditor('login',entry?.id)
                if(!entry)$('local-name').value=name
            }
        }
        await refreshAccount()
        showNotice(result?.message || (result?.ok?'Conta atualizada.':'Não foi possível alterar a conta.'),!result?.ok || result?.rememberFailed===true)
    } catch {
        showNotice(result?.message || 'Não foi possível atualizar a tela da conta. Reabra o launcher.',!result?.ok)
    }
    finally {clearCredentials();authLock=false;drawAccount();if($('drawer').open){if(accountEditor.mode==='list')$('add-account').focus();else if(accountEditor.mode==='login')$('local-password').focus()}}
}
$('welcome-local').addEventListener('click',()=>{
    entryAccountForm = true
    $('welcome').close();openPanel('account',$('player-hud'))
    const last=account.lastSelection?.type==='lunar' && localById(account.lastSelection.id)
    activateEditor('login',last?.id || null)
})
$('account-list').addEventListener('click',event=>{
    const btn=event.target.closest('[data-account-action]');if(!btn || btn.disabled)return
    const action=btn.dataset.accountAction,id=btn.dataset.id
    if(action==='login')activateEditor(action,id)
    else manageAccount(action,id?{id}:{})
})
$('add-account').addEventListener('click',()=>activateEditor('pick'))
$('choose-local').addEventListener('click',()=>activateEditor('login'))
$('local-login-tab').addEventListener('click',()=>activateEditor('login'))
$('local-create-tab').addEventListener('click',()=>activateEditor('create'))
$('cancel-picker').addEventListener('click',()=>activateEditor('list'))
$('cancel-local').addEventListener('click',()=>activateEditor('list'))
for(const id of ['local-name','local-password','local-confirm']) $(id).addEventListener('input',drawEditor)
window.addEventListener('pagehide',clearCredentials)
$('local-form').addEventListener('submit',event=>{
    event.preventDefault()
    if(nameError() || $('local-submit').disabled)return
    const name=$('local-name').value
    if(accountEditor.mode==='create')manageAccount('create',{name,password:$('local-password').value})
    else if(accountEditor.mode==='login')manageAccount('login',{...(accountEditor.id?{id:accountEditor.id}:{name}),password:$('local-password').value,remember:rememberRequested()})
})

let settingCategory = 'game'
let gameModel = null
let gameRead = 0
function selectSettings(category) {
    settingCategory = category==='appearance'?'appearance':'game'
    document.querySelectorAll('[data-setting-page]').forEach(section=>{section.hidden=section.dataset.settingPage!==settingCategory})
    document.querySelectorAll('[data-setting-tab]').forEach(tab=>tab.setAttribute('aria-pressed',String(tab.dataset.settingTab===settingCategory)))
    if (settingCategory==='game') readGame()
}
document.querySelectorAll('[data-setting-tab]').forEach(tab=>tab.addEventListener('click',()=>selectSettings(tab.dataset.settingTab)))
function gameValueLabels() {
    $('distance-value').textContent = gameModel ? $('game-distance').value+' chunks' : '—'
    $('volume-value').textContent = gameModel ? $('game-volume').value+'%' : '—'
}
async function readGame() {
    const rev=++gameRead
    gameModel=null
    $('game-fields').disabled = true
    $('game-fields').hidden = true
    $('game-detail').textContent = 'Lendo as opções da instância…'
    document.querySelectorAll('[data-folder]').forEach(button=>{button.disabled=!state.instance || !api?.openFolder})
    readRuntime(rev)
    void readPerformance()
    try {
        const model = await api?.gameSettings?.()
        if(rev!==gameRead) return
        if(!model?.ok || typeof model.fullscreen !== 'boolean' || !Number.isFinite(model.renderDistance) || !Number.isFinite(model.masterVolume)) {
            $('game-detail').textContent = model?.detail || 'Opções indisponíveis. Confira a pasta do perfil.'
            return
        }
        gameModel=model
        $('game-fullscreen').checked=model.fullscreen
        $('game-distance').value=String(model.renderDistance)
        $('game-volume').value=String(Math.round(100*model.masterVolume))
        $('game-detail').textContent='Feche o Minecraft antes de salvar. As opções são aplicadas na próxima abertura do jogo.'
        gameValueLabels();$('game-fields').hidden=false;$('game-fields').disabled=false
    } catch(e) {if(rev===gameRead) $('game-detail').textContent=e?.message||'Não foi possível ler as preferências.'}
}
$('game-distance').addEventListener('input',gameValueLabels)
$('game-volume').addEventListener('input',gameValueLabels)
$('save-game').addEventListener('click',async()=>{
    if(!gameModel || !api?.saveGameSettings) return
    const controls={fullscreen:$('game-fullscreen').checked,renderDistance:Number($('game-distance').value),masterVolume:Number($('game-volume').value)/100}
    if(gameModel.revision!==undefined) controls.revision=gameModel.revision
    $('game-fields').disabled=true
    try{const result=await api.saveGameSettings(controls);showNotice(result?.message||'Preferências atualizadas.',!result?.ok);if(result?.ok)await readGame()}
    catch(e){showNotice(e?.message||'Não foi possível salvar.',true)}
    finally{if(gameModel) $('game-fields').disabled=false}
})
document.querySelectorAll('[data-folder]').forEach(button=>button.addEventListener('click', async()=>{
    if (!api?.openFolder) return
    try {const result=await api.openFolder(button.dataset.folder); if(!result?.ok) showNotice(result?.message||'A pasta não está disponível.',true)}
    catch(e){showNotice(e?.message||'A pasta não está disponível.',true)}
}))
$('copy-diagnostics').addEventListener('click',async()=>{
    if(!api?.copyDiagnostics) return
    try{const result=await api.copyDiagnostics();showNotice(result?.message || 'Diagnóstico copiado.',!result?.ok)}
    catch(e){showNotice(e?.message || 'Não foi possível copiar o diagnóstico.',true)}
})

let performanceBusy=false
async function readPerformance(){
    if(!api?.performance)return
    try{
        const data=await api.performance()
        const select=$('performance-profile')
        select.value=data.mode||'auto';select.disabled=performanceBusy||gameSession.busy
        $('save-performance').disabled=performanceBusy||gameSession.busy
        const labels={economy:'Econômico',balanced:'Equilibrado',high:'Alto desempenho'}
        $('performance-detail').textContent='PC: '+(data.totalGiB||'?')+' GB RAM · '+(data.logicalCores||'?')+' threads · GPU: '+(data.gpuName||'não identificada')+'. Recomendado: '+(labels[data.recommended]||'—')+'. Perfil: '+(labels[data.effective]||'—')+'. Ajustes iniciais: '+((data.settings?.ramMiB||0)/1024)+' GB RAM, '+(data.settings?.renderDistance||'?')+' chunks. A RAM manual prevalece.'
    }catch(e){$('performance-detail').textContent='Falha ao detectar perfil: '+(e.message||'indisponível')}
}
$('save-performance').addEventListener('click',async()=>{
    if(performanceBusy||gameSession.busy||!api?.setPerformance)return
    performanceBusy=true;$('save-performance').disabled=true
    try{
        const result=await api.setPerformance($('performance-profile').value)
        showNotice(result.message||'Perfil salvo.',!result.ok)
        if(result.ok&&api?.getState){const next=await api.getState();applyState(next)}
        await readRuntime()
        await readPerformance()
    }catch(e){showNotice(e.message||'Não foi possível salvar o perfil.',true)}
    finally{performanceBusy=false;$('save-performance').disabled=false}
})

let runtimeBusy = false
let runtimeModel = null
let pendingJavaProvider = null
const javaDownloadLabels = new Map([['temurin21','Temurin 21'],['graalvm21','GraalVM 21'],['graalvm','GraalVM 17']])
const javaRuntimeLabels = new Map([
    ['temurin21','Gerenciado · Eclipse Temurin 21 JRE (HotSpot x64)'],
    ['graalvm21','Gerenciado · GraalVM 21, Liberica NIK Core (BellSoft x64)'],
    ['temurin','Compatibilidade · Eclipse Temurin 17 (HotSpot x64)'],
    ['graalvm','Legado · GraalVM 17 (Liberica NIK x64)']
])
function renderRuntime() {
    const info = runtimeModel
    const blocked = runtimeBusy || gameSession.busy || !info
    $('save-runtime').disabled = $('ram-mib').disabled = blocked || !api?.saveRuntime
    $('choose-java').disabled = blocked || !api?.chooseJava
    const defaultJava = info?.defaultJavaProvider || 'temurin21'
    const activeJava = info?.javaPath ? 'manual' : javaRuntimeLabels.has(info?.javaProvider) ? info.javaProvider : defaultJava
    $('java-provider').disabled = blocked || !api?.selectJavaRuntime
    $('java-provider-manual').hidden = activeJava !== 'manual'
    $('java-provider').value = activeJava
    $('reset-java').disabled = blocked || !api?.selectJavaRuntime || activeJava === defaultJava
    if (!info) return
    const min = Number.isFinite(info.minMemoryMiB) ? info.minMemoryMiB : 2048
    const max = Number.isFinite(info.maxMemoryMiB) ? info.maxMemoryMiB : 32768
    $('ram-mib').min = String(Math.ceil(min / 1024) * 1000); $('ram-mib').max = String(max)
    updateRamHint()
    $('java-path').textContent = info.javaPath || javaRuntimeLabels.get(activeJava)
    $('runtime-info').textContent = [info.platform, info.memoryGiB && info.memoryGiB+' GiB de memória física', info.version && 'Launcher '+info.version, info.javaVersion && 'Java detectado: '+info.javaVersion].filter(Boolean).join(' · ') || 'Informações indisponíveis.'
}
async function readRuntime(rev = gameRead) {
    try {
        const info = await (api?.runtimeInfo || api?.runtime)?.()
        if (rev !== gameRead) return
        runtimeModel = Number.isFinite(info?.memoryMiB) ? info : null
        $('ram-mib').value = runtimeModel ? String(info.memoryMiB) : ''
        if (!runtimeModel) {
            $('java-path').textContent = 'Não foi possível ler as preferências.'
            $('runtime-info').textContent = info?.detail || 'Informações de execução indisponíveis.'
        }
        renderRuntime()
    } catch (e) { if (rev === gameRead) { runtimeModel=null;renderRuntime();$('runtime-info').textContent=e?.message || 'Falha ao ler as preferências.' } }
}
async function runRuntime(change,provider=null) {
    if (runtimeBusy || gameSession.busy) return
    pendingJavaProvider = provider
    const status=$('java-download-status')
    status.textContent = javaDownloadLabels.has(provider) ? 'Preparando o '+javaDownloadLabels.get(provider)+'…' : ''
    runtimeBusy = true;renderRuntime()
    try {
        const result = await change()
        if (provider) status.textContent = result?.ok ? 'Java pronto para a próxima partida.' : (result?.message || 'A troca de Java não foi concluída.')
        if (result?.message) showNotice(result.message,!result.ok)
        await readRuntime()
    } catch(e) {
        if (provider) status.textContent = 'Não foi possível trocar o Java. Confira sua conexão e tente novamente.'
        showNotice(e?.message || 'Não foi possível salvar essa opção.',true)
    }
    finally {pendingJavaProvider=null;runtimeBusy=false;renderRuntime()}
}
function updateRamHint(){
    if(!runtimeModel)return
    const {minMemoryMiB:min,maxMemoryMiB:max}=runtimeModel
    const mib=window.lunarRam.toMemoryMiB($('ram-mib').valueAsNumber,runtimeModel)
    const interval='Disponível: '+Math.ceil(min/1024)+'–'+Math.floor(max/1024)+' GiB.'
    $('ram-hint').textContent=interval+' '+(mib===null?'1 GiB = 1024 MiB.':'Ao salvar: '+(mib/1024)+' GiB ('+mib+' MiB).')
}
$('save-runtime').addEventListener('click',()=>{
    const input=$('ram-mib')
    input.setCustomValidity('')
    const value=input.valueAsNumber
    if (!runtimeModel || !input.validity.valid || window.lunarRam.toMemoryMiB(value,runtimeModel)===null) {
        input.setCustomValidity('Informe uma quantidade inteira dentro do intervalo disponível.');input.reportValidity();return
    }
    runRuntime(()=>api.saveRuntime({memoryMiB:value}))
})
$('ram-mib').addEventListener('input',()=>{$('ram-mib').setCustomValidity('');updateRamHint()})
$('ram-mib').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();$('save-runtime').click()}})
$('java-provider').addEventListener('change',e=>{
    const provider=e.target.value
    if(javaRuntimeLabels.has(provider))runRuntime(()=>api.selectJavaRuntime(provider),provider)
})
if(api?.onJavaDownload){
    const stop=api.onJavaDownload(progress=>{
        if(!javaDownloadLabels.has(pendingJavaProvider)||progress?.provider!==pendingJavaProvider)return
        const {downloadedBytes:done,totalBytes:total}=progress
        if(!Number.isFinite(done)||!Number.isFinite(total)||total<=0||done<0)return
        const step=Math.min(100,10*Math.floor(10*done/total))
        const label=javaDownloadLabels.get(pendingJavaProvider);const message=step===100?'Download concluído. Verificando e instalando '+label+'…':'Baixando '+label+': '+step+'% de '+Math.ceil(total/1048576)+' MiB.'
        if($('java-download-status').textContent!==message)$('java-download-status').textContent=message
    })
    window.addEventListener('pagehide',()=>{if(typeof stop==='function')stop()},{once:true})
}
$('choose-java').addEventListener('click',()=>runRuntime(()=>api.chooseJava(false)))
$('reset-java').addEventListener('click',()=>{const p=runtimeModel?.defaultJavaProvider||'temurin21';runRuntime(()=>api.selectJavaRuntime(p),p)})

function updateGameStatus(status) {
    if(!status || typeof status.phase!=='string') return
    gameSession = {phase:status.phase, message:status.message ? playerMessage(status.message,'Não foi possível concluir a preparação do jogo.') : '', busy:!!status.busy}
    $('game-status').hidden = !gameSession.message || (!gameSession.busy && ['idle','ready'].includes(status.phase))
    $('game-status').textContent = gameSession.message
    $('game-status').dataset.phase = gameSession.phase
    renderButtons();renderRuntime();if(currentView==='account')drawAccount()
}
if(api?.gameStatus) {
    let received=false
    const stop = api.onGameStatus?.(status=>{received=true;updateGameStatus(status)})
    api.gameStatus().then(status=>{if(!received)updateGameStatus(status)}).catch(()=>{})
    window.addEventListener('pagehide',()=>{if(typeof stop==='function')stop()},{once:true})
}

let sceneController = null
let sceneTimer
const gallery = window.LunarPanoramas
function activeScene() {return gallery?.scenes?.find(scene=>scene.id===sceneController?.id)}
function updateSceneName() {
    $('scene-caption').textContent=activeScene()?.name || 'Portal do Tempo'
    document.querySelectorAll('[data-scene-id]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.sceneId===sceneController?.id)))
}
function pickScene(id) {
    if(!gallery?.scenes?.some(scene=>scene.id===id)) return
    try {sceneController?.select(id); updateSceneName();scheduleScenes()} catch {showNotice('Não foi possível exibir esse cenário.',true)}
}
function scheduleScenes() {
    clearTimeout(sceneTimer)
    const allowed = $('animations').checked && !motionQuery.matches
    $('scene-cycle').disabled=!allowed || !sceneController || (gallery?.scenes?.length || 0)<2
    if(!allowed || document.hidden || !$('scene-cycle').checked || $('scene-cycle').disabled) return
    sceneTimer=setTimeout(()=>{
        const index=gallery.scenes.findIndex(scene=>scene.id===sceneController.id)
        pickScene(gallery.scenes[(index+1)%gallery.scenes.length].id)
    },60000)
}
function renderGallery() {
    const list=$('gallery-host')
    list.replaceChildren()
    if(!gallery?.scenes?.length || !sceneController) {list.append(element('p','hint','A paisagem padrão está em uso.'));return}
    for(const scene of gallery.scenes) {
        const button=element('button','scene-tile')
        button.dataset.sceneId=scene.id;button.type='button'
        const thumb=element('img');thumb.src=scene.thumb;thumb.alt='';thumb.loading='lazy'
        const content=element('span','tile-content')
        content.append(element('strong','',scene.name))
        if(scene.description)content.append(element('small','',scene.description))
        if(scene.credit)content.append(element('small','scene-credit',scene.credit))
        content.append(element('span','tile-picked','Selecionado'))
        button.append(thumb,content);button.addEventListener('click',()=>pickScene(scene.id));list.append(button)
    }
    updateSceneName()
}
try {
    if(gallery?.mount) {
        sceneController=gallery.mount($('panorama-surface'))
    }
} catch {}
$('scene-cycle').checked=storage.get('lunar.cycle-scenes')==='on'
$('scene-cycle').addEventListener('change',()=>{storage.set('lunar.cycle-scenes',$('scene-cycle').checked?'on':'off');scheduleScenes()})
document.addEventListener('visibilitychange',scheduleScenes)
window.addEventListener('pagehide',()=>{sceneController?.destroy?.();clearTimeout(sceneTimer);clearTimeout(pollAccount)},{once:true})
updateSceneName()
if(api?.onAccount) {
    const stop = api.onAccount(next=>{++accountReads;accountReadFailed=false;setAccount(next);accountReady=true;drawAccount()})
    window.addEventListener('pagehide',()=>{if(typeof stop==='function')stop()},{once:true})
}
drawAccount()
if(welcomePending) showWelcome()
refreshAccount()

motionQuery.addEventListener('change', configureMotion)
configureMotion()
renderHome()
applyPack(pack)
if (api) {
    run(async () => applyState(await api.getState()))
    if (api.onProfileFound) {
        const stop = api.onProfileFound(async () => { try { applyState(await api.getState()) } catch {} })
        window.addEventListener('pagehide', stop, {once:true})
    }
    if (api.getPack) {
        let received = false
        const unsubscribe = api.onPack?.(update => { received = true; applyPack(update) })
        window.addEventListener('pagehide', () => { if (typeof unsubscribe === 'function') unsubscribe() }, {once:true})
        api.getPack().then(initial => { if (!received) applyPack(initial) }).catch(() => {})
    }
} else showNotice('Abra o launcher do FloasSMP para conectar sua instância.', true)
