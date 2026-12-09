import { archive, documentTypes, makeDelimited, makeSpreadsheet, makeWord, outputExtension, pdfTargets, textTargets, writeDocument } from './document-output.js';
import { pdfImages, pdfText } from './pdf-tools.js?v=0.1.8';
import { markupText, readDelimited, readRtf } from './text-input.js';
export { renderPdf } from './pdf-tools.js?v=0.1.8';

const coreURL = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm/ffmpeg-core';
const coreIntegrity = {
  js: 'sha256-Z6SPEWRfhUOfP95PIRkELBazdLkQIGt6eiTzQuKNyuM=',
  wasm: 'sha256-n1eUelvVMNjwDFs/LLKjSS+qfl2CMxU0LWqGVtCmt7c=',
};
const coreCache = 'sovren-ffmpeg-core-0.12.10';

async function coreAsset(ext, signal) {
  const request = new Request(coreURL + '.' + ext + '?release=0.12.10', {
    integrity: coreIntegrity[ext], signal
  });
  const cache = await globalThis.caches?.open(coreCache).catch(() => undefined);
  const existing = await cache?.match(request);
  if (existing) return existing.blob();
  const response = await fetch(request);
  if (!response.ok) throw new Error('Не удалось загрузить FFmpeg. Проверьте подключение к интернету.');
  const blob = await response.blob();
  if (cache) await cache.put(request, new Response(blob)).catch(() => {});
  return blob;
}

async function startEngine(ffmpeg, signal) {
  const core = await Promise.all(['js', 'wasm'].map(ext => coreAsset(ext, signal)));
  abortCheck(signal);
  const [coreURL, wasmURL] = core.map(blob => URL.createObjectURL(blob));
  try {
    await ffmpeg.load({ coreURL, wasmURL });
  } finally {
    URL.revokeObjectURL(coreURL);
    URL.revokeObjectURL(wasmURL);
  }
}
const types = {
  ...documentTypes,
  jpg: 'image/jpeg', jpeg: 'image/jpeg', tif: 'image/tiff', bmp: 'image/bmp', heic: 'image/heic', avif: 'image/avif', png: 'image/png', webp: 'image/webp', tiff: 'image/tiff', gif: 'image/gif',
  mp4: 'video/mp4', mov: 'video/quicktime', mkv: 'video/x-matroska', webm: 'video/webm',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', flac: 'audio/flac', aiff: 'audio/aiff', caf: 'audio/x-caf',
  pdf: 'application/pdf', txt: 'text/plain', json: 'application/json', md: 'text/markdown', csv: 'text/csv'
};
const groups = {
  'Фото': ['jpg jpeg png gif webp avif heic heif tiff tif bmp svg ico', 'jpg png webp tiff pdf'],
  'Видео': ['mp4 mov mkv webm avi m4v mpg mpeg 3gp mts m2ts ts wmv mxf flv', 'mp4 mov mkv webm wav flac mp3'],
  'Аудио': ['mp3 wav flac m4a mp4a aac aiff aif caf ogg opus wma mka ac3 eac3 aifc', 'wav flac m4a mp3 aiff caf'],
  'Документы': ['pdf docx rtf xlsx pptx odt ods odp epub txt md html htm csv tsv json xml log srt vtt rst', 'docx rtf odt txt pdf html md json xlsx csv tsv']
};
export const catalog = Object.entries(groups);
const officeMedia = /^(docx|xlsx|pptx|odt|ods|odp|epub)$/;
const tabular = /^(csv|tsv|xlsx|ods)$/;
const labels = {
  docx: 'Word DOCX · редактируемый текст', 'docx-layout': 'Word DOCX · внешний вид PDF',
  rtf: 'RTF · Microsoft Word', odt: 'ODT · OpenDocument', txt: 'TXT · только текст',
  'txt-ocr': 'TXT · распознать все страницы (OCR)', images: 'Только встроенные изображения',
  'pages-png': 'Страницы PNG · отдельные файлы', 'pages-jpg': 'Страницы JPG · отдельные файлы', xlsx: 'XLSX · Excel'
};
export const formatLabel = target => labels[target] || target.toUpperCase();
export function formatHint(file, target) {
  if (!target || category(file) !== 'Документы') return '';
  const hints = {
    'docx-layout': 'Страницы PDF вставляются в Word как изображения.',
    images: 'Извлекает растровые изображения. Для векторной графики выберите экспорт страниц.',
    'txt-ocr': 'Распознаёт русский и английский текст. Первая загрузка OCR требует интернета.',
    docx: 'Переносит текст в Word. Для PDF без текстового слоя запускается OCR.',
    txt: 'Извлекает текст. Для PDF без текстового слоя запускается OCR.',
    xlsx: 'Создаёт лист Excel из значений. Формулы исходного документа преобразуются в значения, если они сохранены в файле.'
  };
  return hints[target] || '';
}
export const extension = file => file.name.split('.').pop().toLowerCase();
export const mime = ext => types[ext] || 'application/octet-stream';
export function category(file) {
  const match = catalog.find(([, [inputs]]) => inputs.split(' ').includes(extension(file)));
  if (match) return match[0];
  return { image: 'Фото', video: 'Видео', audio: 'Аудио' }[file.type.split('/')[0]];
}
export function formats(file) {
  const kind = category(file);
  const ext = extension(file);
  if (!kind) return [];
  if (kind !== 'Документы') return groups[kind][1].split(' ');
  if (ext === 'pdf') return pdfTargets;
  return [...textTargets, ...(tabular.test(ext) ? ['xlsx', 'csv', 'tsv'] : []),
    ...(officeMedia.test(ext) ? ['images'] : [])].filter(target => target !== ext || target === 'json');
}
export const abortCheck = signal => signal?.throwIfAborted();

