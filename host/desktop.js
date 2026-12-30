'use strict';
// Sharing the desktop app's data. The desktop app keeps projects, history, accounts and settings in its
// user-data folder (Electron's userData for "api-workbench", the same folder its CLI reads), with secrets
// sealed by Electron's safeStorage, which is Chromium's OSCrypt:
//   macOS   "v10" + AES-128-CBC, key = PBKDF2-SHA1(the "api-workbench Safe Storage" Keychain password, "saltysalt",
//           1003 rounds), IV = 16 spaces
//   Windows "v10" + 12-byte nonce + AES-256-GCM (ciphertext, 16-byte tag), key = Local State's os_crypt.encrypted_key
//           opened with DPAPI
// To use the same folder, the extension seals and opens secrets the same way with the same key. Before it does,
// every sealed value already there is checked: API Workbench's storage turns a secret it can't open into '' and
// saves, so sharing with a key that doesn't fit would wipe the desktop app's secrets.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');

const APP = 'api-workbench';
const CACHE = 'api-workbench.desktopKey'; // the derived key, kept in VS Code's SecretStorage: one Keychain prompt, not one per start

// Same as the CLI's defaultDataDir (api-workbench/cli/load.mjs).
function desktopDataDir(platform = process.platform, env = process.env, home = os.homedir()) {
  if (platform === 'win32') return path.win32.join(env.APPDATA || path.win32.join(home, 'AppData', 'Roaming'), APP);
  if (platform === 'darwin') return path.posix.join(home, 'Library', 'Application Support', APP);
  return path.posix.join(env.XDG_CONFIG_HOME || path.posix.join(home, '.config'), APP);
}

const SUPPORTED = new Set(['darwin', 'win32']);
const V10 = Buffer.from('v10');
const CBC_IV = Buffer.alloc(16, 0x20);

// key (Buffer) → { seal(text) → Buffer, open(buffer) → text }, in the desktop app's format on this platform.
function chromiumCipher(key, platform = process.platform) {
  if (platform === 'win32') {
    return {
      seal(text) {
        const nonce = crypto.randomBytes(12);
        const c = crypto.createCipheriv('aes-256-gcm', key, nonce);
        const body = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
        return Buffer.concat([V10, nonce, body, c.getAuthTag()]);
      },
      open(buf) {
        const b = Buffer.from(buf);
        if (b.length < 3 + 12 + 16 || !b.subarray(0, 3).equals(V10)) throw new Error('Not sealed by API Workbench');
        const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(3, 15), { authTagLength: 16 });
        d.setAuthTag(b.subarray(b.length - 16));
        return Buffer.concat([d.update(b.subarray(15, b.length - 16)), d.final()]).toString('utf8');
      },
    };
  }
  return {
    seal(text) {
      const c = crypto.createCipheriv('aes-128-cbc', key, CBC_IV);
      return Buffer.concat([V10, c.update(String(text), 'utf8'), c.final()]);
    },
    open(buf) {
      const b = Buffer.from(buf);
      if (b.length < 3 + 16 || !b.subarray(0, 3).equals(V10)) throw new Error('Not sealed by API Workbench');
      const d = crypto.createDecipheriv('aes-128-cbc', key, CBC_IV);
      return Buffer.concat([d.update(b.subarray(3)), d.final()]).toString('utf8');
    },
  };
}

const macKeyFromPassword = (password) => crypto.pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1');

// `security` arguments naming the Keychain item that holds the desktop app's key password.
const KEYCHAIN_ITEM = ['-s', `${APP} Safe Storage`, '-a', `${APP} Key`];

// Windows: the desktop app's key as Local State keeps it (base64, wrapped with DPAPI), or undefined.
function wrappedKey(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'Local State'), 'utf8'))?.os_crypt?.encrypted_key; } catch { return undefined; }
}

