'use strict'
const {crc32}=require('node:zlib')
function storedZip(files) {
    let offset = 0
    const payload = [], catalog = []
    for (const [entry, value] of Object.entries(files)) {
        const name = Buffer.from(entry), bytes = Buffer.from(value), crc = crc32(bytes)
        const local = Buffer.alloc(30)
        local.writeUInt32LE(0x04034b50,0); local.writeUInt16LE(20,4)
        local.writeUInt32LE(crc,14); local.writeUInt32LE(bytes.length,18); local.writeUInt32LE(bytes.length,22)
        local.writeUInt16LE(name.length,26)
        const central = Buffer.alloc(46)
        central.writeUInt32LE(0x02014b50,0); central.writeUInt16LE(20,4); central.writeUInt16LE(20,6)
        central.writeUInt32LE(crc,16); central.writeUInt32LE(bytes.length,20); central.writeUInt32LE(bytes.length,24)
        central.writeUInt16LE(name.length,28); central.writeUInt32LE(offset,42)
        payload.push(local,name,bytes); catalog.push(central,name)
        offset += local.length + name.length + bytes.length
    }
    const end = Buffer.alloc(22), count = Object.keys(files).length, directory = Buffer.concat(catalog)
    end.writeUInt32LE(0x06054b50,0); end.writeUInt16LE(count,8); end.writeUInt16LE(count,10)
    end.writeUInt32LE(directory.length,12); end.writeUInt32LE(offset,16)
    return Buffer.concat([...payload,directory,end])
}
module.exports = {storedZip}
