/**
 * changelog.mjs — единственное место, где новости читаются с диска.
 *
 *   site/src/data/changelog/<slug>.md   один файл — одна новость
 *   tools/changelog.mjs                 парсер и сборка данных из этих файлов
 *
 * Файл начинается с front-matter (плоский YAML: «ключ: значение»), дальше —
 * необязательный markdown. Из одного файла получаются страница на сайте
 * (html) и запись для приложения в splash.json (markdown с абсолютными URL).
 *
 * Парсер markdown здесь один на всю систему: marked на сборке. Сайт получает
 * готовый HTML, приложение — исходный markdown и разбирает его тем же marked.
 * Так сайт и сплэш не могут разойтись в поддерживаемом форматировании.
 *
 * Правила намеренно строгие: неизвестное поле, дубликат, кривая дата, ссылка
 * или неподдерживаемая разметка роняют сборку. Опечатка в новости не должна
 * тихо превращаться в пустой сплэш.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Marked } from 'marked';
import { imageSize } from './image-size.mjs';
import {
  CHANGELOG_DIR,
  LIST_PAGE,
  changelogForPath,
  changelogHref,
  dateLabel,
} from '../site/src/data/changelog-config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Каталог с новостями: один .md — одна запись. */
export const MD_DIR = path.join(ROOT, 'site/src/data/changelog');

/** Статика сайта: картинки новостей подключаются путём от её корня. */
const PUBLIC_DIR = path.join(ROOT, 'site/public');

/** Абсолютные URL в markdown: по умолчанию продовый домен. */
const DEFAULT_SITE = 'https://hoshi.tv';

/* Общие правила отдаём наружу: сборка и проверки импортируют их отсюда. */
export { CHANGELOG_DIR, LIST_PAGE, changelogForPath, changelogHref, dateLabel };

/** Поля front-matter. Неизвестное поле — ошибка: опечатка не должна проходить молча. */
const KEYS = new Set([
  'title',
  'date',
  'tag',
  'summary',
  'img',
  'img-alt',
  'button',
  'platform',
  'actual',
]);

const REQUIRED = ['title', 'date', 'tag', 'summary'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SLUG_RE = /^[a-z0-9-]+$/;
const HTTPS_RE = /^https:\/\//;
const IMAGE_PATH_RE = /^[a-z0-9][a-z0-9._/-]*$/i;
const IMAGE_EXT_RE = /\.(svg|png|jpe?g|webp|gif)$/i;
const APP_PREFIX = 'app:/';
const MAX_BUTTON_NAME = 48;

/* Пути, которые приложение умеет открывать (см. linking в App.tsx). Список
   продублирован только для валидации: сама навигация в приложении идёт по
   тому же конфигу, отдельной таблицы путей у него нет. */
const APP_PATHS = [
  /^release\/\d+$/,
  /^watch\/\d+(?:\/\d+)?$/,
  /^character\/\d+$/,
  /^person\/\d+$/,
  /^search(?:\/[^/\s]+)?$/,
  /^(?:watchlist|profile|settings|downloads)$/,
];

const fail = (file, message) => {
  throw new Error(`changelog: ${file}: ${message}`);
};

/** Разрезает файл на front-matter и тело. Тело необязательно: хватает шапки. */
function parseFrontMatter(source, file) {
  const text = source.replace(/\r\n?/g, '\n');
  if (!text.startsWith('---\n')) fail(file, 'первая строка должна быть «---» (front-matter)');

  const close = text.indexOf('\n---\n', 4);
  if (close < 0) fail(file, 'front-matter не закрыт строкой «---»');

  const head = text.slice(4, close);
  const body = text.slice(close + 5).trim();

  const data = {};
  for (const [index, line] of head.split('\n').entries()) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const match = trimmed.match(/^([a-z][a-z0-9-]*):(.*)$/);
    if (!match) fail(file, `строка ${index + 2}: ожидалось «ключ: значение»`);

    const [, key, raw] = match;
    if (!KEYS.has(key)) fail(file, `неизвестное поле «${key}» — опечатка?`);
    if (key in data) fail(file, `поле «${key}» задано дважды`);
    data[key] = raw.trim().replace(/^"(.*)"$/s, '$1');
  }

  return { data, body };
}

