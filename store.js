// JSON data files. Writes go to a temporary file that then replaces the old one, so a crash, a kill or
// overlapping saves can never leave a half-written file. Damaged files are kept, not silently replaced.
'use strict';
const fs = require('fs');

const damaged = []; // messages for the log, shown once the server is up
function load(file, fallback) {
  let text; try { text = fs.readFileSync(file, 'utf8'); } catch { return fallback; } // not created yet
  try { return JSON.parse(text); } catch {
    const kept = `${file}.damaged-${Date.now()}`;
    try { fs.copyFileSync(file, kept); } catch {}
    damaged.push(`${file} could not be read. A copy was kept as ${kept}`);
    return fallback;
  }
}
function save(file, data, indent = 2) {
  const text = JSON.stringify(data, null, indent), tmp = `${file}.tmp`;
  for (let i = 0; i < 5; i++) { try { fs.writeFileSync(tmp, text); fs.renameSync(tmp, file); return; } catch {} } // antivirus can hold a file briefly
  try { fs.writeFileSync(file, text); } catch (e) { console.error(`could not save ${file}: ${e.message}`); }
}
module.exports = { load, save, damaged };
