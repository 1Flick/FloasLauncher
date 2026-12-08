'use strict'
;(()=>{
 const section=document.getElementById('installed-launches');if(!section)return
 const title=document.createElement('h3'),hint=document.createElement('p'),button=document.createElement('button'),status=document.createElement('p')
 title.textContent='Outras versões instaladas'
 hint.className='source-hint';hint.textContent='Escolha o manifesto de Vanilla, Forge, NeoForge, Fabric ou Quilt e depois a pasta do jogo. Use apenas instalações confiáveis: ao jogar com Microsoft, o cliente e os mods recebem a sessão do jogo. O modpack do FloasSMP não será aplicado.'
 button.type='button';button.className='quiet-btn';button.textContent='Jogar versão instalada…'
 status.setAttribute('role','status');status.className='hint'
 section.append(title,hint,button,status)
 let pending=false,running=false
 const buttonState=()=>{button.disabled=pending||running||!window.lunar?.playInstalled}
 window.lunar?.onGameStatus?.(s=>{running=!!s?.busy;buttonState()})
 window.lunar?.gameStatus?.().then(s=>{running=!!s?.busy;buttonState()}).catch(()=>{})
 button.addEventListener('click',async()=>{
   if(pending||running)return
   pending=true;buttonState();status.textContent=''
   try{const r=await window.lunar.playInstalled();status.textContent=r?.canceled?'':r?.message||'Não foi possível iniciar a versão.'}
   catch{status.textContent='Não foi possível abrir a versão instalada.'}
   finally{pending=false;buttonState()}
 })
 buttonState()
})()
