'use strict'

const {test}=require('node:test')
const assert=require('node:assert/strict')
const {setImmediate:nextTurn}=require('node:timers/promises')
const {atStartup,createRestartCoordinator}=require('../app/lunar/floas-start.cjs')

test('abertura verifica os dois índices em paralelo e preserva a prioridade do launcher', async () => {
    for (const phase of ['current','error','unavailable','ready','applying']) {
        const calls=[]
        const verdict=Promise.withResolvers()
        const packs={
            init:async()=>{calls.push('pack-index')}, snapshot:()=>({phase:'ready'}),
            busy:()=>false, apply:()=>{calls.push('pack-install')}
        }
        const startup=atStartup(packs,()=>!['ready','applying'].includes(phase),()=>{
            calls.push('launcher-index')
            return verdict.promise
        })
        assert.deepEqual(calls,['pack-index','launcher-index'])
        verdict.resolve()
        await startup
        assert.equal(calls.includes('pack-install'),['current','error','unavailable'].includes(phase))
    }
})

test('reinício espera ações enfileiradas e o jogo, reserva uma única troca e espera confirmação do helper',async t=>{
    t.mock.timers.enable({apis:['setTimeout']})
    const userOperation=Promise.withResolvers(),handoff=Promise.withResolvers()
    let gameRunning=true,spawns=0,quits=0
    const restart=createRestartCoordinator({
        busy:()=>gameRunning,
        apply:async signal=>{assert.equal(signal.aborted,false);spawns++;return handoff.promise},
        quit:()=>{quits++},resume:assert.fail
    })
    const tracked=restart.protect(()=>userOperation.promise)
    restart.ready()
    restart.ready()
    assert.equal(spawns,0)
    userOperation.resolve()
    await tracked
    assert.equal(spawns,0)
    gameRunning=false
    t.mock.timers.tick(1000)
    assert.equal(spawns,1)
    restart.ready()
    await assert.rejects(restart.protect(assert.fail),/reiniciando/)
    assert.equal(quits,0)
    handoff.resolve(true)
    await nextTurn()
    assert.equal(quits,1)
    restart.ready()
    assert.equal(spawns,1)
})

test('fechamento voluntário durante a confirmação cancela a reabertura e o download automático do pack',async()=>{
    let signal
    const finished=Promise.withResolvers()
    const restart=createRestartCoordinator({
        busy:()=>false,
        apply:async abort=>{
            signal=abort
            await finished.promise
            return !abort.aborted
        },
        quit:assert.fail,resume:assert.fail
    })
    restart.ready()
    assert.equal(signal.aborted,false)
    restart.stop()
    assert.equal(signal.aborted,true)
    finished.resolve()
    await nextTurn()
    restart.ready()
    assert(restart.stopping())

    const stoppedBeforeReady=createRestartCoordinator({busy:assert.fail,apply:assert.fail,quit:assert.fail,resume:assert.fail})
    stoppedBeforeReady.stop()
    stoppedBeforeReady.ready()
    await nextTurn()
})

test('uma falha ao iniciar a troca deixa o jogador usar a versão atual e retoma a instalação do pack',async()=>{
    let resumed=0
    const restart=createRestartCoordinator({busy:()=>false,apply:async()=>false,quit:assert.fail,resume:()=>resumed++})
    restart.ready()
    await nextTurn()
    assert.equal(resumed,1)
    assert.equal(restart.stopping(),false)
    assert.equal(await restart.protect(()=>42),42)
})
