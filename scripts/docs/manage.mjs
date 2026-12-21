import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dictionary } from './dictionary.mjs';
import { plan } from './plan.mjs';
import { printPlan } from './print.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = name => readFileSync(resolve(root, name), 'utf8').replaceAll('\r\n', '\n');
const write = (name, value) => {
  const file = resolve(root, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, value);
};
const guide = 'docs/DATABASE_AR.md';
const brief = 'docs/ROM_SMART_PURCHASING_AR.md';
const htmlPath = 'outputs/ROM-Smart-Purchasing-AR.html';
const pdfPath = 'output/pdf/ROM-Smart-Purchasing-AR.pdf';
const record = 'scripts/docs/plan-build.json';
const digest = data => createHash('sha256').update(data).digest('hex');
const manifest = (html, pdf) => JSON.stringify({ html: digest(html), pdf: digest(pdf) }, null, 2) + '\n';

function checkLinks() {
  const files = ['AGENTS.md', 'docs/README.md', guide, brief, 'docs/ACCESS_AR.md',
    'docs/ARCHITECTURE_AR.md', 'docs/OPERATIONS_AR.md', 'docs/ROADMAP_AR.md',
    'docs/TESTS_AR.md', 'docs/CHANGELOG_AR.md'];
  const index = read('docs/README.md');
  let checked = 0;
  for (const name of files) {
    if (name.startsWith('docs/') && name !== 'docs/README.md') {
      assert(index.includes('](' + name.slice(5) + ')'), 'Missing index entry for ' + name);
    }
    const text = read(name).replace(/^```[^]*?^```/gm, '');
    for (const [, url] of text.matchAll(/\[[^\]\n]*\]\(([^)\n]+)\)/g)) {
      if (/^(https?:|mailto:)/i.test(url)) continue;
      const [path, anchor] = url.split('#');
      const file = path ? resolve(root, dirname(name), decodeURIComponent(path)) : resolve(root, name);
      const local = relative(root, file);
      assert(!local.startsWith('..' + sep) && local !== '..' && resolve(root, local) === file &&
        !/^(?:[a-z]:|[\\/])/i.test(path) && existsSync(file), `${name} -> ${url}`);
      if (anchor) {
        const content = read(local);
        const id = decodeURIComponent(anchor);
        const heading = [...content.matchAll(/^#+ (.+)$/gm)].some(([, h]) =>
          h.toLowerCase().replace(/[^\p{L}\p{M}\p{N} _-]/gu, '').replaceAll(' ', '-') === id);
        assert(heading || content.includes('id="' + id + '"'), `${name} -> ${url}`);
      }
      checked++;
    }
  }
  console.log(checked, 'local links checked across', files.length, 'files');
}

async function run(action) {
  assert(['check', 'dictionary', 'verify', 'build'].includes(action),
    'Usage: node scripts/docs/manage.mjs check|dictionary|verify|build');
  if (action === 'dictionary' || action === 'check') {
    const migrations = readdirSync(resolve(root, 'prisma/migrations'), { withFileTypes: true })
      .filter(d => d.isDirectory()).map(d => d.name).sort();
    const result = dictionary(read(guide), read('prisma/schema.prisma'), migrations);
    console.log(result.counts);
    if (action === 'dictionary') {
      if (result.document !== read(guide)) write(guide, result.document);
      return;
    }
    assert(result.document === read(guide), 'Refresh the dictionary with the dictionary command.');
    checkLinks();
  }
  const html = plan(read(brief), read('scripts/docs/plan.template.html'));
  if (action === 'check') {
    assert(html === read(htmlPath), 'HTML differs from Markdown or template. Run build.');
    const pdf = readFileSync(resolve(root, pdfPath));
    assert(read(record) === manifest(html, pdf), 'Unexpected HTML/PDF pair. Review changes and run build.');
    console.log('Markdown, HTML and PDF build record agree.');
    return;
  }
  const pdf = await printPlan(html);
  if (action === 'build') {
    write(htmlPath, html);
    write(pdfPath, pdf);
    write(record, manifest(html, pdf));
    console.log('Updated local HTML and PDF.');
  }
}

run(process.argv[2] ?? 'check').catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