let engine;
let engineReady;
function loadScript(path, property) {
  if (globalThis[property]) return Promise.resolve(globalThis[property]);
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = path;
    script.onload = () => resolve(globalThis[property]);
    script.onerror = () => { script.remove(); reject(new Error('Не удалось загрузить модуль. Проверьте подключение.')); };
    document.head.append(script);
  });
}
export function parseMediaTime(value) {
  const text = value.trim().replace(',', '.');
  if (!text) return undefined;
  const parts = text.split(':');
  const tail = parts.pop();
  if (parts.length > 2 || !/^(?:\d+(?:\.\d{1,6})?|\.\d{1,6})$/.test(tail) ||
      parts.some(part => !/^\d+$/.test(part)) ||
      (parts.length > 0 && Number(tail) >= 60) || (parts.length === 2 && Number(parts[1]) >= 60)) return NaN;
  const result = parts.reduce((seconds, part) => seconds * 60 + Number(part), 0) * 60 + Number(tail);
  return Number.isSafeInteger(Math.round(result * 1e6)) ? result : NaN;
}

function mediaTrim({ start = '', end = '', sourceDuration } = {}) {
  const inPoint = parseMediaTime(start) ?? 0;
  let outPoint = parseMediaTime(end);
  if (Number.isNaN(inPoint) || Number.isNaN(outPoint)) {
    throw new Error('Введите время в формате 1:20 или 1:38:47. Можно также указать секунды.');
  }
  if (outPoint !== undefined && outPoint <= inPoint) throw new Error('Конец должен быть позже начала.');
  if (Number.isFinite(sourceDuration)) {
    if (inPoint > 0 && inPoint >= sourceDuration) throw new Error('Начало должно быть раньше конца исходного файла.');
    if (outPoint !== undefined && outPoint > sourceDuration) {
      if (outPoint - sourceDuration > 0.000001) throw new Error('Конец выходит за длительность исходного файла.');
      outPoint = sourceDuration;
    }
  }
  if (!inPoint && outPoint === undefined) return undefined;
  return { start: inPoint, duration: outPoint === undefined ? undefined : outPoint - inPoint };
}

async function transcode(file, args, suffix, signal, report, clip) {
  if (file.size > 200 * 1024 ** 2) throw new Error('Для этого преобразования выберите файл размером до 200 МБ.');
  const { FFmpeg } = await import('./vendor/index.js');
  abortCheck(signal);
  const ffmpeg = engine ??= new FFmpeg();
  const terminate = () => { ffmpeg.terminate(); engine = undefined; engineReady = undefined; };
  const progress = ({ progress, time }) => {
    const ratio = clip?.duration && Number.isFinite(time) ? time / (clip.duration * 1e6) : progress;
    report(Math.max(0, Math.min(0.98, ratio || 0)));
  };
  const input = 'input.' + extension(file).replace(/[^a-z0-9]/g, '');
  const output = 'result.' + suffix;
  signal?.addEventListener('abort', terminate, { once: true });
  ffmpeg.on('progress', progress);
  try {
    engineReady ??= startEngine(ffmpeg, signal).catch(error => { terminate(); throw error; });
    await engineReady;
    const bytes = new Uint8Array(await file.arrayBuffer());
    abortCheck(signal);
    await ffmpeg.writeFile(input, bytes);
    const seek = clip?.start ? ['-ss', clip.start.toFixed(6)] : [];
    const limit = clip?.duration !== undefined ? ['-t', clip.duration.toFixed(6)] : [];
    const status = await ffmpeg.exec(['-abort_on', 'empty_output', ...seek, '-i', input, ...limit, ...args, output]);
    if (status !== 0) throw new Error(clip ? 'Не удалось сохранить фрагмент. Проверьте границы и формат файла.' :
      'Не удалось декодировать файл или записать выбранный формат.');
    return new Blob([await ffmpeg.readFile(output)], { type: mime(suffix) });
  } finally {
    ffmpeg.off('progress', progress);
    signal?.removeEventListener('abort', terminate);
    if (ffmpeg.loaded) await Promise.allSettled([ffmpeg.deleteFile(input), ffmpeg.deleteFile(output)]);
  }
}
const video = {
  mp4: ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart'],
  mov: ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart'],
  mkv: ['-c:v', 'ffv1', '-c:a', 'flac'],
  webm: ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '6', '-c:a', 'libopus']
};
const audio = { wav:'pcm_s24le', flac:'flac', m4a:'aac', mp3:'libmp3lame', aiff:'pcm_s24be', caf:'pcm_s24le' };

