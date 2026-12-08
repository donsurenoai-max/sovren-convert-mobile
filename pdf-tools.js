const vendor = new URL('./vendor/', import.meta.url);
let pdfModule;
let ocrScript;

const pdfLimit = 200 * 1024 ** 2;
const chunkSize = 256 * 1024;

async function openPdf(file) {
  if (file.size > pdfLimit) throw new Error('Выберите PDF размером до 200 МиБ.');
  pdfModule ??= import('./vendor/pdf.mjs');
  const pdf = await pdfModule;
  pdf.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.mjs', vendor).href;
  let task;
  let readError;
  class FileRange extends pdf.PDFDataRangeTransport {
    stopped = false;

    requestDataRange(begin, end) {
      void file.slice(begin, end).arrayBuffer().then(buffer => {
        if (!this.stopped) this.onDataRange(begin, new Uint8Array(buffer));
      }).catch(() => {
        readError = new Error('Не удалось прочитать PDF. Откройте копию файла, сохранённую на устройстве.');
        if (!this.stopped) void task.destroy().catch(() => {});
      });
    }

    abort() { this.stopped = true; }
  }
  const initial = new Uint8Array(await file.slice(0, chunkSize).arrayBuffer());
  task = pdf.getDocument({
    range: new FileRange(file.size, initial, true, file.name), rangeChunkSize: chunkSize,
    disableStream: true, disableAutoFetch: true, isEvalSupported: false, useSystemFonts: true,
    cMapUrl: new URL('cmaps/', vendor).href, cMapPacked: true,
    standardFontDataUrl: new URL('standard_fonts/', vendor).href
  });
  try {
    return await task.promise;
  } catch (error) {
    await task.destroy().catch(() => {});
    if (readError) throw readError;
    if (error.name === 'PasswordException') throw new Error('PDF защищён паролем. Откройте и сохраните незашифрованную копию.');
    throw error;
  }
}
function canvasOf(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width);
  canvas.height = Math.ceil(height);
  return canvas;
}
async function renderPage(page, width, maxHeight, signal) {
  signal?.throwIfAborted();
  const original = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(width / original.width, maxHeight / original.height) });
  const canvas = canvasOf(viewport.width, viewport.height);
  const task = page.render({ canvasContext: canvas.getContext('2d'), viewport });
  const cancel = () => task.cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  try { await task.promise; return canvas; }
  finally { signal?.removeEventListener('abort', cancel); }
}
export async function renderPdf(file, index = 1) {
  const pdf = await openPdf(file);
  try { return { canvas: await renderPage(await pdf.getPage(index), 800, 1400), pages: pdf.numPages }; }
  finally { await pdf.destroy(); }
}
function pageText(items) {
  const lines = [];
  let previous;
  let line = '';
  for (const item of items) {
    if (!('str' in item)) continue;
    if (previous && item.str && Math.abs(item.transform[5] - previous.transform[5]) > Math.max(2, (item.height || previous.height) * 0.6)) {
      if (line.trim()) lines.push(line.trim());
      line = '';
    }
    const distance = previous && item.transform[4] - (previous.transform[4] + previous.width);
    if (line && item.str && !/\s$/.test(line) && !/^\s/.test(item.str) && distance > Math.max(0.7, item.height * 0.15)) line += ' ';
    line += item.str;
    previous = item;
    if (item.hasEOL) {
      if (line.trim()) lines.push(line.trim());
      line = '';
      previous = undefined;
    }
  }
  if (line.trim()) lines.push(line.trim());
  return lines.join('\n');
}
function loadOcr() {
  ocrScript ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL('ocr/tesseract.min.js', vendor).href;
    script.onload = () => resolve(globalThis.Tesseract);
    script.onerror = () => { script.remove(); ocrScript = undefined; reject(new Error('Не удалось загрузить OCR. Проверьте подключение.')); };
    document.head.append(script);
  });
  return ocrScript;
}
async function interruptible(promise, signal, timeout, message) {
  let timer;
  let cancel;
  try {
    return await Promise.race([promise, new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeout);
      cancel = () => reject(signal.reason);
      if (signal?.aborted) cancel();
      else signal?.addEventListener('abort', cancel, { once: true });
    })]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}
