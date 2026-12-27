const fs = require('fs');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..');
const source = path.join(projectRoot, 'node_modules', 'pdfjs-dist');
const destination = path.join(projectRoot, 'public', 'lib', 'pdfjs');

if (!fs.existsSync(source)) {
  console.error('[PDF.js] Package was not found:', source);
  process.exit(1);
}

fs.mkdirSync(destination, { recursive: true });

// The legacy build supports older phone browsers.
for (const file of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
  fs.copyFileSync(path.join(source, 'legacy', 'build', file), path.join(destination, file));
}
for (const folder of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  const from = path.join(source, folder);
  if (fs.existsSync(from)) {
    fs.cpSync(from, path.join(destination, folder), { recursive: true, force: true });
  }
}

console.log('[PDF.js] Static assets copied to', destination);
