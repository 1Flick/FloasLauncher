'use strict'
;(() => {
    const api=window.lunar
    const el=id=>document.getElementById(id)
    const status=el('launcher-update-status'),progress=el('launcher-update-progress'),manual=el('download-launcher-manually'),check=el('check-launcher-update')
    const updateDialog=el('launcher-update-dialog')
    const updateTitle=el('update-center-title'),updateDescription=el('update-center-description')
    const updateStage=el('update-center-stage'),updatePercent=el('update-center-percent')
    const updateTrack=el('update-center-track'),updateFill=el('update-center-fill')
    const updateFootnote=el('update-center-footnote'),backgroundButton=el('update-center-background')
    let backgrounded=false,previousPhase=''
    backgroundButton.addEventListener('click',()=>{backgrounded=true;if(updateDialog.open)updateDialog.close()})
    updateDialog.addEventListener('cancel',event=>{
        // Downloading should not block account access or Minecraft operations.
        if(previousPhase==='applying')event.preventDefault()
        else backgrounded=true
    })
    const messages={
        idle:'Pronto para procurar atualizações.', checking:'Procurando uma nova versão…',
        downloading:'Baixando a atualização em segundo plano.', ready:'O launcher vai reiniciar assim que as operações em andamento terminarem.',
        applying:'Instalando a atualização. O launcher vai reabrir automaticamente.',
        current:'Você já está com a versão mais recente.', unavailable:'A atualização automática não está disponível nesta cópia.',
        error:'Não foi possível atualizar agora. Você pode continuar usando esta versão.'
    }
    function render(s){
        const phase=s&&Object.hasOwn(messages,s.phase)?s.phase:'unavailable'
        const version=typeof s?.version==='string'&&/^\d+\.\d+\.\d+$/.test(s.version)?s.version:''
        const pct=typeof s?.percent==='number'&&Number.isFinite(s.percent)?Math.max(0,Math.min(100,s.percent)):null
        const explanatory=(phase==='error'||phase==='unavailable')&&typeof s?.message==='string'&&s.message.length>0&&s.message.length<=250?s.message:''
        const text=(phase==='ready'&&version?'Versão '+version+' pronta. ':'')+(explanatory||messages[phase])
        if(status.textContent!==text)status.textContent=text
        progress.hidden=phase!=='downloading'
        if(pct===null)progress.removeAttribute('value');else progress.value=pct
        // Display the exact progress in the center, not in the window's title bar.
        const visible=['downloading','ready','applying'].includes(phase)
        if(phase==='downloading'){
            updateTitle.textContent='Atualizando o launcher'
            updateDescription.textContent=version?'Preparando a versão '+version+' para você.':'Baixando uma nova versão do FloasSMP.'
            updateStage.textContent='Baixando atualização'
            updateFootnote.textContent='O launcher vai reabrir automaticamente quando estiver pronto.'
            updatePercent.textContent=pct===null?'…':Math.round(pct)+'%'
            updateFill.style.width=pct===null?'35%':pct+'%'
            updateTrack.classList.toggle('indeterminate',pct===null)
            if(pct===null)updateTrack.removeAttribute('aria-valuenow')
            else updateTrack.setAttribute('aria-valuenow',String(Math.round(pct)))
            backgroundButton.hidden=false
        }else if(phase==='ready'||phase==='applying'){
            updateTitle.textContent=phase==='ready'?'Download concluído!':'Instalando atualização'
            updateDescription.textContent=phase==='ready'?'Tudo pronto para instalar a versão '+(version||'nova')+'.':'Aplicando os arquivos. Não feche o launcher.'
            updateStage.textContent=phase==='ready'?'Aguardando reinício':'Finalizando instalação'
            updatePercent.textContent=phase==='ready'?'100%':'✓'
            updateFill.style.width='100%'
            updateTrack.classList.remove('indeterminate')
            updateTrack.setAttribute('aria-valuenow','100')
            updateFootnote.textContent=phase==='ready'?'O aplicativo será reiniciado assim que possível.':'O FloasSMP abrirá automaticamente.'
            backgroundButton.hidden=phase==='applying'
        }
        if(phase==='applying'&&previousPhase!=='applying')backgrounded=false
        if(visible&&!backgrounded&&!updateDialog.open){
            // A modal dialog sits above the account welcome screen as well.
            try{updateDialog.showModal()}catch{}
        }else if(!visible&&updateDialog.open)updateDialog.close()
        if(!visible)backgrounded=false
        previousPhase=phase
        check.disabled=!api?.checkLauncherUpdate||['checking','downloading','ready','applying','unavailable'].includes(phase)
        manual.hidden=!api?.openLauncherDownload||!['error','unavailable'].includes(phase)
    }
    check.addEventListener('click',async()=>{
        check.disabled=true
        try{await api.checkLauncherUpdate();render(await api.launcherUpdateState())}catch{render({phase:'error'})}
    })
    manual.addEventListener('click',()=>{api?.openLauncherDownload?.().catch(()=>{status.textContent='Acesse floas-smp.squareweb.app e clique em Baixar launcher.'})})
    let changed=false
    const off=api?.onLauncherUpdate?.(s=>{changed=true;render(s)})
    window.addEventListener('pagehide',()=>off?.(),{once:true})
    if(api?.launcherUpdateState){api.launcherUpdateState().then(s=>{if(!changed)render(s)}).catch(()=>{if(!changed)render({phase:'error'})})}
    else render({phase:'unavailable'})
})()