export async function pdfText(file, { signal, mode = 'text', report = () => {} } = {}) {
  const pdf = await openPdf(file);
  let worker;
  let pageIndex = 0;
  let closed = false;
  try {
    const pages = [];
    let scanned = 0;
    for (let index = 1; index <= pdf.numPages; index++) {
      pageIndex = index;
      signal?.throwIfAborted();
      const page = await pdf.getPage(index);
      let text = mode === 'force' ? '' : pageText((await page.getTextContent()).items);
      if (mode !== 'text' && !/[\p{L}\p{N}]/u.test(text)) {
        if (++scanned > 30) throw new Error('Для OCR выберите PDF с количеством сканированных страниц до 30.');
        if (!worker) {
          report((index - 1) / pdf.numPages, 'Загружаю модуль распознавания…');
          const { createWorker } = await loadOcr();
          signal?.throwIfAborted();
          const initialization = createWorker(['rus', 'eng'], 1, {
            workerPath: new URL('ocr/worker.min.js', vendor).href,
            workerBlobURL: false,
            corePath: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@6.1.2',
            logger: ({ status, progress }) => {
              if (status === 'recognizing text' && !closed && !signal?.aborted) report((pageIndex - 1 + progress) / pdf.numPages, 'Распознаю страницу ' + pageIndex + ' из ' + pdf.numPages + '…');
            },
            errorHandler: () => {}
          }).then(instance => {
            if (closed) void instance.terminate();
            return instance;
          });
          worker = await interruptible(initialization, signal, 60000, 'Не удалось запустить OCR. Для первой загрузки нужен интернет.');
        }
        const canvas = await renderPage(page, 1750, 2400, signal);
        try {
          const image = await canvasBytes(canvas, 'image/png');
          const { data } = await interruptible(worker.recognize(new Blob([image], { type: 'image/png' })), signal, 90000, 'Не удалось распознать страницу ' + index + '.');
          text = data.text.trim();
        } finally { canvas.width = canvas.height = 0; }
      }
      pages.push(text);
      report(index / pdf.numPages, 'Обработано страниц: ' + index + ' из ' + pdf.numPages);
      page.cleanup();
    }
    return pages;
  } finally {
    closed = true;
    if (worker) await worker.terminate().catch(() => {});
    await pdf.destroy();
  }
}
async function canvasBytes(canvas, type) {
  const blob = await new Promise(resolve => canvas.toBlob(resolve, type, 0.92));
  if (!blob) throw new Error('Не удалось подготовить изображение.');
  return new Uint8Array(await blob.arrayBuffer());
}
function drawRaster(context, raster, kind) {
  const { width, height, data, bitmap } = raster;
  if (bitmap) { context.drawImage(bitmap, 0, 0); return; }
  const pixels = context.createImageData(width, height);
  if (raster.kind === kind.RGBA_32BPP) pixels.data.set(data);
  else {
    const rgb = raster.kind === kind.RGB_24BPP;
    const stride = Math.ceil(width / 8);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const input = y * width + x;
        const output = input * 4;
        const gray = data[y * stride + (x >> 3)] & (128 >> (x & 7)) ? 255 : 0;
        pixels.data[output] = rgb ? data[input * 3] : gray;
        pixels.data[output + 1] = rgb ? data[input * 3 + 1] : gray;
        pixels.data[output + 2] = rgb ? data[input * 3 + 2] : gray;
        pixels.data[output + 3] = 255;
      }
    }
  }
  context.putImageData(pixels, 0, 0);
}
function getRaster(page, id, signal) {
  const objects = id.startsWith('g_') ? page.commonObjs : page.objs;
  return interruptible(new Promise(resolve => objects.get(id, resolve)), signal, 15000, 'Не удалось прочитать встроенное изображение PDF.');
}
export async function pdfImages(file, target, signal, report) {
  const pdf = await openPdf(file);
  const { ImageKind, OPS } = await pdfModule;
  const output = [];
  const global = new Set();
  let total = 0;
  const photoOnly = target === 'images';
  const suffix = target === 'pages-jpg' || target === 'docx-layout' ? 'jpg' : 'png';
  const imageType = suffix === 'jpg' ? 'image/jpeg' : 'image/png';
  async function add(canvas, name) {
    signal?.throwIfAborted();
    try {
      const bytes = await canvasBytes(canvas, imageType);
      total += bytes.byteLength;
      if (total > 80 * 1024 ** 2) throw new Error('Результат превышает 80 МБ. Разделите PDF на части.');
      output.push({ name, bytes, width: canvas.width, height: canvas.height });
    } finally { canvas.width = canvas.height = 0; }
  }
  try {
    if (pdf.numPages > 100) throw new Error('Для экспорта изображений выберите PDF до 100 страниц.');
    for (let index = 1; index <= pdf.numPages; index++) {
      signal?.throwIfAborted();
      const page = await pdf.getPage(index);
      const prefix = 'page-' + String(index).padStart(3, '0');
      if (!photoOnly) await add(await renderPage(page, 1450, 1950, signal), prefix + '.' + suffix);
      else {
        const { fnArray, argsArray } = await page.getOperatorList();
        const seen = new Set();
        for (let op = 0; op < fnArray.length; op++) {
          signal?.throwIfAborted();
          const fn = fnArray[op];
          const args = argsArray[op];
          let raster;
          if (fn === OPS.paintImageXObject || fn === OPS.paintImageXObjectRepeat) {
            const id = args[0];
            const ids = id.startsWith('g_') ? global : seen;
            if (ids.has(id)) continue;
            ids.add(id);
            raster = await getRaster(page, id, signal);
          } else if (fn === OPS.paintInlineImageXObject || fn === OPS.paintInlineImageXObjectGroup) raster = args[0];
          if (!raster?.width || !raster?.height || !(raster.bitmap || raster.data)) continue;
          if (raster.width * raster.height > 25_000_000) throw new Error('Встроенное изображение превышает 25 мегапикселей. Можно сохранить страницы PDF.');
          const canvas = canvasOf(raster.width, raster.height);
          drawRaster(canvas.getContext('2d'), raster, ImageKind);
          const tiles = fn === OPS.paintInlineImageXObjectGroup ? args[1] : null;
          if (tiles?.length) {
            try {
              for (const tile of tiles) {
                const cropped = canvasOf(tile.w, tile.h);
                cropped.getContext('2d').drawImage(canvas, tile.x, tile.y, tile.w, tile.h, 0, 0, tile.w, tile.h);
                await add(cropped, prefix + '-image-' + (output.length + 1) + '.png');
              }
            } finally { canvas.width = canvas.height = 0; }
          } else await add(canvas, prefix + '-image-' + (output.length + 1) + '.png');
        }
      }
      page.cleanup();
      report(index / pdf.numPages, 'Обработано страниц: ' + index + ' из ' + pdf.numPages);
    }
    if (!output.length) throw new Error('Встроенных растровых изображений нет. Векторную графику можно сохранить как страницы PNG или JPG.');
    return output;
  } finally { await pdf.destroy(); }
}
