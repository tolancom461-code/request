import assert from 'node:assert/strict';

// Prisma in this repository uses single-line declarations. Fail on unknown
// syntax so a new field or relation cannot silently disappear from the guide.
export function dictionary(document, schema, migrations) {
  const blocks = [...schema.matchAll(/^(model|enum) (\w+) \{\n([\s\S]*?)^\}/gm)];
  assert(blocks.length && blocks.length === (schema.match(/^\s*(?:model|enum)\s+/gm) ?? []).length,
    'Unexpected Prisma layout. Review the dictionary generator.');
  const lines = text => text.split('\n').map(s => s.trim()).filter(s => s && !s.startsWith('//'));
  const models = blocks.filter(b => b[1] === 'model');
  const enums = blocks.filter(b => b[1] === 'enum');
  const tables = new Map(models.map(([, , name, text]) =>
    [name, text.match(/@@map\("([^"]+)"\)/)?.[1] ?? name]));
  const types = new Set(['String', 'Int', 'Float', 'BigInt', 'Decimal', 'Boolean', 'DateTime',
    'Bytes', 'Json', ...enums.map(b => b[2])]);
  const code = s => '`' + s.replaceAll('|', '\\|') + '`';
  const entries = [];
  let fields = 0, relations = 0;
  for (const [, , model, text] of models) {
    const rows = [], refs = [], keys = [];
    for (const line of lines(text)) {
      if (line.startsWith('@@map(')) continue;
      if (line.startsWith('@@')) {
        keys.push(code(line));
        continue;
      }
      const field = line.match(/^(\w+)\s+(\w+)(\?|\[\])?(?:\s+(.*))?$/);
      assert(field, 'Unexpected field in ' + model + ' / ' + line);
      const [, name, type, suffix = '', attrs = ''] = field;
      if (tables.has(type)) {
        if (/\bfields\s*:/.test(attrs)) {
          refs.push('- ' + code(name) + ' ← ' + code(tables.get(type)) + ' · ' + code(attrs));
          relations++;
        }
        continue;
      }
      assert(types.has(type), 'Unknown type ' + type);
      const column = attrs.match(/@map\("([^"]+)"\)/)?.[1] ?? name;
      const options = attrs.replace(/@map\("[^"]+"\)\s*/, '').trim();
      rows.push('| ' + [code(column), code(name), code(type + suffix), options ? code(options) : '—'].join(' | ') + ' |');
      fields++;
    }
    assert(rows.length, model + ' has no fields');
    entries.push('### ' + tables.get(model) + ' · ' + model + '\n\n' +
      '| العمود | الحقل | النوع | الخصائص |\n| --- | --- | --- | --- |\n' + rows.join('\n') +
      (keys.length ? '\n\n' + keys.join(' · ') : '') +
      (refs.length ? '\n\n' + refs.join('\n') : ''));
  }
  const counts = `${models.length} models, ${fields} columns, ${relations} relations, ${enums.length} enums, ${migrations.length} migrations`;
  const content = [
    '## تفصيل المخطط',
    `${models.length} جدولًا · ${fields} عمودًا · ${relations} علاقة · ${enums.length} مجموعات قيم · ${migrations.length} ترحيلًا في المشروع`,
    '### ملفات الترحيل',
    migrations.map(m => `- [${m}](../prisma/migrations/${m}/migration.sql)`).join('\n'),
    '### القيم المتاحة',
    enums.map(([, , name, text]) => '- ' + code(name) + ' ← ' + lines(text).map(code).join('، ')).join('\n'),
    ...entries,
  ].join('\n\n');
  const start = '<!-- schema:start -->', end = '<!-- schema:end -->';
  assert(document.split(start).length === 2 && document.split(end).length === 2 &&
    document.indexOf(start) < document.indexOf(end), 'Check schema markers in DATABASE_AR.md');
  return { counts, document: document.slice(0, document.indexOf(start) + start.length) +
    '\n' + content + '\n' + document.slice(document.indexOf(end)) };
}