export async function imageCanvas(file, signal) {
  let source = file;
  const image = new Image();
  let url = URL.createObjectURL(source);
  try {
    image.src = url;
    try {
      await image.decode();
    } catch (error) {
      if (!['heic', 'heif'].includes(extension(file))) throw error;
      const decode = await loadScript('./vendor/heic2any.min.js', 'heic2any');
      const decoded = await decode({ blob: file, toType: 'image/png' });
      source = Array.isArray(decoded) ? decoded[0] : decoded;
      URL.revokeObjectURL(url);
      url = URL.createObjectURL(source);
      image.src = url;
      await image.decode();
    }
    abortCheck(signal);
    if (image.naturalWidth * image.naturalHeight > 40_000_000) throw new Error('Изображение превышает 40 мегапикселей.');
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    canvas.getContext('2d').drawImage(image, 0, 0);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}
function canvasBlob(canvas, type) {
  return new Promise((resolve, reject) => canvas.toBlob(blob => {
    if (blob?.type === type) resolve(blob);
    else reject(new Error('Браузер не может записать этот формат.'));
  }, type, 0.92));
}

const matching = {
  docx: /^word\/document\.xml$/, xlsx: /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/,
  pptx: /^ppt\/slides\/slide\d+\.xml$/, odt: /^content\.xml$/, ods: /^content\.xml$/,
  odp: /^content\.xml$/, epub: /\.(xhtml|html|htm)$/i
};
function xmlText(xml, ext) {
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  if (document.querySelector('parsererror')) {
    if (ext === 'epub') return markupText(xml, true);
    return '';
  }
  if (ext === 'epub') return markupText(xml, true);
  if (ext === 'ods') {
    const output = [];
    const namespace = 'urn:oasis:names:tc:opendocument:xmlns:table:1.0';
    for (const row of document.getElementsByTagNameNS('*', 'table-row')) {
      const rowRepeats = Number(row.getAttributeNS(namespace, 'number-rows-repeated') || 1);
      const cells = [];
      for (const cell of row.children) {
        const repeats = Number(cell.getAttributeNS(namespace, 'number-columns-repeated') || 1);
        const value = [...cell.getElementsByTagNameNS('*', 'p')].map(p => p.textContent).join('\n');
        cells.push(...Array(Math.max(0, Math.min(Math.floor(repeats) || 1, 257 - cells.length))).fill(value));
        if (cells.length === 257) break;
      }
      while (cells.length && !cells.at(-1)) cells.pop();
      if (cells.length) output.push(...Array(Math.max(0, Math.min(Math.floor(rowRepeats) || 1, 50001 - output.length))).fill(cells));
      if (output.length > 50000) throw new Error('В таблице больше 50 000 строк.');
    }
    return output;
  }
  if (ext === 'xlsx') {
    return [...document.querySelectorAll('row')].map(row => {
      const result = [];
      for (const cell of row.querySelectorAll('c')) {
        const column = cell.getAttribute('r')?.match(/^[A-Z]+/)?.[0];
        const index = column ? [...column].reduce((value, char) => value * 26 + char.charCodeAt(0) - 64, 0) - 1 : result.length;
        if (index >= 256) throw new Error('В таблице больше 256 столбцов.');
        const value = cell.querySelector('v')?.textContent ?? [...cell.querySelectorAll('t')].map(item => item.textContent).join('');
        result[index] = cell.getAttribute('t') === 's' ? { stringIndex: Number(value) } : value;
      }
      return result;
    });
  }
  return [...document.getElementsByTagNameNS('*', 'p')].map(node => node.textContent.trim()).filter(Boolean).join('\n');
}
function checkDocumentSize(file) {
  if (file.size > 40 * 1024 ** 2) throw new Error('Выберите документ размером до 40 МБ.');
}
async function documentZip(file, signal, accept) {
  checkDocumentSize(file);
  const { unzip } = await import('./vendor/fflate.js');
  let total = 0;
  const data = await file.arrayBuffer();
  const entries = await new Promise((resolve, reject) => {
    let overflow = false;
    unzip(new Uint8Array(data), {
      filter: entry => {
        if (!accept(entry.name)) return false;
        total += entry.originalSize;
        if (total > 48 * 1024 ** 2) overflow = true;
        return !overflow;
      }
    }, (error, files) => {
      if (overflow) reject(new Error('Распакованный документ слишком большой.'));
      else if (error) reject(error);
      else resolve(files);
    });
  });
  abortCheck(signal);
  return entries;
}
async function officeContent(file, signal) {
  const ext = extension(file);
  const { strFromU8 } = await import('./vendor/fflate.js');
  const entries = await documentZip(file, signal, name => matching[ext].test(name));
  const names = Object.keys(entries).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (ext === 'xlsx') {
    const shared = entries['xl/sharedStrings.xml'];
    const strings = shared ? [...new DOMParser().parseFromString(strFromU8(shared), 'application/xml').querySelectorAll('si')]
      .map(node => [...node.querySelectorAll('t')].map(text => text.textContent).join('')) : [];
    return names.filter(name => name.includes('/worksheets/')).flatMap((name, i) => [
      ...(i ? [[]] : []),
      ...xmlText(strFromU8(entries[name]), ext).map(row => Array.from(row, value =>
        typeof value === 'string' ? value : strings[value?.stringIndex] ?? ''))
    ]);
  }
  if (ext === 'ods') return names.flatMap(name => xmlText(strFromU8(entries[name]), ext));
  return names.map(name => xmlText(strFromU8(entries[name]), ext)).join('\n\n').trim();
}
function splitTable(source, ext) {
  if (ext === 'tsv') return readDelimited(source, '\t');
  const sample = source.slice(0, 16384);
  const candidates = [',', ';', '\t'];
  const delimiter = candidates.reduce((best, candidate) =>
    readDelimited(sample, candidate)[0].length > readDelimited(sample, best)[0].length ? candidate : best);
  return readDelimited(source, delimiter);
}
export async function documentText(file, signal) {
  const ext = extension(file);
  if (ext === 'pdf') return (await pdfText(file, { signal })).join('\n\n').trim();
  checkDocumentSize(file);
  if (officeMedia.test(ext)) {
    const value = await officeContent(file, signal);
    return Array.isArray(value) ? value.map(row => row.join('\t')).join('\n') : value;
  }
  const text = await file.text();
  if (ext === 'rtf') return readRtf(text);
  if (ext === 'html' || ext === 'htm') return markupText(text, true);
  return text;
}
async function exportImages(file, target, signal, report) {
  const extracted = extension(file) === 'pdf'
    ? (await pdfImages(file, target, signal, report)).map(({ name, bytes }) => [name, bytes])
    : Object.entries(await documentZip(file, signal, name => /\.(png|jpe?g|gif|webp|bmp|tiff?|heic|avif)$/i.test(name)))
      .map(([name, bytes], index) => ['image-' + (index + 1) + '.' + name.split('.').pop().toLowerCase(), bytes]);
  if (!extracted.length) throw new Error('В документе нет встроенных растровых изображений.');
  return extracted.map(([name, bytes]) => new File([bytes], name, { type: mime(extension({ name })) }));
}

export async function makeResultArchive(files, name, signal) {
  const entries = {};
  for (const file of files) {
    abortCheck(signal);
    entries[file.name] = new Uint8Array(await file.arrayBuffer());
  }
  return new File([await archive(entries, signal)], name, { type: mime('zip') });
}
async function convertDocument(file, target, signal, report) {
  const ext = extension(file);
  if (ext !== 'pdf') checkDocumentSize(file);
  if (target === 'docx-layout') return makeWord([], signal, await pdfImages(file, target, signal, report));
  if (['xlsx', 'csv', 'tsv'].includes(target)) {
    const rows = ext === 'csv' || ext === 'tsv' ? splitTable(await file.text(), ext) : await officeContent(file, signal);
    return target === 'xlsx' ? makeSpreadsheet(rows, signal) : new Blob([makeDelimited(rows, target)], { type: mime(target) });
  }
  const pages = ext === 'pdf' ? await pdfText(file, { signal, mode: target === 'txt-ocr' ? 'force' : 'auto', report }) : [await documentText(file, signal)];
  if (!pages.some(page => page.trim())) throw new Error('Текст не найден. Попробуйте PDF с более чётким сканом или сохраните страницы как изображения.');
  if (target === 'pdf') return makePdf(pages[0], signal);
  if (target === 'json' && ext === 'json') return new Blob([JSON.stringify(JSON.parse(pages[0]), null, 2) + '\n'], { type: mime('json') });
  return writeDocument(outputExtension(target), pages, file.name, signal, mime);
}

async function makePdf(content, signal) {
  const { PDFDocument } = await loadScript('./vendor/pdf-lib.min.js', 'PDFLib');
  const pdf = await PDFDocument.create();
  const addCanvas = async canvas => {
    abortCheck(signal);
    const blob = await canvasBlob(canvas, 'image/png');
    const image = await pdf.embedPng(await blob.arrayBuffer());
    const scale = Math.min(1, 595 / image.width, 842 / image.height);
    const size = image.scale(scale);
    pdf.addPage([size.width, size.height]).drawImage(image, { x: 0, y: 0, ...size });
  };
  if (typeof content !== 'string') await addCanvas(content);
  else {
    if (content.length > 150_000) throw new Error('Текст слишком длинный для экспорта в PDF на устройстве.');
    const canvas = document.createElement('canvas');
    canvas.width = 1190;
    canvas.height = 1684;
    const context = canvas.getContext('2d');
    const blank = () => {
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = '#111';
      context.font = '24px system-ui';
    };
    blank();
    let y = 90;
    for (const paragraph of content.split(/\r?\n/)) {
      let line = '';
      for (const char of paragraph) {
        if (context.measureText(line + char).width > 1030) {
          context.fillText(line, 80, y);
          y += 33;
          if (y > 1600) { await addCanvas(canvas); blank(); y = 90; }
          line = '';
        }
        line += char;
      }
      context.fillText(line, 80, y);
      y += 33;
      if (y > 1600) { await addCanvas(canvas); blank(); y = 90; }
    }
    if (y > 90) await addCanvas(canvas);
  }
  abortCheck(signal);
  return new Blob([await pdf.save()], { type: mime('pdf') });
}
export async function convert(file, target, signal, report, trim) {
  if (!formats(file).includes(target)) throw new Error('Этот формат недоступен для файла.');
  const stem = file.name.replace(/\.[^.]+$/, '') || 'convert';
  if (['images', 'pages-png', 'pages-jpg'].includes(target)) {
    const files = await exportImages(file, target, signal, report);
    abortCheck(signal);
    return { files, archiveName: stem + '-' + target + '.zip' };
  }
  const kind = category(file);
  const clip = kind === 'Аудио' || kind === 'Видео' ? mediaTrim(trim) : undefined;
  let blob;
  if (kind === 'Документы') {
    blob = await convertDocument(file, target, signal, report);
  } else if (kind === 'Фото') {
    if (target === 'tiff') blob = await transcode(file, ['-frames:v', '1', '-c:v', 'tiff'], target, signal, report);
    else {
      try {
        const canvas = await imageCanvas(file, signal);
        if (target === 'jpg') {
          const context = canvas.getContext('2d');
          context.globalCompositeOperation = 'destination-over';
          context.fillStyle = '#fff';
          context.fillRect(0, 0, canvas.width, canvas.height);
        }
        blob = target === 'pdf' ? await makePdf(canvas, signal) : await canvasBlob(canvas, mime(target));
      } catch (error) {
        abortCheck(signal);
        if (target === 'pdf') throw error;
        blob = await transcode(file, ['-frames:v', '1'], target, signal, report);
      }
    }
  } else {
    const args = video[target] ? ['-map', '0:v:0', '-map', '0:a:0?', ...video[target]] : ['-map', '0:a:0', '-c:a', audio[target]];
    if (target === 'mp4' || target === 'mov') args.push('-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2');
    blob = await transcode(file, args, target, signal, report, clip);
  }
  abortCheck(signal);
  const qualifier = clip ? '-clip' : ({ 'docx-layout': '-layout', 'txt-ocr': '-ocr' }[target] || '');
  const output = new File([blob], stem + qualifier + '.' + outputExtension(target), { type: blob.type });
  return { files: [output] };
}
