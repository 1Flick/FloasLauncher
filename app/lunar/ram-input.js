'use strict';
// Same conversion in the settings preview and the main process that saves it.
;(function () {
    function toMemoryMiB(value, {minMemoryMiB:min,maxMemoryMiB:max}) {
        if (!Number.isSafeInteger(value) || value <= 0 || value > max) return null
        const shortcut = value % 1000 === 0
        const desired = shortcut ? value / 1000 : Math.round(value / 1024)
        const low = Math.ceil(min / 1024), high = Math.floor(max / 1024)
        if (high < low || (value < min && !(shortcut && desired >= low))) return null
        return Math.min(high, Math.max(low, desired)) * 1024
    }
    if (typeof module !== 'undefined' && module.exports) module.exports = {toMemoryMiB}
    else window.lunarRam = Object.freeze({toMemoryMiB})
})()
