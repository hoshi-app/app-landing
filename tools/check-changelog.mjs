/**
 * check-changelog.mjs — проверка формата новости без сборки сайта.
 *
 * Запуск: `npm test` (node tools/check-changelog.mjs). Тесты идут по одному
 * файлу-источнику: parseEntry — чистая функция, диск нужен только картинкам,
 * поэтому фикстуры берут реальные файлы из site/public.
 */
import assert from 'node:assert/strict';
import { parseEntry } from './changelog.mjs';
import { imageSize } from './image-size.mjs';

let fails = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    fails += 1;
    console.error(`FAIL ${name}\n     ${error.message.split('\n')[0]}`);
  }
}

/** Минимальная шапка; fields добавляются после Лида, тело — после закрывающих «---». */
const md = ({ fields = [], body = '' } = {}) =>
  ['---', 'title: Тест', 'date: 2026-11-17', 'tag: Обновление', 'summary: Лид', ...fields, '---', body].join('\n');

/** Ожидаем падение сборки с конкретным текстом. */
async function rejects(name, source, pattern) {
  await test(name, async () => {
    await assert.rejects(() => parseEntry(source, 'test.md'), pattern);
  });
}

/* ------------------------------------------------------------ минимальная */

await test('минимальная статья: только шапка, без тела', async () => {
  const entry = await parseEntry(md(), 'minimal.md');
  assert.equal(entry.slug, 'minimal');
  assert.equal(entry.html, '');
  assert.equal(entry.md, '');
  assert.equal(entry.img, null);
  assert.equal(entry.button, null);
  assert.equal(entry.platform, null);
  assert.equal(entry.actual, true);
  assert.equal('blocks' in entry, false);
  assert.equal('close' in entry, false);
  assert.equal('note' in entry, false);
});

/* --------------------------------------------------------------- кнопка */

await test('button: https-ссылка', async () => {
  const entry = await parseEntry(
    md({ fields: ['button: Что нового | https://hoshi.tv/faq/changelog/'] }),
    'button.md',
  );
  assert.deepEqual(entry.button, {
    name: 'Что нового',
    url: 'https://hoshi.tv/faq/changelog/',
  });
});

await test('button: раздел приложения', async () => {
  const entry = await parseEntry(
    md({ fields: ['button: Мой список | app:/watchlist'] }),
    'button.md',
  );
  assert.deepEqual(entry.button, { name: 'Мой список', url: 'app:/watchlist' });
});

await test('button: без кнопки — null', async () => {
  assert.equal((await parseEntry(md(), 'none.md')).button, null);
});

