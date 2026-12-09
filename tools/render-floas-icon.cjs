'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { Resvg } = require('@resvg/resvg-js')
const root = path.resolve(__dirname, '..')
const svg = fs.readFileSync(path.join(root, 'app/lunar/assets/floas-lily-clean.svg'), 'utf8')
const renderer = new Resvg(svg, {fitTo:{mode:'width',value:256}})
const png = renderer.render().asPng()
for (const filename of [
  'build/icon.png',
  'app/lunar/assets/floas-icon.png',
  'app/lunar/assets/floas-mark-2026.png'
]) {
  fs.writeFileSync(path.join(root, filename), png)
}
console.log('Floas lily icon generated at 256x256 with transparent background.')
