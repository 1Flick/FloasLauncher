'use strict'
// The player edition follows the distribution packaged with the application.
// A stale sidecar next to a portable executable is not a configuration layer.
const embedded=require('./distribution.json').source
const channelDefault=()=>embedded
module.exports={channelDefault}
