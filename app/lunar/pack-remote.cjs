'use strict'

const fs = require('node:fs/promises')
const { createReadStream } = require('node:fs')
const { createHash, randomUUID } = require('node:crypto')
const { lookup } = require('node:dns')
const https = require('node:https')
const net = require('node:net')
const path = require('node:path')
const { Readable } = require('node:stream')

const MAX_ZIP = 2 * 1024 ** 3
const MAX_JSON = 128 * 1024
const HEX = /^[0-9a-f]{64}$/
const ipv4Special = new net.BlockList(), ipv6Public = new net.BlockList(), ipv6Special = new net.BlockList()
for (const [ip, mask] of [['0.0.0.0',8], ['10.0.0.0',8], ['100.64.0.0',10], ['127.0.0.0',8],
    ['169.254.0.0',16], ['172.16.0.0',12], ['192.0.0.0',24], ['192.0.2.0',24], ['192.88.99.0',24],
    ['192.168.0.0',16], ['198.18.0.0',15], ['198.51.100.0',24], ['203.0.113.0',24],
    ['224.0.0.0',4], ['240.0.0.0',4]]) ipv4Special.addSubnet(ip, mask)
ipv6Public.addSubnet('2000::', 3, 'ipv6')
for (const [ip, mask] of [['2001::',23], ['2001:db8::',32], ['2002::',16], ['3fff::',20]]) ipv6Special.addSubnet(ip, mask, 'ipv6')
function publicIP(ip) {
    const kind = net.isIP(ip)
    return kind === 4 ? !ipv4Special.check(ip) :
        kind === 6 && ipv6Public.check(ip, 'ipv6') && !ipv6Special.check(ip, 'ipv6')
}
function remoteURL(value, base) {
    if (typeof value !== 'string' || !value || value.length > 8192) throw Error('Link do modpack inválido.')
    let url
    try { url = new URL(value, base) } catch { throw Error('Link do modpack inválido.') }
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '')
    if (url.protocol !== 'https:' || url.username || url.password || url.hash ||
        (net.isIP(host) ? !publicIP(host) : (!host.includes('.') || /\.(localhost|local|internal|home|test|invalid)$/.test(host)))) {
        throw Error('Use um link HTTPS público, sem credenciais ou fragmento.')
    }
    return url
}

// Check the actual connection address, not an earlier DNS lookup; a redirect or DNS
// rebinding cannot turn a public download into a request to a local service.
function publicLookup(host, options, done) {
    lookup(host, { ...options, all: true }, (error, rows) => {
        if (error) return done(error)
        if (!rows.length || rows.some(r => !publicIP(r.address))) return done(Error('Destino de rede não público.'))
        if (options.all) done(null, rows)
        else done(null, rows[0].address, rows[0].family)
    })
}
function publicFetch(url, { headers, signal, method='GET' }) {
    return new Promise((resolve, reject) => {
        const req = https.request(url, { method, headers, signal, lookup: publicLookup, agent: false }, res => {
            const status = res.statusCode
            const empty = method==='HEAD' || [204, 205, 304].includes(status)
            if (empty) res.destroy()
            const h = new Headers()
            for (let i = 0; i < res.rawHeaders.length; i += 2) h.append(res.rawHeaders[i], res.rawHeaders[i+1])
            const body = empty ? null : Readable.toWeb(res, {
                strategy: { highWaterMark: 256 * 1024, size: chunk => chunk.byteLength }
            })
            resolve(new Response(body, { status, headers: h }))
        })
        req.on('error', reject)
        req.setTimeout(45000, () => req.destroy(Error('Tempo de resposta do servidor esgotado.')))
        req.end()
    })
}
const abortBody = async res => { try { await res?.body?.cancel() } catch { /* May already be consumed. */ } }

