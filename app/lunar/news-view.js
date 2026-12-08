'use strict'
const newsAPI=window.lunar,newsEl=id=>document.getElementById(id)
const newsState={packs:[],announcements:[],readPack:new Set(),communityUnread:0,loaded:false}
let newsRequestId=0,lastAppliedNewsRequest=0,lastBannerId=null
const newsDate=new Intl.DateTimeFormat('pt-BR',{day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})
function relativeTime(raw){
 const d=new Date(raw),ms=d.getTime()
 if(!Number.isFinite(ms))return 'data indisponível'
 const calendar=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'})
 const dateKey=value=>{
  const parts=Object.fromEntries(calendar.formatToParts(value).filter(p=>p.type!=='literal').map(p=>[p.type,p.value]))
  return Date.UTC(Number(parts.year),Number(parts.month)-1,Number(parts.day))
 }
 const days=Math.floor(Math.max(0,dateKey(new Date())-dateKey(d))/86400000)
 if(days===0)return 'hoje';if(days===1)return 'ontem';if(days===2)return 'anteontem'
 if(days<30)return 'há '+days+' dias'
 const months=Math.floor(days/30)
 if(months<12)return 'há '+months+(months===1?' mês':' meses')
 const years=Math.floor(days/365)
 return 'há '+years+(years===1?' ano':' anos')
}
const create=(tag,cls,text)=>{
 const n=document.createElement(tag)
 if(cls)n.className=cls
 if(text!==undefined)n.textContent=String(text)
 return n
}
const labels={added:'Adicionado',removed:'Removido',updated:'Atualizado'}
const typeLabels={mods:'Mods',textures:'Texturas e recursos',shaders:'Shaders',configs:'Configurações',other:'Outros'}
function timeNode(raw){
 const label=create('time','news-when',relativeTime(raw))
 label.dateTime=raw
 label.title=newsDate.format(new Date(raw))
 return label
}
function article(title,body,date,accent=''){
 const el=create('article','news-card '+accent)
 const head=create('div','news-card-head')
 head.append(create('strong','',title),timeNode(date))
 el.append(head)
 if(body)el.append(create('p','news-body',body))
 return el
}
function renderAnn(){
 const feed=newsEl('announcements-list')
 feed.replaceChildren()
 for(const a of newsState.announcements){
  const el=article(a.title,a.content,a.createdAt,a.unread?'news-unread':'')
  el.style.setProperty('--notice-accent',/^#[0-9a-fA-F]{6}$/.test(a.color||'')?a.color:'#b9a0ef')
  const foot=create('div','news-footer')
  foot.append(create('small','',a.author||'Staff Floas'))
  if(a.bannerActive)foot.append(create('small','news-active','Em destaque'))
  el.append(foot);feed.append(el)
 }
 if(!feed.children.length)feed.append(create('p','hint','Nenhum anúncio publicado até agora.'))
}
function renderChanges(){
 const feed=newsEl('changelogs-list')
 feed.replaceChildren()
 for(const update of newsState.packs){
  const heading=update.firstInstall?'Modpack instalado · '+update.version:'Modpack '+update.version
  const el=article(heading,update.firstInstall?'Instalação inicial do modpack.':'Atualizado de '+(update.previousVersion||'versão anterior')+' para '+update.version+'.',update.date)
  const ch=update.changes||{}
  if(ch.total){
   const counts=create('div','news-counts')
   for(const [type,group] of Object.entries(ch.counts||{})){
    const n=(group?.added||0)+(group?.removed||0)+(group?.updated||0)
    if(n)counts.append(create('span','news-pill', (typeLabels[type]||type)+': '+n))
   }
   el.append(counts)
   if(Array.isArray(ch.items)&&ch.items.length){
    const details=create('details','news-detail')
    const summary=create('summary','','Ver '+Math.min(ch.total,ch.items.length)+' alterações'+(ch.truncated?' (lista parcial)':''))
    const list=create('ul','news-changes')
    for(const item of ch.items){
     const li=create('li')
     li.append(create('span','news-action '+item.action,labels[item.action]||'Alterado'),create('span','news-path',item.path||'Arquivo'))
     list.append(li)
    }
    details.append(summary,list)
    el.append(details)
   }
  }else el.append(create('p','hint','Nenhum arquivo adicionado ou removido nesta versão.'))
  feed.append(el)
 }
 if(!feed.children.length)feed.append(create('p','hint','O histórico aparecerá quando o launcher instalar uma atualização do modpack.'))
}
function renderNotifications(){
 const feed=newsEl('notifications-list')
 feed.replaceChildren()
 const ann=newsState.announcements.map(a=>({id:a.id,type:'announcement',date:a.createdAt,title:a.title,unread:a.unread}))
 const packs=newsState.packs.map(p=>({id:p.id,type:'pack',date:p.date,title:'Modpack atualizado para '+p.version,unread:!newsState.readPack.has(p.id)}))
 const items=[...ann,...packs].sort((a,b)=>Date.parse(b.date)-Date.parse(a.date))
 for(const n of items){
  const el=article(n.title,n.type==='announcement'?'Comunicado da staff':'Veja a lista de arquivos adicionados, alterados e removidos.',n.date,n.unread?'news-unread':'')
  const btn=create('button','quiet-btn',n.type==='announcement'?'Ver anúncio':'Ver changelog')
  btn.type='button';btn.addEventListener('click',()=>newsEl(n.type==='announcement'?'nav-announcements':'nav-changelogs')?.click())
  el.append(btn);feed.append(el)
 }
 if(!feed.children.length)feed.append(create('p','hint','Nenhuma notificação até agora.'))
}
function banner(){
 const live=newsState.announcements.find(a=>Date.parse(a.bannerUntil)>Date.now())
 const banner=newsEl('announcement-banner')
 banner.hidden=!live
 if(live){
  newsEl('announcement-banner-title').textContent=live.title
  newsEl('announcement-banner-content').textContent=live.content.slice(0,230)
  banner.style.setProperty('--notice-accent',/^#[0-9a-fA-F]{6}$/.test(live.color||'')?live.color:'#b9a0ef')
  if(lastBannerId!==live.id){
   lastBannerId=live.id
   banner.dataset.newNotice='true'
   banner.addEventListener('animationend',()=>{delete banner.dataset.newNotice},{once:true})
  }
  banner.setAttribute('aria-label','Anúncio da equipe: '+live.title+'. Abrir comunicado completo.')
 }
 const unread=newsState.announcements.filter(a=>a.unread).length+newsState.packs.filter(p=>!newsState.readPack.has(p.id)).length+newsState.communityUnread
 newsEl('announcements-badge').textContent=newsState.announcements.some(a=>a.unread)?'●':''
 newsEl('notifications-badge').textContent=unread?String(Math.min(unread,99)):''
}
async function refreshCommunityBadge(){
 if(!newsAPI?.communityUnread)return
 try{const total=await newsAPI.communityUnread();if(Number.isInteger(total)&&total>=0){newsState.communityUnread=total;banner()}}catch{}
}
function renderNews(){renderAnn();renderChanges();renderNotifications();banner()}
async function fetchNews({network=false}={}){
 const requestId=++newsRequestId
 const [packs,ann]=await Promise.allSettled([
  newsAPI?.packNews?.(),
  network?newsAPI?.refreshAnnouncements?.():newsAPI?.announcements?.()
 ])
 // A cached read may finish after a newer online refresh; never replace fresh announcements.
 if(requestId<lastAppliedNewsRequest)return
 lastAppliedNewsRequest=requestId
 if(packs.status==='fulfilled'&&packs.value){
  newsState.packs=Array.isArray(packs.value.history)?packs.value.history:[]
  newsState.readPack=new Set((packs.value.notifications||[]).filter(n=>n.unread===false).map(n=>n.id))
 }
 if(ann.status==='fulfilled'&&Array.isArray(ann.value?.announcements))
  newsState.announcements=ann.value.announcements
 newsState.loaded=true
 renderNews()
}
window.addEventListener('floas:news-open',async e=>{
 const view=e.detail?.view
 await fetchNews({network:view==='announcements'})
 if(view==='announcements'){
  const ids=newsState.announcements.filter(a=>a.unread).map(a=>a.id)
  if(ids.length)await newsAPI?.markAnnouncementsRead?.(ids)
 }else if(view==='changelogs'||view==='notifications'){
  const ids=newsState.packs.filter(p=>!newsState.readPack.has(p.id)).map(p=>p.id)
  if(ids.length)await newsAPI?.markPackNewsRead?.(ids)
 }
 await fetchNews()
})
newsEl('announcements-refresh').addEventListener('click',()=>fetchNews({network:true}))
if(newsAPI?.onNewsChanged)newsAPI.onNewsChanged(()=>fetchNews({network:true}))
if(newsAPI){
 // Check the server immediately: cached announcements alone can hide new staff notices.
 void fetchNews({network:true})
 void refreshCommunityBadge()
 // Poll the staff feed while the launcher is open, without requiring the Anúncios panel.
 let refreshPending=false
 async function checkNewAnnouncements(){
  if(refreshPending||document.hidden)return
  refreshPending=true
  try{await fetchNews({network:true})}finally{refreshPending=false}
 }
 setInterval(()=>void checkNewAnnouncements(),5000)
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)void checkNewAnnouncements()})
 window.addEventListener('focus',()=>void checkNewAnnouncements())
 setInterval(()=>{if(!document.hidden)void refreshCommunityBadge()},30000)
 window.addEventListener('focus',()=>void refreshCommunityBadge())
}
setInterval(()=>{if(newsState.loaded){banner();document.querySelectorAll('.news-when').forEach(n=>n.textContent=relativeTime(n.dateTime))}},60000)
