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

const scaffold = requireCommonJs(path.join(__dirname, '.config', 'jest.config.js'));

// d3-color >= 3.1.1 ships `main: dist/d3-color.mjs` (ESM only); the scaffolded
// transform regex `^.+\\.(t|j)sx?$` never matches `.mjs`, so jest evaluates the
// raw ESM file and any test importing `@grafana/data`/`@grafana/runtime` dies
// with "Unexpected token 'export'". Teach the same swc transformer `.mjs` too.
module.exports = {
  // Jest configuration provided by Grafana scaffolding
  ...scaffold,
  transform: {
    ...scaffold.transform,
    '^.+\\.(mjs)$': [
      require.resolve('@swc/jest', { paths: [__dirname] }),
      {
        sourceMaps: 'inline',
        jsc: {
          parser: { syntax: 'ecmascript' },
        },
      },
    ],
  },
};