/* -------------------------------------------------------------- страница */

const escHtml = (text) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Картинка новости: путь от корня site/public; размеры читаются из файла. */
async function readImage(src, file) {
  if (!IMAGE_PATH_RE.test(src) || src.includes('..') || src.startsWith('/')) {
    fail(file, `картинка «${src}» — путь от корня site/public, без «..» и схемы`);
  }
  if (!IMAGE_EXT_RE.test(src)) {
    fail(file, `картинка «${src}»: поддерживаются svg, png, jpg, webp и gif`);
  }

  let buffer;
  try {
    buffer = await fs.readFile(path.join(PUBLIC_DIR, src));
  } catch {
    fail(file, `нет файла site/public/${src}`);
  }
  const size = imageSize(buffer, src);
  if (!size) fail(file, `не читаются размеры site/public/${src}`);

  return { src, width: size.width, height: size.height };
}

/** Картинка-герой: путь и alt — только вместе (alt нужен сайту, в API не едет). */
async function heroImage(data, file) {
  const src = data.img;
  const alt = data['img-alt'];

  if (!src) {
    if (alt !== undefined) fail(file, '«img-alt» задан без «img»');
    return null;
  }
  if (!alt) fail(file, '«img-alt» обязателен вместе с «img»');
  return { ...(await readImage(src, file)), alt };
}

/* --------------------------------------------------------------- блоки */

/** Инлайн-токены: проверяем только то, что сайт и приложение умеют рисовать. */
function checkInline(tokens, file) {
  for (const token of tokens) {
    switch (token.type) {
      case 'text':
        if (token.tokens?.length) checkInline(token.tokens, file);
        break;
      case 'escape':
      case 'codespan':
        break;
      case 'strong':
      case 'em':
      case 'del':
        checkInline(token.tokens, file);
        break;
      case 'link':
        if (!HTTPS_RE.test(String(token.href))) {
          fail(file, `ссылка «${token.raw}» — только https://`);
        }
        checkInline(token.tokens, file);
        break;
      case 'br':
        fail(file, 'перенос строки внутри абзаца — разделите текст на два абзаца');
        break;
      case 'image':
        fail(file, `картинка «${token.raw}» — только отдельным абзацем, без текста рядом`);
        break;
      case 'html':
        fail(file, `HTML «${token.raw.slice(0, 40)}» — в новости нельзя`);
        break;
      default:
        fail(file, `«${token.type}» во вложенной разметке — не поддерживается`);
    }
  }
}

/** Параграф, состоящий только из картинки: аттрибуты и alt. */
function onlyImage(token) {
  const parts = token.tokens.filter((item) => item.type !== 'space');
  return parts.length === 1 && parts[0].type === 'image' ? parts[0] : null;
}

const BLOCK_HINT = 'поддерживаются абзацы, ##/###, списки, цитата, --- и картинки';

/** Проверяет тело и возвращает картинки, которые надо прочитать с диска. */
function checkBlocks(tokens, file) {
  const images = [];
  for (const token of tokens) {
    switch (token.type) {
      case 'space':
        break;
      case 'hr':
        break;
      case 'heading':
        if (token.depth !== 2 && token.depth !== 3) {
          fail(file, `заголовок «${token.raw.slice(0, 40)}» — только ## или ###`);
        }
        checkInline(token.tokens, file);
        break;
      case 'paragraph': {
        const image = onlyImage(token);
        if (image) {
          if (image.title) fail(file, 'у картинки не может быть title');
          const alt = (image.text ?? '').trim();
          if (!alt) fail(file, 'у картинки тела должен быть alt: ![alt](path)');
          images.push(image);
          break;
        }
        checkInline(token.tokens, file);
        break;
      }
      case 'list': {
        for (const item of token.items) {
          if (item.task) fail(file, 'чекбоксы в списке — в новости нельзя');
          if (item.tokens.some((child) => child.type === 'list')) {
            fail(file, 'вложенные списки не поддерживаются — сделайте отдельный список');
          }
          const parts = item.tokens.filter((child) => child.type !== 'space');
          if (parts.length > 1) {
            fail(file, 'пункт списка — один абзац; для двух абзацев сделайте отдельный список');
          }
          const child = parts[0];
          if (!child) continue;
          if (child.type === 'paragraph' || child.type === 'text') {
            checkInline(child.tokens ?? [child], file);
          } else {
            fail(file, `«${child.type}» внутри пункта списка — не поддерживается`);
          }
        }
        break;
      }
      case 'blockquote': {
        const parts = token.tokens.filter((item) => item.type !== 'space');
        if (parts.length !== 1 || parts[0].type !== 'paragraph') {
          fail(file, 'цитата — один абзац; несколько абзацев оформите отдельными цитатами');
        }
        checkInline(parts[0].tokens, file);
        break;
      }
      default:
        fail(file, `«${token.type}» в тексте — ${BLOCK_HINT}`);
    }
  }
  return images;
}

