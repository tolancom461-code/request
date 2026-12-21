import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { dictionary } from './dictionary.mjs';
import { plan } from './plan.mjs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const document = 'Notes before\n<!-- schema:start -->\nold\n<!-- schema:end -->\nNotes after';
const schema = `model Store {
  id Int @id
  items Item[]
}
model Item {
  id Int @id
  storeId Int? @map("store_id")
  store Store? @relation(fields: [storeId], references: [id])
  @@index([storeId])
  @@map("items")
}`;

test('dictionary preserves notes, maps real columns and only counts stored relations', () => {
  const result = dictionary(document, schema, ['initial']);
  assert(result.document.startsWith('Notes before\n'));
  assert(result.document.endsWith('\nNotes after'));
  assert.match(result.document, /store_id/);
  assert.match(result.document, /@@index/);
  assert.match(result.counts, /2 models, 3 columns, 1 relations/);
  assert.equal(dictionary(result.document, schema, ['initial']).document, result.document);
});

test('a schema edit changes the dictionary without manual edits', () => {
  const before = dictionary(document, schema, []);
  const after = dictionary(document, schema.replace('store_id', 'branch_id'), []);
  assert.notEqual(before.document, after.document);
  assert(after.document.includes('branch_id'));
});

test('a missing or duplicated marker prevents regeneration', () => {
  assert.throws(() => dictionary('Notes', schema, []), /markers/);
  assert.throws(() => dictionary(document + document, schema, []), /markers/);
});

const source = read('../../docs/ROM_SMART_PURCHASING_AR.md');
const template = read('./plan.template.html');

test('HTML follows a source edit in place and escapes markup', () => {
  const edited = source.replace(/^## 05 .+$/m, '## 05 A < B');
  const result = plan(edited, template);
  assert(result.includes('id="s05"'));
  assert.equal(result.match(/A &lt; B/g)?.length, 3); // sidebar, print contents, heading
  assert(!result.includes('A < B'));
});

test('an out-of-order chapter or table with extra columns stops printing', () => {
  assert.throws(() => plan(source.replace('\n## 03 ', '\n## 09 '), template), /chapter/);
  assert.throws(() => plan(source.replace(/^\|/m, '| extra |'), template), /widths/);
});
