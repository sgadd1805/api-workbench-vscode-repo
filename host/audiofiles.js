'use strict';
// What Record Audio (host/recorder.js) and the text-as-sound commands (host/audiomessages.js) share: where
// their files go, and how their messages are worded.
const fs = require('fs');
const os = require('os');
const path = require('path');

// Whole seconds → m:ss
const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
const sentence = (text) => { const t = String(text).trim(); return /[.!?]$/.test(t) ? t : `${t}.`; };
const lastLine = (text) => String(text).trim().split(/\r?\n/).filter(Boolean).pop() || '';

// The label of the button that shows a file in the system's file manager.
const revealLabel = (platform) => ({ darwin: 'Reveal in Finder', win32: 'Reveal in File Explorer' }[platform] || 'Open Containing Folder');

// Where save dialogs start: the first workspace folder on disk, else the home folder.
const defaultFolder = (vscode) => vscode.workspace.workspaceFolders?.find((f) => f.uri.scheme === 'file')?.uri.fsPath || os.homedir();

// The file to write for a save dialog's answer: .wav is added to a name without an extension. The dialog asked
// about replacing the name as typed, so replacing the one with .wav is asked here. → path, or null (don't replace)
async function saveTarget(vscode, uri) {
  if (path.extname(uri.fsPath)) return uri.fsPath;
  const file = `${uri.fsPath}.wav`;
  if (!fs.existsSync(file)) return file;
  const REPLACE = 'Replace';
  const choice = await vscode.window.showWarningMessage(`${path.basename(file)} already exists. Replace it?`, { modal: true }, REPLACE);
  return choice === REPLACE ? file : null;
}

module.exports = { clock, sentence, lastLine, revealLabel, defaultFolder, saveTarget };
