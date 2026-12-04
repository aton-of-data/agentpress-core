// Preloaded (`node --expose-internals --require <this>`) by the Vercel handler.
//
// dsh reaches Node's internal module loaders through `node-addon-require-builtin`,
// a native addon that locates V8 internals by pattern-matching machine code. That
// match fails on Vercel's Linux Node build ("Unsupported/no-getter"). With
// --expose-internals Node hands out the same internal modules through plain
// require(), so this shim answers the addon's API that way instead.
'use strict'
const Module = require('node:module')

const ALLOWED = /^internal\/modules\//
const shim = {
  requireBuiltin(id) {
    if (!ALLOWED.test(id)) throw new Error(`require-builtin shim: ${id} is not allowed`)
    return require(id)
  },
  isAllowedInternalId: id => ALLOWED.test(id),
  getBindingInfo: () => Object.freeze({ mode: 'expose-internals', product: 'require-builtin', backend: 'node', abi: process.versions.modules }),
}
shim.default = shim

const load = Module._load
Module._load = function (request, parent, isMain) {
  if (request === 'node-addon-require-builtin') return shim
  return load.call(this, request, parent, isMain)
}
