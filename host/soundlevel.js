'use strict';
// How loud a recording is while it's being made (host/recorder.js), for the wave in the status bar: one level, 0 to 1, for every
// LEVEL_MS of sound. The desktop app has the same file (main/soundlevel.js).
const fs = require('fs');

const LEVEL_MS = 80;
const TAIL_MS = 80;
const WAV_HEADER = 44;

// 16-bit mono sound in pieces of any size → onLevel(the loudest sample) for each LEVEL_MS
function levelReader(rate, onLevel) {
  const block = Math.round(rate * LEVEL_MS / 1000);
  let odd = null, peak = 0, n = 0;
  return (chunk) => {
    const b = odd ? Buffer.concat([odd, chunk]) : chunk, end = b.length - (b.length % 2);
    for (let i = 0; i < end; i += 2) {
      const x = Math.abs(b.readInt16LE(i)); if (x > peak) peak = x;
      if (++n === block) { onLevel(peak / 32768); peak = 0; n = 0; }
    }
    odd = end < b.length ? Buffer.from(b.subarray(end)) : null;
  };
}

// The same from a WAV that another program is still writing (sox can't send the sound to two places). → stop()
function tailLevels(file, rate, onLevel) {
  const read = levelReader(rate, onLevel), buf = Buffer.alloc(64 * 1024);
  let at = WAV_HEADER, fd = null;
  const timer = setInterval(() => {
    try {
      fd ??= fs.openSync(file, 'r');
      for (let n; (n = fs.readSync(fd, buf, 0, buf.length, at)) > 0;) { at += n; read(buf.subarray(0, n)); }
    } catch { /* not there yet */ }
  }, TAIL_MS);
  return () => { clearInterval(timer); if (fd !== null) { try { fs.closeSync(fd); } catch { /* gone */ } fd = null; } };
}

module.exports = { levelReader, tailLevels, LEVEL_MS };