// The desktop app's key, from the operating system. → Buffer | null (not there). Throws when it is there but
// couldn't be read (the user said no to the Keychain prompt, no PowerShell …).
async function readDesktopKey(dir, platform = process.platform) {
  if (platform === 'darwin') {
    try {
      const { stdout } = await run('security', ['find-generic-password', '-w', ...KEYCHAIN_ITEM]);
      return macKeyFromPassword(stdout.replace(/\n$/, ''));
    } catch (err) {
      if (err.code === 44) return null; // errSecItemNotFound: the desktop app never made one
      throw new Error(`The Keychain didn't give VS Code the desktop app's key (${err.stderr?.trim() || err.message})`);
    }
  }
  if (platform === 'win32') {
    const wrapped = wrappedKey(dir);
    if (!wrapped) return null;
    const blob = Buffer.from(wrapped, 'base64');
    if (blob.subarray(0, 5).toString() !== 'DPAPI') throw new Error('The desktop app\'s key isn\'t one VS Code can read');
    const script = 'Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); '
      + "[Convert]::ToBase64String([System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser'))";
    const out = await runWithInput('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], blob.subarray(5).toString('base64'));
    const key = Buffer.from(out.trim(), 'base64');
    if (key.length !== 32) throw new Error('The desktop app\'s key isn\'t one VS Code can read');
    return key;
  }
  return null;
}

// What identifies the desktop app's key without reading it: on macOS the Keychain item's creation and
// modification dates (reading attributes asks no question), on Windows a digest of the wrapped key in Local
// State. A new key changes it. → string | null (no key, or it couldn't be read)
async function readKeyStamp(dir, platform = process.platform) {
  if (platform === 'darwin') {
    try {
      const { stdout } = await run('security', ['find-generic-password', ...KEYCHAIN_ITEM]);
      const dates = ['cdat', 'mdat'].map((a) => new RegExp(`"${a}"<timedate>=\\S+\\s+"([^"\\\\]+)`).exec(stdout)?.[1]);
      return dates.every(Boolean) ? `mac:${dates.join('/')}` : null;
    } catch { return null; }
  }
  if (platform === 'win32') {
    const wrapped = wrappedKey(dir);
    return wrapped ? `win:${crypto.createHash('sha256').update(String(wrapped)).digest('hex')}` : null;
  }
  return null;
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 120000 }, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stderr })) : resolve({ stdout, stderr })));
  });
}
function runWithInput(cmd, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true, timeout: 60000 });
    let out = '', errOut = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { errOut += d; });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(errOut.trim() || `${cmd} exited with ${code}`))));
    child.stdin.end(input);
  });
}

// Every value the desktop app sealed in dir: db.json, accounts.json and connections.json's { $secret }, and the proxy CA's
// "sealed:" key. → [Buffer]
function sealedValues(dir) {
  const out = [];
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      if (typeof v.$secret === 'string') out.push(Buffer.from(v.$secret, 'base64'));
      else Object.values(v).forEach(walk);
    }
  };
  for (const name of ['db.json', 'accounts.json', 'connections.json']) {
    try { walk(JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))); } catch { /* not there */ }
  }
  try {
    const caKey = fs.readFileSync(path.join(dir, 'proxy-ca', 'ca.key'), 'utf8');
    if (caKey.startsWith('sealed:')) out.push(Buffer.from(caKey.slice(7), 'base64'));
  } catch { /* not there */ }
  return out;
}

const opensAll = (cipher, values) => values.every((v) => { try { cipher.open(v); return true; } catch { return false; } });

// The kept key: { key (hex), stamp } as stored, or a plain hex key as kept before stamps (no stamp).
function parseCache(text) {
  if (/^[0-9a-f]+$/i.test(text || '')) return { key: text, stamp: null };
  try { const c = JSON.parse(text); return /^[0-9a-f]+$/i.test(c?.key || '') ? { key: c.key, stamp: c.stamp ?? null } : null; } catch { return null; }
}

// Where the extension keeps its data. setting: 'desktop' (share the desktop app's) | 'extension'.
// → { dir, shared: true, cipher } | { dir: ownDir, shared: false, reason? }
// onAsk(): called just before the OS is asked for the key (macOS then shows a Keychain prompt).
async function resolveDataFolder({ setting, ownDir, secrets, platform = process.platform, dir = desktopDataDir(platform),
  readKey = readDesktopKey, readStamp = readKeyStamp, onAsk = () => {} }) {
  const own = (reason) => ({ dir: ownDir, shared: false, reason });
  if (setting === 'extension') return own();
  if (!fs.existsSync(dir)) return own(`The desktop app's data folder (${dir}) wasn't found`);
  if (!SUPPORTED.has(platform)) return own('Sharing the desktop app\'s data works on macOS and Windows only');
  const values = sealedValues(dir);
  const stamp = await readStamp(dir, platform).catch(() => null);

  // The key VS Code kept from last time (one Keychain prompt in all, not one per start), if it is still the
  // desktop app's: its stamp matches, or, with no stamp to go by, it opens the secrets there. With neither (no
  // stamp and nothing sealed yet) nothing shows it's still the right key: the OS is asked again.
  const cached = parseCache(await Promise.resolve(secrets?.get(CACHE)).catch(() => null));
  if (cached) {
    const cipher = chromiumCipher(Buffer.from(cached.key, 'hex'), platform);
    const current = stamp && cached.stamp ? stamp === cached.stamp : values.length > 0;
    if (current && opensAll(cipher, values)) return { dir, shared: true, cipher };
  }

  let key;
  try { onAsk(); key = await readKey(dir, platform); } catch (err) { return own(err.message); }
  if (!key) return own('The desktop app has no encryption key yet: open it once, then reload this window');
  const cipher = chromiumCipher(key, platform);
  if (!opensAll(cipher, values)) return own('The desktop app\'s key doesn\'t open its saved secrets');
  try { await secrets?.store(CACHE, JSON.stringify({ key: key.toString('hex'), stamp })); } catch { /* asked again next time */ }
  return { dir, shared: true, cipher };
}

module.exports = { SUPPORTED, desktopDataDir, chromiumCipher, macKeyFromPassword, sealedValues, resolveDataFolder, CACHE };