/** HTML тела: marked + свои image/link. Размеры картинок уже известны. */
function renderHtml(tokens, imageMap, file) {
  const md = new Marked({ gfm: true, breaks: false });
  md.use({
    renderer: {
      image(token) {
        const image = imageMap.get(token.href);
        if (!image) fail(file, `картинка «${token.href}» не разобрана`);
        return (
          `<img src="../../${escHtml(image.src)}" width="${image.width}" height="${image.height}"` +
          ` alt="${escHtml(image.alt)}" loading="lazy" decoding="async">`
        );
      },
      link(token) {
        const inner = this.parser.parseInline(token.tokens);
        return `<a href="${escHtml(token.href)}" target="_blank" rel="noopener noreferrer">${inner}</a>`;
      },
    },
  });
  return md.parser(tokens);
}

/** Страховка: в HTML не должно появиться ничего, чего не умеет приложение. */
const HTML_TAGS = new Set([
  'p', 'h2', 'h3', 'ul', 'ol', 'li', 'blockquote', 'hr', 'strong', 'em', 'code', 'del', 'a', 'img',
]);
function checkHtml(html, file) {
  for (const match of html.matchAll(/<\/?([a-z][a-z0-9]*)/gi)) {
    const tag = match[1].toLowerCase();
    if (!HTML_TAGS.has(tag)) fail(file, `тег <${tag}> в тексте — ${BLOCK_HINT}`);
  }
}

/**
 * Тот же markdown, но с абсолютными URL картинок: приложение не должно
 * склеивать адреса с базой сайта. Ссылки и так только https.
 */
function absoluteMarkdown(body, images, imageMap, site, file) {
  let md = body;
  for (const image of images) {
    const data = imageMap.get(image.href);
    if (!data) fail(file, `картинка «${image.href}» не разобрана`);
    const target = `(${image.href})`;
    if (!image.raw.includes(target)) {
      fail(file, `картинка «${image.href}» — путь записывается как ![…](path)`);
    }
    md = md.replace(image.raw, image.raw.replace(target, `(${site}/${data.src})`));
  }
  return md;
}

/* ------------------------------------------------------------ front-matter */

/**
 * Кнопка действия: одна строка «Имя | адрес». Адрес — https-ссылка или
 * `app:/…` (раздел приложения). В JSON это { name, url }, scheme решает,
 * открывать браузер или экран приложения.
 */
function button(data, file) {
  const raw = data.button;
  if (raw === undefined) return null;

  const parts = raw.split('|');
  if (parts.length !== 2) fail(file, 'button: ожидалось «Имя | https://…» или «Имя | app:/…»');

  const name = parts[0].trim();
  const value = parts[1].trim();
  if (!name) fail(file, 'button: пустое имя');
  if (name.length > MAX_BUTTON_NAME) {
    fail(file, `button: имя длиннее ${MAX_BUTTON_NAME} символов`);
  }

  if (HTTPS_RE.test(value)) return { name, url: value };

  if (value.startsWith(APP_PREFIX)) {
    const appPath = value.slice(APP_PREFIX.length).replace(/^\/+/, '');
    if (!APP_PATHS.some((re) => re.test(appPath))) {
      fail(file, `button: «${appPath}» — неизвестный раздел приложения`);
    }
    return { name, url: `app:/${appPath}` };
  }

  fail(file, `button: адрес — https://… или app:/…, получено «${value}»`);
}