await rejects('button без разделителя', md({ fields: ['button: Просто текст'] }), /ожидалось/);
await rejects('button с двумя разделителями', md({ fields: ['button: A | https://hoshi.tv | B'] }), /ожидалось/);
await rejects('button с пустым именем', md({ fields: ['button:  | https://hoshi.tv'] }), /пустое имя/);
await rejects(
  'button с длинным именем',
  md({ fields: [`button: ${'я'.repeat(49)} | https://hoshi.tv`] }),
  /длиннее 48/,
);
await rejects('button http', md({ fields: ['button: Открыть | http://hoshi.tv'] }), /https:\/\//);
await rejects('button с неизвестным app-путём', md({ fields: ['button: Открыть | app:/nope'] }), /неизвестный раздел/);
await rejects('button с внешней схемой', md({ fields: ['button: Открыть | javascript:alert(1)'] }), /адрес — https/);
await rejects('две кнопки', md({ fields: ['button: A | https://hoshi.tv', 'button: B | https://hoshi.tv'] }), /дважды/);

/* ------------------------------------------------------------- платформа */

await test('platform: ios', async () => {
  assert.equal((await parseEntry(md({ fields: ['platform: ios'] }), 'p.md')).platform, 'ios');
});

await test('platform: android', async () => {
  assert.equal((await parseEntry(md({ fields: ['platform: android'] }), 'p.md')).platform, 'android');
});

await test('platform: без поля — обе', async () => {
  assert.equal((await parseEntry(md(), 'p.md')).platform, null);
});

await rejects('platform: два значения', md({ fields: ['platform: ios, android'] }), /ios или android/);
await rejects('platform: опечатка', md({ fields: ['platform: iOS'] }), /ios или android/);
await rejects('platform: пусто', md({ fields: ['platform:'] }), /ios или android/);

/* -------------------------------------------------------------- actual */

await test('actual: true и false', async () => {
  assert.equal((await parseEntry(md({ fields: ['actual: false'] }), 'a.md')).actual, false);
  assert.equal((await parseEntry(md({ fields: ['actual: true'] }), 'a.md')).actual, true);
});

await rejects('actual: мусор', md({ fields: ['actual: 1'] }), /actual/);

/* ------------------------------------------------------------ тело: HTML */

await test('тело: HTML для сайта и markdown для приложения', async () => {
  const entry = await parseEntry(
    md({
      body: [
        'Абзац с **жирным** и *курсивом*, `кодом`, ~~зачёркнутым~~ и [ссылкой](https://hoshi.tv/x).',
        '',
        '## Заголовок',
        '',
        '### Подзаголовок',
        '',
        '- пункт один',
        '- пункт **два**',
        '',
        '1. раз',
        '2. два',
        '',
        '> цитата',
        '',
        '---',
        '',
        '![фото](posters/52991.webp)',
      ].join('\n'),
    }),
    'body.md',
  );

  for (const tag of ['<strong>', '<em>', '<code>', '<del>', '<a href="https://hoshi.tv/x"', '<h2>', '<h3>', '<ul>', '<ol>', '<blockquote>', '<hr>', '<img ']) {
    assert.ok(entry.html.includes(tag), `в HTML нет ${tag}`);
  }
  assert.ok(entry.html.includes('target="_blank" rel="noopener noreferrer"'), 'ссылка открывается в новой вкладке');
  assert.ok(entry.html.includes('src="../../posters/52991.webp"'), 'картинка тела идёт от корня сайта');
  assert.ok(entry.html.includes('width="240" height="339"'), 'у картинки тела есть размеры');
  assert.ok(entry.html.includes('alt="фото"'), 'у картинки тела есть alt');

  assert.ok(entry.md.includes('![фото](https://hoshi.tv/posters/52991.webp)'), 'в md абсолютный URL картинки');
  assert.ok(!entry.md.includes('](posters/52991.webp)'), 'относительного URL картинки в md нет');
  assert.ok(entry.md.includes('[ссылкой](https://hoshi.tv/x)'), 'https-ссылка остаётся как есть');
  assert.equal('blocks' in entry, false);
});

await test('тело: свой домен в абсолютных URL', async () => {
  const entry = await parseEntry(md({ body: '![фото](posters/52991.webp)' }), 'site.md', {
    site: 'https://example.com/',
  });
  assert.ok(entry.md.includes('https://example.com/posters/52991.webp'));
});

await test('тело: экранирование \\*', async () => {
  const entry = await parseEntry(md({ body: 'Звёздочка \\* не курсив.' }), 'escape.md');
  assert.ok(entry.md.includes('Звёздочка \\* не курсив.'));
  assert.ok(entry.html.includes('Звёздочка * не курсив.'));
});

await rejects('тело: H1', md({ body: '# Заголовок' }), /только ## или ###/);
await rejects('тело: H4', md({ body: '#### Заголовок' }), /только ## или ###/);
await rejects('тело: таблица', md({ body: '| a | b |\n|---|---|\n| 1 | 2 |' }), /table/);
await rejects('тело: сырой HTML', md({ body: '<div>привет</div>' }), /html/);
await rejects('тело: блок кода', md({ body: '```\ncode\n```' }), /code/);
await rejects('тело: картинка внутри текста', md({ body: 'Текст ![фото](posters/52991.webp) рядом' }), /отдельным абзацем/);
await rejects('тело: картинка без alt', md({ body: '![](posters/52991.webp)' }), /alt/);
await rejects('тело: картинка с title', md({ body: '![фото](posters/52991.webp "заголовок")' }), /title/);
await rejects('тело: вложенный список', md({ body: '- пункт\n  - вложенный' }), /вложенные списки/);
await rejects('тело: чекбокс', md({ body: '- [ ] пункт' }), /чекбоксы/);
await rejects('тело: два абзаца в пункте', md({ body: '- пункт\n\n  второй абзац' }), /один абзац/);
await rejects('тело: цитата из двух абзацев', md({ body: '> один\n>\n> два' }), /один абзац/);
await rejects('тело: http-ссылка', md({ body: '[ссылка](http://hoshi.tv)' }), /только https/);
await rejects('тело: картинки нет в site/public', md({ body: '![фото](nope.png)' }), /нет файла/);
await rejects('тело: не картинка', md({ body: '![фото](robots.txt)' }), /svg, png, jpg, webp и gif/);

/* ------------------------------------------------------------- картинки */

await test('img: герой с размерами и alt для сайта', async () => {
  const entry = await parseEntry(
    md({ fields: ['img: changelog/splash-update.svg', 'img-alt: Сплэш'] }),
    'hero.md',
  );
  assert.deepEqual(entry.img, {
    src: 'changelog/splash-update.svg',
    width: 1024,
    height: 1024,
    alt: 'Сплэш',
  });
});

await rejects('img без alt', md({ fields: ['img: changelog/splash-update.svg'] }), /img-alt/);
await rejects('img-alt без img', md({ fields: ['img-alt: Сплэш'] }), /без «img»/);

/* ---------------------------------------------------------------- шапка */

await rejects('неизвестное поле', md({ fields: ['cta-label: Старое'] }), /неизвестное поле/);
await rejects('удалённое поле close', md({ fields: ['close: false'] }), /неизвестное поле/);
await rejects('удалённое поле note', md({ fields: ['note: подпись'] }), /неизвестное поле/);
await rejects('удалённое поле app-version', md({ fields: ['app-version: 1.2.9+'] }), /неизвестное поле/);
await rejects('удалённое поле buttons', md({ fields: ['buttons: кнопки'] }), /неизвестное поле/);
await rejects('дубль поля', md({ fields: ['tag: Второй'] }), /задано дважды/);
await rejects('нет обязательного поля', ['---', 'title: Т', '---', ''].join('\n'), /обязательного поля/);
await rejects('кривая дата', ['---', 'title: Т', 'date: 2026-13-40', 'tag: Н', 'summary: Л', '---', ''].join('\n'), /date/);
await rejects('нет front-matter', 'просто текст', /front-matter/);

/* ------------------------------------------------------------- image-size */

await test('image-size: GIF (анимированный заголовок)', () => {
  const gif = Buffer.alloc(10);
  gif.write('GIF89a', 0, 'ascii');
  gif.writeUInt16LE(320, 6);
  gif.writeUInt16LE(240, 8);
  assert.deepEqual(imageSize(gif, 'x.gif'), { width: 320, height: 240 });
  assert.equal(imageSize(Buffer.alloc(4), 'x.gif'), null);
});

if (fails) {
  console.error(`\ncheck-changelog: провалено ${fails}`);
  process.exitCode = 1;
} else {
  console.log('\ncheck-changelog: всё в порядке');
}
