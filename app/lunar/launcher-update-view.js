'use strict'
;(() => {
    const api=window.lunar
    const el=id=>document.getElementById(id)
    const status=el('launcher-update-status'),progress=el('launcher-update-progress'),manual=el('download-launcher-manually'),check=el('check-launcher-update')
    const flags=document.querySelectorAll('[data-launcher-ready]')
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
        // The live banners announce at most ten progress steps. The detailed progress bar remains exact.
        const visible=['downloading','ready','applying'].includes(phase)
        const banner=phase==='downloading'
            ? 'Baixando a atualização'+(pct===null?'':' · '+(Math.floor(pct/10)*10)+'%')+'. O launcher vai reabrir automaticamente.'
            : text
        for(const flag of flags){
            if(visible&&flag.textContent!==banner)flag.textContent=banner
            flag.hidden=!visible
        }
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

