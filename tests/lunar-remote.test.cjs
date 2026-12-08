'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createHash } = require('node:crypto')
const { syncRemote } = require('../app/lunar/pack-remote.cjs')

const source = 'https://pack.example.org/latest'
const zip = Buffer.from('504b0506000000000000000000000000000000000000', 'hex') // valid empty test ZIP
const sum = createHash('sha256').update(zip).digest('hex')
async function setup(t) {
    const cacheDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'lunar-remote-')))
    t.after(() => fs.rm(cacheDir, { recursive: true, force: true }))
    return (fetchImpl, options) => syncRemote({ source, cacheDir, fetchImpl, ...options })
}
function ok(body, headers = {}) { return new Response(body, { headers }) }
function desc(v, sha256 = sum, url = './packs/lunar.zip') { return JSON.stringify({ version: v, url, sha256 }) }
function scripted(...handlers) {
    let used = 0
    const run = async (...args) => {
        assert.ok(used < handlers.length, 'unexpected fetch')
        return handlers[used++](...args)
    }
    run.count = () => used
    return run
}

test('ZIP direto: grava por hash, informa progresso e checa servidor no próximo início', async t => {
    const sync = await setup(t)
    const progress = []
    const first = await sync(async () => ok(zip, { etag: '"t3"', 'content-length': String(zip.length) }),
        { onProgress: p => progress.push(p.phase) })
    assert.equal(first.changed, true)
    assert.equal(first.record.sha256, sum)
    assert.equal(first.record.version, null)
    assert.equal(first.record.size, zip.length)
    assert.equal(path.basename(first.filePath), sum + '.zip')
    assert.deepEqual(await fs.readFile(first.filePath), zip)
    assert.deepEqual([progress[0], progress.at(-1)], ['checking', 'verified'])
    assert.ok(progress.includes('downloading'))
    const mock = scripted((href, { headers }) => {
        assert.equal(href, source)
        assert.equal(headers['if-none-match'], '"t3"')
        return new Response(null, { status: 304 })
    })
    const same = await sync(mock, { previous: first.record })
    assert.deepEqual(same, { ...first, changed: false })
    assert.equal(mock.count(), 1)
})

test('sem validadores, relê o ZIP e distingue conteúdo igual de nova revisão', async t => {
    const sync = await setup(t)
    const first = await sync(async () => ok(zip))
    const same = await sync(async () => ok(zip), { previous: first.record })
    assert.equal(same.changed, false)
    const next = await sync(async () => ok(Buffer.concat([zip, Buffer.from('T3')])), { previous: first.record })
    assert.equal(next.changed, true)
    assert.notEqual(first.filePath, next.filePath)
    assert.deepEqual(await fs.readFile(first.filePath), zip)
})

test('304 nunca confia em cache corrompido: baixa outra vez sem validador', async t => {
    const sync = await setup(t)
    const first = await sync(async () => ok(zip, { etag: '"v1"' }))
    await fs.writeFile(first.filePath, 'corrupt')
    const mock = scripted(() => new Response(null, { status: 304 }), (_uri, opts) => {
        assert.equal(opts.headers['if-none-match'], undefined)
        return ok(zip)
    })
    const repaired = await sync(mock, { previous: first.record })
    assert.equal(mock.count(), 2)
    assert.deepEqual(await fs.readFile(repaired.filePath), zip)
})

test('descritor redirecionado resolve ZIP relativo na origem final; revisão em cache evita nova transferência', async t => {
    const sync = await setup(t)
    const manifest = 'https://assets.example.org/t3/stable.json'
    const mock = scripted(() => new Response(null, { status: 302, headers: { location: manifest } }),
        href => { assert.equal(href, manifest); return ok(desc('3.0')) },
        href => { assert.equal(href, 'https://assets.example.org/t3/packs/lunar.zip'); return ok(zip) })
    const first = await sync(mock)
    assert.equal(first.record.version, '3.0')
    assert.equal(first.record.source, source)
    assert.equal(mock.count(), 3)
    const check = scripted(() => ok(desc('3.0')))
    assert.equal((await sync(check, { previous: first.record })).changed, false)
    assert.equal(check.count(), 1)
    await assert.rejects(sync(async () => ok(desc('2.99')), { previous: first.record }), /versão anterior/)
    await assert.rejects(sync(async () => ok(desc('3.0', '0'.repeat(64))), { previous: first.record }), /nova versão/)
})

test('falha de hash ou tamanho, resposta parcial e cancelamento preservam o ZIP existente e não deixam .part', async t => {
    const sync = await setup(t)
    const first = await sync(async () => ok(zip))
    await assert.rejects(sync(scripted(() => ok(desc('next','0'.repeat(64))), () => ok(zip)), { previous: first.record }), /SHA-256/)
    await assert.rejects(sync(async () => ok(zip, { 'content-length': '300' })), /incompleto/)
    await assert.rejects(sync(async () => ok(zip, { 'content-length': '2147483649' })), /2 GiB/)
    await assert.rejects(sync(async () => new Response(zip, { status: 206 })), /HTTP 206/)
    await assert.rejects(sync(async () => ok('{'.repeat(131073))), /128 KiB/)
    const controller = new AbortController()
    await assert.rejects(sync(async () => ok(zip), {
        signal: controller.signal, onProgress(p) { if (p.phase === 'downloading') controller.abort() }
    }), /cancelada/)
    assert.deepEqual(await fs.readFile(first.filePath), zip)
    assert.deepEqual(await fs.readdir(path.dirname(first.filePath)), [sum + '.zip'])
})

test('recusa protocolos, credenciais, endereços locais, redirecionamentos perigosos e HTML em vez do ZIP', async t => {
    const sync = await setup(t)
    for (const link of ['http://pack.example.org', 'file:///etc/passwd', 'https://x:y@app.example.org/p',
        'https://localhost/', 'https://a.localhost/', 'https://127.1/', 'https://[::1]/', 'https://[::ffff:127.0.0.1]/']) {
        const noFetch = scripted()
        await assert.rejects(sync(noFetch, { source: link }), /HTTPS público/)
        assert.equal(noFetch.count(), 0)
    }
    const bounce = scripted(() => new Response(null, { status: 301, headers: { location: 'https://169.254.169.254/x' } }))
    await assert.rejects(sync(bounce), /HTTPS público/)
    assert.equal(bounce.count(), 1)
    await assert.rejects(sync(async () => ok('<html>share page</html>')), /download direto/)
    await assert.rejects(sync(scripted(() => ok(desc('t3')), () => ok('{}'))), /não é um ZIP/)
})