async function get(url, headers, fetcher, signal, method='GET') {
    let current = url
    for (let n = 0; n <= 5; n++) {
        signal.throwIfAborted()
        const res = await fetcher(current.href, {
            method, redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer', signal,
            headers: { 'user-agent': 'FloasSMP-Launcher', accept: 'application/zip, application/json, application/octet-stream',
                'accept-encoding': 'identity', ...headers }
        })
        if (![301,302,303,307,308].includes(res.status)) return { res, current }
        await abortBody(res)
        const next = remoteURL(res.headers.get('location'), current)
        if (next.origin !== current.origin) headers = {}
        current = next
    }
    throw Error('Redirecionamentos demais no link do modpack.')
}

function headerValue(value) {
    return typeof value === 'string' && /^[\x20-\x7e]{1,512}$/.test(value) ? value : null
}
function lengthOf(res) {
    const raw = res.headers.get('content-length')
    if (raw === null) return null
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw Error('Tamanho de download inválido.')
    return Number(raw)
}
function checkHttp(res) {
    if (res.status !== 200 || !res.body) throw Error(`Falha ao baixar o modpack (HTTP ${res.status}).`)
    if (!/^(identity)?$/i.test(res.headers.get('content-encoding') || '')) {
        throw Error('O servidor precisa disponibilizar o arquivo sem uma camada adicional de compressão HTTP.')
    }
}
function zipMagic(bytes) {
    return bytes.length >= 4 && bytes[0] === 80 && bytes[1] === 75 &&
        ((bytes[2] === 3 && bytes[3] === 4) || (bytes[2] === 5 && bytes[3] === 6))
}
async function peek(body, signal) {
    const reader = body.getReader()
    const head = []
    let length = 0
    try {
        while (length < 4) {
            signal.throwIfAborted()
            const { done, value } = await reader.read()
            if (done) break
            if (value.length) { head.push(Buffer.from(value)); length += value.length }
        }
        const magic = Buffer.concat(head.map(b => b.subarray(0,4)), Math.min(4, length))
        async function* chunks() {
            try {
                for (const chunk of head) yield chunk
                while (true) {
                    signal.throwIfAborted()
                    const { done, value } = await reader.read()
                    if (done) return
                    if (value.length) yield Buffer.from(value)
                }
            } finally { try { await reader.cancel() } finally { reader.releaseLock() } }
        }
        return { isZip: zipMagic(magic), chunks: chunks(), cancel: () => reader.cancel().catch(() => {}) }
    } catch (error) { await reader.cancel().catch(() => {}); reader.releaseLock(); throw error }
}
const cacheFile = (dir, sum) => path.join(dir, sum + '.zip')
async function cacheMatches(dir, sum, signal) {
    const file = cacheFile(dir, sum)
    try {
        const stat = await fs.lstat(file)
        if (!stat.isFile() || stat.size > MAX_ZIP || stat.size < 4) return null
        const hash = createHash('sha256')
        let size = 0
        for await (const chunk of createReadStream(file, { signal })) {
            size += chunk.length
            if (size > MAX_ZIP) return null
            hash.update(chunk)
        }
        return hash.digest('hex') === sum ? size : null
    } catch (error) { if (error.code === 'ENOENT') return null; throw error }
}
async function storeZip(dir, parts, expected, total, signal, progress, validate) {
    if (total !== null && total > MAX_ZIP) throw Error('O ZIP excede o limite de 2 GiB.')
    const tmp = path.join(dir, '.' + randomUUID() + '.part')
    const handle = await fs.open(tmp, 'wx', 0o600)
    const hash = createHash('sha256')
    let received = 0, last = 0
    try {
        try {
            progress('downloading', 0, total)
            for await (const chunk of parts) {
                signal.throwIfAborted()
                received += chunk.length
                if (received > MAX_ZIP) throw Error('O ZIP excede o limite de 2 GiB.')
                hash.update(chunk)
                await handle.writeFile(chunk)
                if (Date.now() - last > 220) { progress('downloading', received, total); last = Date.now() }
            }
            if (total !== null && total !== received) throw Error('O download do ZIP ficou incompleto.')
            await handle.sync()
        } finally { await handle.close() }
        const sum = hash.digest('hex')
        if (expected && expected !== sum) throw Error('A integridade SHA-256 do modpack não confere.')
        signal.throwIfAborted()
        const meta = validate ? await validate(tmp) : null
        signal.throwIfAborted()
        const target = cacheFile(dir, sum)
        try { await fs.rename(tmp, target) }
        catch (error) { if ((await cacheMatches(dir, sum, signal)) !== received) throw error }
        return { sha256: sum, size: received, meta }
    } finally { await fs.rm(tmp, { force: true }) }
}

