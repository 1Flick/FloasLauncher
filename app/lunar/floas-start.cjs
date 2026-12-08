'use strict'

// Launching the game or explicitly applying a pack has its own path. This function
// only decides whether to begin an unattended pack installation at startup.
function startPack(packs, canInstall) {
    if (packs.snapshot().phase === 'ready' && canInstall() && !packs.busy()) return packs.apply()
}

async function atStartup(packs, canInstall, checkLauncher) {
    await Promise.all([packs.init(), checkLauncher?.()])
    return startPack(packs, canInstall)
}

// Only a verified, staged executable can schedule a restart. Wait for queued IPC
// operations as well as background services or a game inherited from a prior run.
function createRestartCoordinator({busy, apply, quit, resume, recheckMs=1000}) {
    let operations=0, waiting=false, applying=false, stopped=false, timer, handoff
    function stop() {
        stopped=true
        waiting=false
        clearTimeout(timer)
        handoff?.abort()
    }
    async function attempt() {
        if (!waiting || applying || stopped) return
        if (operations || busy()) {
            if (!timer) {
                timer=setTimeout(()=>{timer=undefined; wake()},recheckMs)
                timer.unref()
            }
            return
        }
        waiting=false
        clearTimeout(timer)
        timer=undefined
        applying=true
        handoff=new AbortController()
        let dispatched=false
        try { dispatched=await apply(handoff.signal) } catch { /* Keep the current process usable. */ }
        handoff=undefined
        if (stopped) return
        if (dispatched) {
            stop()
            quit()
        } else {
            applying=false
            await resume()
        }
    }
    function wake() {
        void attempt().catch(()=>console.warn('Falha ao retomar o launcher após verificar a atualização.'))
    }
    return {
        ready() { if (!stopped && !applying) { waiting=true; wake() } },
        async protect(action) {
            if (applying) throw Error('O launcher está reiniciando para instalar uma atualização.')
            operations++
            try { return await action() }
            finally { operations--; if (waiting) wake() }
        },
        stop,
        stopping:()=>stopped || applying
    }
}

module.exports={atStartup,startPack,createRestartCoordinator}
