'use strict'

// A failed or cancelled installation must not change the JVM used for the next launch.
function createJavaChoice({runtimeDir,prefs,isBusy,install,onProgress=()=>{}}){
    let active=null
    function select(provider){
        if(provider!=='temurin' && provider!=='graalvm')return Promise.resolve({ok:false,message:'Distribuição de Java desconhecida.'})
        if(active || isBusy())return Promise.resolve({ok:false,message:'Aguarde o preparo do Java ou feche o jogo antes de trocar.'})
        const ctrl=new AbortController(),{signal}=ctrl
        const op=Promise.resolve().then(async()=>{
            if(provider==='graalvm'){
                let last=0
                await install({root:runtimeDir,signal,onProgress:(downloadedBytes,totalBytes)=>{
                    if(signal.aborted || !Number.isFinite(totalBytes) || totalBytes<=0)return
                    if(downloadedBytes!==totalBytes && Date.now()-last<250)return
                    last=Date.now();onProgress({provider,downloadedBytes,totalBytes})
                }})
            }
            signal.throwIfAborted()
            if(isBusy())throw Error('O jogo está em execução.')
            await prefs.save({javaProvider:provider,javaPath:''})
            return {ok:true,message:provider==='graalvm'?'GraalVM 17 pronto para a próxima partida.':'Temurin 17 selecionado para a próxima partida.'}
        }).catch(e=>({ok:false,message:signal.aborted?'Troca de Java cancelada.':
            e.publicMessage || 'Não foi possível preparar o Java. Confira a conexão e o espaço em disco. A escolha anterior foi mantida.'}))
            .finally(()=>{if(active?.ctrl===ctrl)active=null})
        active={ctrl,op}
        return op
    }
    return {select,busy:()=>!!active,cancel:()=>{if(active){active.ctrl.abort();return active.op}return Promise.resolve()}}
}
module.exports={createJavaChoice}
