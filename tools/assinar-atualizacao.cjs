'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash, createPrivateKey, createPublicKey, sign } = require('node:crypto')
const { verifyEnvelope } = require('../app/lunar/launcher-update.cjs')
const pkg = require('../package.json')

async function main() {
    const [exePath, keyPath, outputPath, ...extra] = process.argv.slice(2)
    if (!exePath || !keyPath || !outputPath || extra.length) {
        throw new Error('Uso: node tools/assinar-atualizacao.cjs <exe-final> <chave-privada-PEM-local> <novo-launcher-update.json>')
    }

    const official = createPublicKey(await fs.readFile(path.join(__dirname, '../app/lunar/launcher-update-public.pem')))
    const privateKey = createPrivateKey(await fs.readFile(keyPath))
    if (privateKey.asymmetricKeyType !== 'ed25519' || !createPublicKey(privateKey).equals(official)) {
        throw new Error('A chave fornecida não corresponde à chave de atualização deste launcher.')
    }

    const file = await fs.open(exePath, 'r')
    let size
    let sha256
    try {
        const stat = await file.stat()
        if (!stat.isFile() || stat.size < 2 || stat.size > 256 * 1024 * 1024) {
            throw new Error('Tamanho de executável inválido.')
        }
        const header = Buffer.alloc(2)
        await file.read(header, 0, header.length, 0)
        if (header.toString('ascii') !== 'MZ') throw new Error('O arquivo precisa ser o portátil final de Windows.')
        const hash = createHash('sha256')
        size = 0
        for await (const block of file.createReadStream({ start: 0, autoClose: false })) {
            hash.update(block)
            size += block.length
        }
        const end = await file.stat()
        if (size !== stat.size || end.size !== stat.size || end.mtimeMs !== stat.mtimeMs) {
            throw new Error('O executável mudou durante a leitura.')
        }
        sha256 = hash.digest('hex')
    } finally {
        await file.close()
    }

    const payload = Buffer.from(JSON.stringify({
        schema: 1, product: pkg.productName, channel: 'stable', platform: 'win32', arch: 'x64',
        version: pkg.version, size, sha256, url: 'https://floas-smp.squareweb.app/downloads/FloasSMP-Launcher.exe'
    }))
    const contents = Buffer.from(JSON.stringify({
        payload: payload.toString('base64'), signature: sign(null, payload, privateKey).toString('base64')
    }) + '\n')
    verifyEnvelope(contents, official)
    await fs.writeFile(outputPath, contents, { flag: 'wx' })
    console.log('Manifesto assinado e verificado para %s, SHA-256 %s.', pkg.version, sha256)
}

main().catch(error => {
    console.error(error.message)
    process.exitCode = 1
})
