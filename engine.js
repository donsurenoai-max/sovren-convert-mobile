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
  jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', tiff: 'image/tiff', gif: 'image/gif',
  mp4: 'video/mp4', mov: 'video/quicktime', mkv: 'video/x-matroska', webm: 'video/webm',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', flac: 'audio/flac', aiff: 'audio/aiff', caf: 'audio/x-caf',
  pdf: 'application/pdf', txt: 'text/plain', json: 'application/json', md: 'text/markdown', csv: 'text/csv'
};
const groups = {
  'Фото': ['jpg jpeg png gif webp avif heic heif tiff tif bmp svg ico', 'jpg png webp tiff pdf'],
  'Видео': ['mp4 mov mkv webm avi m4v mpg mpeg 3gp mts m2ts ts wmv mxf flv', 'mp4 mov mkv webm wav flac mp3'],
  'Аудио': ['mp3 wav flac m4a mp4a aac aiff aif caf ogg opus wma mka ac3 eac3 aifc', 'wav flac m4a mp3 aiff caf'],
  'Документы': ['pdf docx xlsx pptx odt ods odp epub txt md csv tsv json xml log srt vtt rst', 'txt pdf']
};
export const catalog = Object.entries(groups);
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
  if (ext === 'json') return ['json', 'txt', 'pdf'];
  return groups[kind][1].split(' ').filter(target => target !== ext || kind !== 'Документы');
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
async function transcode(file, args, suffix, signal, report) {
  if (file.size > 200 * 1024 ** 2) throw new Error('Для этого преобразования выберите файл размером до 200 МБ.');
  const { FFmpeg } = await import('./vendor/index.js');
  abortCheck(signal);
  const ffmpeg = engine ??= new FFmpeg();
  const terminate = () => { ffmpeg.terminate(); engine = undefined; engineReady = undefined; };
  const progress = ({ progress }) => report(Math.max(0, Math.min(0.98, progress || 0)));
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
    const status = await ffmpeg.exec(['-i', input, ...args, output]);
    if (status !== 0) throw new Error('Не удалось декодировать файл или записать выбранный формат.');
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

let pdfModule;
async function openPdf(file) {
  pdfModule ??= import('./vendor/pdf.mjs');
  const pdf = await pdfModule;
  pdf.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.mjs', import.meta.url).href;
  return pdf.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false, useSystemFonts: true }).promise;
}
export async function renderPdf(file, index = 1) {
  const pdf = await openPdf(file);
  try {
    const page = await pdf.getPage(index);
    const viewport = page.getViewport({ scale: Math.min(1.5, 800 / page.view[2]) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    return { canvas, pages: pdf.numPages };
  } finally { await pdf.destroy(); }
}
const archived = /^(docx|xlsx|pptx|odt|ods|odp|epub)$/;
const matching = {
  docx: /^word\/document\.xml$/, xlsx: /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/,
  pptx: /^ppt\/slides\/slide\d+\.xml$/, odt: /^content\.xml$/, ods: /^content\.xml$/,
  odp: /^content\.xml$/, epub: /\.(xhtml|html|htm)$/i
};
function xmlText(xml, ext) {
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  if (document.querySelector('parsererror')) {
    if (ext === 'epub') return new DOMParser().parseFromString(xml, 'text/html').body.textContent;
    return '';
  }
  if (ext === 'epub') return document.getElementsByTagNameNS('*', 'body')[0]?.textContent.trim() || '';
  if (ext === 'xlsx') {
    return [...document.querySelectorAll('row')].map(row => [...row.querySelectorAll('c')].map(cell => {
      const value = cell.querySelector('v, t')?.textContent || '';
      return cell.getAttribute('t') === 's' ? { stringIndex: Number(value) } : value;
    }));
  }
  return [...document.getElementsByTagNameNS('*', 'p')].map(node => node.textContent.trim()).filter(Boolean).join('\n');
}
export async function documentText(file, signal) {
  if (file.size > 40 * 1024 ** 2) throw new Error('Выберите документ размером до 40 МБ.');
  const ext = extension(file);
  if (ext === 'pdf') {
    const pdf = await openPdf(file);
    try {
      const pages = [];
      for (let index = 1; index <= pdf.numPages; index++) {
        abortCheck(signal);
        const page = await pdf.getPage(index);
        const text = await page.getTextContent();
        pages.push(text.items.map(item => (item.str || '') + (item.hasEOL ? '\n' : ' ')).join('').trim());
      }
      return pages.join('\n\n').trim();
    } finally { await pdf.destroy(); }
  }
  if (!archived.test(ext)) return file.text();
  const { unzip, strFromU8 } = await import('./vendor/fflate.js');
  let total = 0;
  const data = await file.arrayBuffer();
  const entries = await new Promise((resolve, reject) => {
    let overflow = false;
    unzip(new Uint8Array(data), {
      filter: entry => {
        if (!matching[ext].test(entry.name)) return false;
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
  const names = Object.keys(entries).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (ext === 'xlsx') {
    const shared = entries['xl/sharedStrings.xml'];
    const strings = shared ? [...new DOMParser().parseFromString(strFromU8(shared), 'application/xml').querySelectorAll('si')]
      .map(node => [...node.querySelectorAll('t')].map(text => text.textContent).join('')) : [];
    return names.filter(name => name.includes('/worksheets/')).map(name =>
      xmlText(strFromU8(entries[name]), ext).map(row =>
        row.map(value => typeof value === 'string' ? value : strings[value.stringIndex] ?? '').join('\t')
      ).join('\n')
    ).join('\n\n');
  }
  return names.map(name => xmlText(strFromU8(entries[name]), ext)).join('\n\n').trim();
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
export async function convert(file, target, signal, report) {
  if (!formats(file).includes(target)) throw new Error('Этот формат недоступен для файла.');
  const kind = category(file);
  let blob;
  if (kind === 'Документы') {
    const text = await documentText(file, signal);
    if (!text.trim()) throw new Error('Текст не найден. Для сканов требуется распознавание текста.');
    if (target === 'pdf') blob = await makePdf(text, signal);
    else blob = new Blob([target === 'json' ? JSON.stringify(JSON.parse(text), null, 2) + '\n' : text], { type: mime(target) });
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
    blob = await transcode(file, args, target, signal, report);
  }
  abortCheck(signal);
  const stem = file.name.replace(/\.[^.]+$/, '') || 'convert';
  return new File([blob], stem + '.' + target, { type: blob.type });
}
