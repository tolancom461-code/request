import assert from 'node:assert/strict';

// The purchasing brief is laid out as one chapter per printed page.
const groups = [
  [1, 5, 'الطلبات والمسؤوليات'],
  [6, 10, 'الفاتورة والتكلفة'],
  [11, 15, 'الذاكرة والربط'],
  [16, 19, 'التنبؤ والتصميم الفني'],
  [20, 24, 'التنفيذ والقبول'],
];
const widths = [
  [], [21,38,41], [20,43,37], [25,22,53], [22,40,38], [20,19,19,20,22],
  [23,77], [26,74], [33,35,32], [18,13,16,18,35], [24,76], [19,41,40],
  [8,28,64], [25,36,39], [25,35,40], [25,38,37], [22,47,31], [25,43,32],
  [24,76], [30,70], [22,46,32], [22,46,32], [7,39,54], [7,39,54], [47,53],
];
const two = n => String(n).padStart(2, '0');
const escape = s => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const inline = s => escape(s).replaceAll('&lt;br&gt;', '<br>')
  .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>').replace(/`(.*?)`/g, '<code dir="ltr">$1</code>');

function table(block, chapter) {
  const rows = block.split('\n').map(line => {
    assert(line.startsWith('|') && line.endsWith('|'), 'Invalid table in ' + chapter);
    const cells = line.slice(1, -1).split('|').map(v => v.trim());
    assert.equal(cells.length, widths[chapter].length, 'Check table column widths in ' + chapter);
    return cells;
  });
  assert(rows.length >= 3 && rows[1].every(c => /^:?-{3,}:?$/.test(c)), 'Invalid table header in ' + chapter);
  const cols = widths[chapter].map(w => `<col style="width:${w}%">`).join('');
  const row = (cells, tag) => '<tr>' + cells.map(c => `<${tag}>${inline(c)}</${tag}>`).join('') + '</tr>';
  return `<div class="wrap"><table><colgroup>${cols}</colgroup><thead>${row(rows[0], 'th')}</thead>` +
    `<tbody>${rows.slice(2).map(r => row(r, 'td')).join('')}</tbody></table></div>`;
}

function renderBlock(block, chapter) {
  if (block.startsWith('|')) return table(block, chapter);
  if (block.startsWith('### ')) return `<h3>${inline(block.slice(4))}</h3>`;
  if (block.startsWith('> ')) return `<aside>${inline(block.slice(2))}</aside>`;
  if (block.startsWith('- ')) {
    const lines = block.split('\n');
    assert(lines.every(line => line.startsWith('- ')), 'Malformed list in ' + chapter);
    return '<ul>' + lines.map(line => `<li>${inline(line.slice(2))}</li>`).join('') + '</ul>';
  }
  return `<p>${inline(block)}</p>`;
}

export function plan(source, template) {
  const [intro, ...sections] = source.trim().split('\n## ');
  assert.equal(sections.length, widths.length - 1, 'Update the chapters in plan.mjs');
  const parts = intro.split(/\n{2,}/);
  assert(parts.length === 8 && parts[0].startsWith('# ') && parts[4].startsWith('### ') &&
    parts[6].startsWith('### '), 'Update the cover in plan.mjs');
  const title = escape(parts[0].slice(2));
  const metadata = parts[1].split(' · ').map(escape);
  assert.equal(metadata.length, 4, 'Expected product, organization, version, date');
  const [product, org, version, date] = metadata;
  const chapters = sections.map((part, i) => {
    const [heading, ...rest] = part.split('\n');
    const n = i + 1, num = two(n);
    assert(heading.startsWith(num + ' '), 'Expected chapter ' + num);
    const detail = rest.join('\n').trim().split(/\n{2,}/).map(b => renderBlock(b, n)).join('');
    return { num, name: escape(heading.slice(3)), detail: detail.replace(/^<p>/, '<p class="intro">') };
  });
  const foot = i => `<footer><a href="#index">${i === 1 ? 'فهرس المتطلبات' : 'عودة إلى الفهرس'}</a><span>روم　·　المشتريات الذكية　　/　　${version}</span><b dir="ltr">${two(i)}　/　${sections.length + 2}</b></footer>`;
  const header = s => `<header><span><b dir="ltr">ROM</b> 　 ${product}</span><span>${s}</span></header>`;
  const links = (a, b, print) => chapters.slice(a - 1, b).map(({ num, name }) =>
    `<a href="#s${num}"><em>${num}</em>${name}${print ? '<small>' + two(+num + 2) + '</small>' : ''}</a>`).join('');
  const nav = groups.map(([a,b,name]) => `<h4>${name}</h4>${links(a,b,false)}`).join('');
  const index = groups.map(([a,b,name]) => `<div class="ig"><h3>${name}</h3>${links(a,b,true)}</div>`).join('');
  const rows = n => (chapters[n - 1].detail.match(/<td>/g) ?? []).length / widths[n].length;
  const cover = `<section class="page cover" id="top"><div class="body">
<div class="brand"><b>ROM</b> ${product}</div>
<div class="preface">${org}</div>
<h1>${title}</h1>
<p class="version">${version}　 /　 ${date}</p>
<p class="lead">${inline(parts[2])}</p>
<div class="key">${inline(parts[3])}</div>
<div class="steps"><a href="#s02"><b>${two(rows(2))}</b> أدوار تشغيلية</a><a href="#s12"><b>${rows(12)}</b> مجالًا للذاكرة</a><a href="#s20"><b>${rows(20)+rows(21)}</b> مراحل للتنفيذ</a><a href="#s22"><b>${rows(22)+rows(23)}</b> حالة قبول</a></div>
${renderBlock(parts[4])}${renderBlock(parts[5])}<a class="startlink" href="#s20">انتقل إلى مراحل التنفيذ ←</a>
</div>${foot(1)}</section>`;
  const toc = `<section class="page toc" id="index"><div class="body">${header(escape(parts[6].slice(4)))}<h2>فهرس المتطلبات</h2><p class="intro">${inline(parts[7])}</p><div class="index">${index}</div>
<aside>يعرض المرجع قرارات التشغيل المتفق عليها. التقنيات وتوزيع المراحل مقترحات للتنفيذ، وحالات القبول معايير تحقق مستقبلية.</aside></div>${foot(2)}</section>`;
  const articles = chapters.map(({num,name,detail}, i) => {
    const group = groups.find(([a,b]) => +num >= a && +num <= b)[2];
    return `<article class="page s${num}" id="s${num}"><div class="body">${header(group)}<h2><em>${num}</em>${name}</h2>${detail}</div>${foot(i + 3)}</article>`;
  }).join('');
  const body = cover + toc + '<div id="none" hidden>لم نجد فصولًا مطابقة. جرّب كلمة أخرى أو امسح البحث.</div>' + articles;
  return template.trimEnd().replace(/\{\{(title|nav|body)\}\}/g, (_, key) => ({title,nav,body})[key]);
}