const MAX_INDEX=4*1024**2
async function readJSON(parts, total) {
    if (total !== null && total > MAX_INDEX) throw Error('O índice de arquivos excede 4 MiB.')
    let size = 0
    const chunks = []
    for await (const part of parts) {
        size += part.length
        if (size > MAX_INDEX) throw Error('O índice de arquivos excede 4 MiB.')
        chunks.push(part)
    }
    if (total !== null && total !== size) throw Error('O download do descritor ficou incompleto.')
    let desc
    try { desc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))) }
    catch { throw Error(size>MAX_JSON?'JSON inválido; o descritor antigo também excede 128 KiB.':'Link inválido: informe a URL de download direto do ZIP ou de um descritor JSON.') }
    if (desc?.format!==2 && size>MAX_JSON) throw Error('O descritor do modpack excede 128 KiB.')
    return desc
}
function legacyDescriptor(desc,base) {
    if(desc?.format!==undefined && desc.format!==1) throw Error('Formato de índice do modpack desconhecido.')
    const version = typeof desc?.version === 'string' ? desc.version.trim() : ''
    const sum = typeof desc?.sha256 === 'string' ? desc.sha256.toLowerCase() : ''
    if (!version || version.length > 100 || /[\u0000-\u001f\u007f]/u.test(version) || !HEX.test(sum)) {
        throw Error('O descritor precisa de version (texto), url e sha256 (64 dígitos hexadecimais).')
    }
    return { version, url: remoteURL(desc.url, base), sha256: sum }
}
function checkVersion(previous, desc) {
    if (!previous?.version) return
    if (previous.version === desc.version && previous.sha256 !== desc.sha256) {
        throw Error('O conteúdo desta versão mudou. Publique o modpack com uma nova versão.')
    }
    const numeric = /^v?(\d+(?:\.\d+){0,3})$/i
    const old = numeric.exec(previous.version), next = numeric.exec(desc.version)
    if (!old || !next) return
    const a = old[1].split('.').map(BigInt), b = next[1].split('.').map(BigInt)
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if ((b[i] || 0n) < (a[i] || 0n)) throw Error('O servidor anunciou uma versão anterior à instalada.')
        if ((b[i] || 0n) > (a[i] || 0n)) break
    }
}

