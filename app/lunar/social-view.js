'use strict';
(() => {
 const $=id=>document.getElementById(id)
 const api=window.lunar
 const rail=$('social-rail'),chat=$('social-chat'),status=$('social-rail-status'),list=$('social-friends-list')
 if(!api?.socialApi||!rail||!chat)return
 let people=[],current=null,visible=false,refreshing=false,chatLoading=false
 const node=(tag,cls,value)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(value!==undefined)el.textContent=String(value);return el}
 function message(value){status.textContent=value}
 function toggle(open){
  visible=open;rail.hidden=!open
  $('social-friends-shortcut').setAttribute('aria-expanded',String(open))
  if(open)void refreshFriends()
  else {chat.hidden=true;current=null}
 }
 function refreshImages() {
  // User-generated image media is never parsed as HTML.
  return null
 }
 function picture(user){
  const image=node('img','social-rail-avatar')
  image.alt='Foto de '+(user.username||'jogador')
  if(typeof user.id==='string'&&/^[0-9]{17,20}$/.test(user.id)){
   const hash=user.avatar
   image.src=/^(?:a_)?[0-9a-f]{32}$/.test(hash||'')
    ?'https://cdn.discordapp.com/avatars/'+user.id+'/'+hash+'.png?size=80'
    :'https://cdn.discordapp.com/embed/avatars/'+Number((BigInt(user.id)>>22n)%6n)+'.png'
  }else image.src='assets/lirio.svg'
  image.onerror=()=>{image.onerror=null;image.src='assets/lirio.svg'}
  return image
 }
 async function refreshFriends(){
  if(refreshing||!visible)return
  refreshing=true
  try{
   const result=await api.socialApi('me')
   if(!result?.ok){
    list.replaceChildren()
    message(result?.error||'Entre no Discord para acessar seus amigos.')
    if(result?.loginRequired){
     const button=node('button','social-login','Entrar com Discord')
     button.type='button';button.onclick=()=>api.openCommunity('friends')
     list.append(button)
    }
    return
   }
   people=Array.isArray(result.friends)?result.friends:[]
   const accepted=people.filter(friend=>friend.state==='accepted')
   $('social-online-count').textContent=accepted.length+' amigo(s) • Discord'
   list.replaceChildren()
   message(accepted.length?'Clique em um amigo para conversar.':'Nenhum amigo adicionado.')
   for(const friend of accepted){
    const button=node('button','social-friend-entry')
    button.type='button';button.append(picture(friend))
    const label=node('span','social-friend-name')
    label.append(node('strong','',friend.username),node('small','','Amigo Floas'))
    button.append(label)
    button.onclick=()=>void openChat(friend)
    list.append(button)
   }
   if(people.some(friend=>friend.state==='pending')){
    const pending=node('p','social-pending','Você tem pedidos pendentes. Gerencie no site.')
    list.append(pending)
   }
  }catch{message('Falha ao consultar os amigos.')}
  finally{refreshing=false}
 }
 async function openChat(friend){
  current=friend;chat.hidden=false;$('social-chat-name').textContent=friend.username
  $('social-chat-messages').replaceChildren()
  await refreshChat()
  $('social-chat-input').focus()
 }
 async function refreshChat(){
  if(chat.hidden||!current||chatLoading)return
  chatLoading=true;const who=current.id
  try{
   const result=await api.socialApi('chat',who)
   if(current?.id!==who||chat.hidden)return
   const box=$('social-chat-messages');const nearBottom=box.scrollHeight-box.scrollTop-box.clientHeight<70
   box.replaceChildren()
   if(!result?.ok)box.append(node('p','social-chat-help',result?.error||'Chat indisponível.'))
   else for(const m of result.messages||[]){
    const line=node('div','social-chat-bubble'+(m.sender===m.receiver?'':''))
    line.dataset.sender=m.sender
    line.textContent=String(m.body||'').slice(0,1800)
    line.classList.toggle('mine',m.sender!==who)
    box.append(line)
   }
   if(nearBottom)box.scrollTop=box.scrollHeight
  }catch{ /* Retain other UI functionality on an offline session. */ }
  finally{chatLoading=false}
 }
 $('social-chat-form').addEventListener('submit',async event=>{
  event.preventDefault();if(!current)return
  const input=$('social-chat-input'),value=input.value.trim()
  if(!value)return
  const send=$('social-chat-form').querySelector('button')
  send.disabled=true
  try{const result=await api.socialApi('send',current.id,value)
   if(!result?.ok)throw Error(result?.error||'Não foi possível enviar a mensagem.')
   input.value='';await refreshChat()
  }catch(error){$('social-chat-messages').append(node('p','social-chat-help',error.message))}
  finally{send.disabled=false;input.focus()}
 })
 $('social-friends-shortcut').onclick=()=>toggle(!visible)
 $('social-rail-close').onclick=()=>toggle(false)
 $('social-chat-close').onclick=()=>{chat.hidden=true;current=null}
 $('social-refresh').onclick=()=>void refreshFriends()
 $('social-open-website').onclick=()=>api.openCommunity('friends')
 window.addEventListener('floas:social-open',event=>{toggle(true);if(event.detail?.tab==='messages'&&!current)$('social-friends-list').focus()})
 window.addEventListener('floas:forum-visible',event=>{if(event.detail?.visible){rail.hidden=true;chat.hidden=true}else if(visible){rail.hidden=false;if(current)chat.hidden=false}})
 setInterval(()=>{if(visible&&!document.hidden)void refreshFriends();if(current&&!chat.hidden&&!document.hidden)void refreshChat()},8000)
})()