/** Платформа: ios или android; без поля — обе. */
function platform(data, file) {
  const raw = data.platform;
  if (raw === undefined) return null;
  const value = raw.trim();
  if (value !== 'ios' && value !== 'android') {
    fail(file, 'platform: ios или android; для обеих платформ поле не пишите');
  }
  return value;
}

/** actual по умолчанию true: каждая новость достойна сплэша, пока её не сняли. */
function actual(data, file) {
  const value = data.actual;
  if (value === undefined) return true;
  if (value === 'true') return true;
  if (value === 'false') return false;
  fail(file, '«actual» — true или false');
}

function isoDate(value, file) {
  if (!DATE_RE.test(value)) fail(file, 'date — YYYY-MM-DD');
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    fail(file, `date: ${value} — несуществующая дата`);
  }
  return value;
}

/* ---------------------------------------------------------------- запись */

/** Один файл → одна запись. slug берётся из имени файла, отдельного поля нет. */
export async function parseEntry(source, filename, options = {}) {
  const slug = path.basename(filename, '.md');
  if (!SLUG_RE.test(slug)) {
    fail(filename, `имя файла — это slug: только латиница, цифры и дефис (${slug})`);
  }

  const site = String(options.site ?? DEFAULT_SITE).replace(/\/+$/, '');
  const { data, body } = parseFrontMatter(source, filename);
  for (const key of REQUIRED) {
    if (!data[key]) fail(filename, `нет обязательного поля «${key}»`);
  }

  let html = '';
  let md = '';
  if (body) {
    const parser = new Marked({ gfm: true, breaks: false });
    const tokens = parser.lexer(body);
    const images = checkBlocks(tokens, filename);

    const imageMap = new Map();
    for (const image of images) {
      if (imageMap.has(image.href)) continue;
      imageMap.set(image.href, {
        ...(await readImage(image.href, filename)),
        alt: (image.text ?? '').trim(),
      });
    }

    /* HTML — сайту, markdown — приложению. Оба из одного набора токенов. */
    html = renderHtml(tokens, imageMap, filename);
    checkHtml(html, filename);
    md = absoluteMarkdown(body, images, imageMap, site, filename);
  }

  return {
    slug,
    source: filename,
    date: isoDate(data.date, filename),
    tag: data.tag,
    title: data.title,
    summary: data.summary,
    /* HTML собирается заранее: браузеру не нужен markdown-парсер, а сервер и
       клиент получают одну и ту же строку — гидратация не расходится. */
    html,
    /* Markdown для приложения: картинки уже с абсолютными URL. */
    md,
    img: await heroImage(data, filename),
    button: button(data, filename),
    platform: platform(data, filename),
    actual: actual(data, filename),
  };
}

/**
 * Читает каталог новостей. Возвращает записи от новых к старым и пути файлов
 * (по ним Vite watches за изменениями).
 */
export async function loadChangelog(options = {}) {
  let names;
  try {
    names = await fs.readdir(MD_DIR);
  } catch {
    throw new Error(`changelog: нет каталога ${path.relative(ROOT, MD_DIR)}`);
  }

  const files = names.filter((name) => name.endsWith('.md')).sort();
  if (!files.length) throw new Error(`changelog: в ${path.relative(ROOT, MD_DIR)} нет ни одного .md`);

  const entries = [];
  const seen = new Set();
  for (const name of files) {
    const entry = await parseEntry(
      await fs.readFile(path.join(MD_DIR, name), 'utf8'),
      name,
      options,
    );
    if (seen.has(entry.slug)) fail(name, `slug «${entry.slug}» уже занят другим файлом`);
    seen.add(entry.slug);
    entries.push(entry);
  }

  entries.sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));
  return { entries, files: files.map((name) => path.join(MD_DIR, name)) };
}
