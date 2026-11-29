// force timezone to UTC to allow tests to work regardless of local timezone
// generally used by snapshots, but can affect specific tests
process.env.TZ = 'UTC';

// The package is `"type": "module"` (the webpack TypeScript config needs it),
// but the scaffolded `.config/jest.config.js` is CommonJS. Compile it as
// CommonJS here instead of editing the scaffold; `.config/jest/package.json`
// marks its helpers as CommonJS too.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

function requireCommonJs(file) {
  const m = new Module(file, module);
  m.filename = file;
  m.paths = Module._nodeModulePaths(path.dirname(file));
  m._compile(fs.readFileSync(file, 'utf8'), file);
  return m.exports;
}

module.exports = {
  // Jest configuration provided by Grafana scaffolding
  ...requireCommonJs(path.join(__dirname, '.config', 'jest.config.js')),
};
