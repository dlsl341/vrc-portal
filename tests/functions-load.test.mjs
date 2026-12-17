// Loads functions/index.js top to bottom with stand-ins for the Firebase / nodemailer packages, so start-up mistakes
// (e.g. using a constant before it is defined) fail here instead of at "Deploy to live" ("Functions codebase could not be analyzed").
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const STUBS = `const fn = () => (opts, h) => h || opts;
export const onRequest = fn(), onDocumentCreated = fn(), onDocumentUpdated = fn(), onDocumentWritten = fn(), onDocumentDeleted = fn(),
  onDocumentWrittenWithAuthContext = fn(), onDocumentCreatedWithAuthContext = fn(), onDocumentUpdatedWithAuthContext = fn(), onSchedule = fn(), onCall = fn();
const deep = new Proxy(function () {}, { get: (t, k) => k === 'then' ? undefined : deep, apply: () => deep, construct: () => deep });
export const initializeApp = () => deep, getFirestore = () => deep, getAuth = () => deep, getStorage = () => deep, FieldValue = deep, Timestamp = deep;
export default { createTransport: () => deep };
`;

test('server code loads without start-up errors', async () => {
  const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'functions'), dir = mkdtempSync(join(tmpdir(), 'fnload-'));
  writeFileSync(join(dir, 'stubs.mjs'), STUBS);
  for (const f of readdirSync(src).filter(f => f.endsWith('.js'))) {
    const code = readFileSync(join(src, f), 'utf8')
      .replace(/from '(firebase-functions\/[^']+|firebase-admin\/[^']+|nodemailer)'/g, "from './stubs.mjs'")
      .replace(/from '\.\/([\w-]+)\.js'/g, "from './$1.mjs'");
    writeFileSync(join(dir, f.replace(/\.js$/, '.mjs')), code);
  }
  const m = await import(pathToFileURL(join(dir, 'index.mjs')).href);
  assert.ok(Object.keys(m).length > 20, 'exports the server functions');
  for (const k of ['logBookings', 'logSessions', 'c2', 'c2Catchup']) assert.ok(k in m, k + ' is exported');
});
