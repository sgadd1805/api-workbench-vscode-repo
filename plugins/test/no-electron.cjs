// The app's main modules load Electron only for their windows; the build leaves it out (build.mjs), and so do the tests.
const Module = require('module');
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'electron' ? { app: { on() {} } } : load.call(this, request, ...rest); };
