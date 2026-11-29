import fs from 'fs';
import path from 'path';
import { buildOpenApiSpec } from './openapi';

const outPath = path.resolve(__dirname, '..', 'docs', 'openapi-v1.json');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(buildOpenApiSpec(), null, 2) + '\n', 'utf8');
console.log(`Wrote ${outPath}`);