/** Returns a verified local ZIP; the caller commits record only AFTER successful ZIP validation. */
async function syncRemote({ source, cacheDir, previous, onProgress, fetchImpl = publicFetch, signal: external }) {
    const url = remoteURL(source)
    if (typeof cacheDir !== 'string' || !path.isAbsolute(cacheDir)) throw Error('Pasta de cache inválida.')
    const timeout = AbortSignal.timeout(30 * 60 * 1000)
    const signal = external ? AbortSignal.any([external, timeout]) : timeout
    const progress = (phase, received = 0, total = null) => onProgress?.({ phase, received, total })
    const prev = previous?.source === url.href && typeof previous.sha256 === 'string' && HEX.test(previous.sha256) ? previous : null
    let request, read
    try {
        signal.throwIfAborted()
        await fs.mkdir(cacheDir, { recursive: true })
        const resolved=path.resolve(cacheDir), canonical=await fs.realpath(resolved)
        if (!(await fs.lstat(resolved)).isDirectory() || (process.platform==='win32'?canonical.toLowerCase()!==resolved.toLowerCase():canonical!==resolved)) throw Error('Pasta de cache inválida.')
        progress('checking')
        const conditional = {}
        if (prev?.kind!=='files' && headerValue(prev?.etag)) conditional['if-none-match'] = prev.etag
        else if (prev?.kind!=='files' && headerValue(prev?.lastModified)) conditional['if-modified-since'] = prev.lastModified
        request = await get(url, conditional, fetchImpl, signal)
        const finish = (version, sha256, size, etag, lastModified) => {
            signal.throwIfAborted()
            const record = { source: url.href, version, sha256, size, etag: headerValue(etag), lastModified: headerValue(lastModified) }
            progress('verified', size, size)
            return { changed: prev?.sha256 !== sha256, filePath: cacheFile(cacheDir, sha256), record }
        }
        if (request.res.status === 304 && prev && Object.keys(conditional).length) {
            const size = await cacheMatches(cacheDir, prev.sha256, signal)
            if (size !== null) return finish(prev.version || null, prev.sha256, size, request.res.headers.get('etag') || prev.etag,
                request.res.headers.get('last-modified') || prev.lastModified)
            request = await get(url, {}, fetchImpl, signal)
        }
        checkHttp(request.res)
        const etag = request.res.headers.get('etag'), modified = request.res.headers.get('last-modified')
        let total = lengthOf(request.res)
        read = await peek(request.res.body, signal)
        let version = null, expected = null
        if (!read.isZip) {
            const json = await readJSON(read.chunks, total)
            if(json?.format===2) return require('./pack-files.cjs').manifestResult(json,request.current,url,prev)
            const desc = legacyDescriptor(json, request.current)
            checkVersion(prev, desc)
            expected = desc.sha256
            version = desc.version
            const size = await cacheMatches(cacheDir, expected, signal)
            if (size !== null) return finish(version, expected, size, etag, modified)
            request = await get(desc.url, {}, fetchImpl, signal)
            checkHttp(request.res)
            total = lengthOf(request.res)
            read = await peek(request.res.body, signal)
            if (!read.isZip) throw Error('O arquivo informado no descritor não é um ZIP.')
        }
        const stored = await storeZip(cacheDir, read.chunks, expected, total, signal, progress)
        return finish(version, stored.sha256, stored.size, etag, modified)
    } catch (error) {
        if (timeout.aborted) throw Error('O download do modpack excedeu 30 minutos.')
        if (external?.aborted) throw Error('Atualização do modpack cancelada.')
        if (error.code || error instanceof TypeError) throw Error('Falha ao acessar o modpack. Verifique a conexão e o espaço em disco.', { cause: error })
        throw error
    } finally { await read?.cancel(); await abortBody(request?.res) }
}

/** Only the explicit file chooser calls this. Validate the same bytes we will install. */
async function cacheChosenZip({sourceFile,cacheDir,inspect,signal,onProgress}) {
    if(typeof sourceFile!=='string'||!path.isAbsolute(sourceFile)||path.extname(sourceFile).toLowerCase()!=='.zip')
        throw Error('Selecione um arquivo ZIP local.')
    const st=await fs.lstat(sourceFile)
    if(!st.isFile()||st.isSymbolicLink()||st.size<4||st.size>MAX_ZIP)throw Error('Selecione um ZIP local regular de até 2 GiB.')
    const dir=path.resolve(cacheDir)
    await fs.mkdir(dir,{recursive:true})
    const canonical=await fs.realpath(dir)
    if(!(await fs.lstat(dir)).isDirectory()||(process.platform==='win32'?canonical.toLowerCase()!==dir.toLowerCase():canonical!==dir))
        throw Error('Pasta de cache inválida.')
    async function* bytes() { yield* createReadStream(sourceFile,{signal}) }
    const {sha256,size,meta}=await storeZip(dir,bytes(),null,st.size,signal,
        (_phase,received,total)=>onProgress?.({received,total}),tmp=>inspect(tmp,{verifyContent:true}))
    return {filePath:cacheFile(dir,sha256),meta,record:{sha256,size,version:null}}
}
module.exports = { syncRemote, cacheChosenZip, fileHTTP:{remoteURL,get,abortBody,publicFetch,checkHttp,lengthOf,readJSON,legacyDescriptor,checkVersion,MAX_INDEX} }
