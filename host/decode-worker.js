'use strict';
// Decodes a WAV off the extension host's thread (host/audiomessages.js): decoding is seconds of CPU for a
// long recording, which would otherwise stall every extension.
// workerData: { wav (Uint8Array), baud } → posts { result } (decodeWav's) or { error }
const { parentPort, workerData } = require('worker_threads');
const { decodeWav } = require('./audiomodem');

try {
  parentPort.postMessage({ result: decodeWav(Buffer.from(workerData.wav), { baud: workerData.baud }) });
} catch (err) {
  parentPort.postMessage({ error: err.message });
}
