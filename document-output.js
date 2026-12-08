import { strToU8, zip } from './vendor/fflate.js';

export const documentTypes = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  rtf: 'application/rtf', odt: 'application/vnd.oasis.opendocument.text',
  html: 'text/html', tsv: 'text/tab-separated-values', zip: 'application/zip'
};
export const textTargets = ['docx', 'rtf', 'odt', 'txt', 'pdf', 'html', 'md', 'json'];
export const pdfTargets = ['docx', 'docx-layout', 'rtf', 'odt', 'txt', 'txt-ocr', 'html', 'md', 'json', 'images', 'pages-png', 'pages-jpg'];
export const outputExtension = target => ({ 'docx-layout': 'docx', 'txt-ocr': 'txt', images: 'zip', 'pages-png': 'zip', 'pages-jpg': 'zip' }[target] || target);
const xml = value => String(value).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '').replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&apos;' }[char]));
const header = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageRel = 'http://schemas.openxmlformats.org/package/2006/relationships';
const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const drawing = 'http://schemas.openxmlformats.org/drawingml/2006';
const entry = (bytes, level = 0) => [bytes, { level }];
export function archive(files, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const cancelled = () => {
      stop();
      reject(signal.reason);
    };
    const stop = zip(files, { level: 0 }, (error, data) => {
      signal?.removeEventListener('abort', cancelled);
      if (error) reject(error);
      else resolve(data);
    });
    signal?.addEventListener('abort', cancelled, { once: true });
  });
}
function wordParagraph(line) {
  const segments = line.split('\t').map(segment => '<w:t xml:space="preserve">' + xml(segment) + '</w:t>');
  return '<w:p><w:r>' + segments.join('<w:tab/>') + '</w:r></w:p>';
}
const section = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/></w:sectPr>';
function wordImage(index, width, height) {
  const scale = Math.min(7.21 * 914400 / width, 10.36 * 914400 / height);
  const cx = Math.round(width * scale), cy = Math.round(height * scale);
  const id = index + 1;
  return `<w:p><w:pPr>${index ? '<w:pageBreakBefore/>' : ''}<w:spacing w:after="0"/><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="Page ${id}"/><a:graphic><a:graphicData uri="${drawing}/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="page-${id}.jpg"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
}
export async function makeWord(pages, signal, images = []) {
  const mainType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
  const content = images.length ? images.map((image, index) => wordImage(index, image.width, image.height)).join('') :
    pages.map((page, index) => (index ? '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' : '') + page.split('\n').map(wordParagraph).join('')).join('');
  const files = {
    '[Content_Types].xml': strToU8(`${header}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="jpg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="${mainType}"/></Types>`),
    '_rels/.rels': strToU8(`${header}<Relationships xmlns="${packageRel}"><Relationship Id="rId1" Type="${office}/officeDocument" Target="word/document.xml"/></Relationships>`),
    'word/document.xml': strToU8(`${header}<w:document xmlns:w="${word}" xmlns:r="${office}" xmlns:wp="${drawing}/wordprocessingDrawing" xmlns:a="${drawing}/main" xmlns:pic="${drawing}/picture"><w:body>${content}${section}</w:body></w:document>`)
  };
  if (images.length) {
    const links = images.map(({ bytes }, index) => {
      const file = 'media/page-' + (index + 1) + '.jpg';
      files['word/' + file] = bytes;
      return `<Relationship Id="rId${index + 1}" Type="${office}/image" Target="${file}"/>`;
    }).join('');
    files['word/_rels/document.xml.rels'] = strToU8(`${header}<Relationships xmlns="${packageRel}">${links}</Relationships>`);
  }
  return new Blob([await archive(files, signal)], { type: documentTypes.docx });
}
async function makeOdt(text, signal) {
  const odf = 'urn:oasis:names:tc:opendocument:xmlns:';
  const lines = text.split('\n').map(line => '<text:p>' + xml(line).replace(/ {2,}/g, spaces => '<text:s text:c="' + spaces.length + '"/>').replaceAll('\t', '<text:tab/>') + '</text:p>').join('');
  const media = documentTypes.odt;
  const files = {
    mimetype: entry(strToU8(media)),
    'content.xml': strToU8(`${header}<office:document-content xmlns:office="${odf}office:1.0" xmlns:text="${odf}text:1.0" office:version="1.2"><office:body><office:text>${lines}</office:text></office:body></office:document-content>`),
    'META-INF/manifest.xml': strToU8(`${header}<manifest:manifest xmlns:manifest="${odf}manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:media-type="${media}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>`)
  };
  return new Blob([await archive(files, signal)], { type: media });
}
function rtf(text) {
  return '{\\rtf1\\ansi\\ansicpg1252\\uc1\\deff0{\\fonttbl{\\f0 Calibri;}}\\f0\\fs22\n' +
    text.replace(/[\\{}\r\n\t\u0080-\uffff]/g, char => {
      if (char === '\r') return '';
      if (char === '\n') return '\\par\n';
      if (char === '\t') return '\\tab ';
      const code = char.charCodeAt(0);
      if (code < 128) return '\\' + char;
      return '\\u' + (code > 32767 ? code - 65536 : code) + '?';
    }) + '}';
}
export async function writeDocument(target, pages, fileName, signal, mime) {
  const text = pages.join('\n\n');
  if (target === 'docx') return makeWord(pages, signal);
  if (target === 'odt') return makeOdt(text, signal);
  let content = text;
  if (target === 'rtf') content = rtf(text);
  if (target === 'html') content = '<!doctype html><meta charset="utf-8"><title>' + xml(fileName) + '</title><pre style="white-space:pre-wrap">' + xml(text) + '</pre>';
  if (target === 'json') content = JSON.stringify({ pages: pages.map((page, index) => ({ page: index + 1, text: page })) }, null, 2) + '\n';
  if (target === 'md') content = text.replace(/[\\`*_{}\[\]<>#|~]/g, '\\$&');
  return new Blob([content], { type: mime(target) });
}

function columnName(index) {
  let name = '';
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) {
    name = String.fromCharCode(65 + (value - 1) % 26) + name;
  }
  return name;
}
export async function makeSpreadsheet(rows, signal) {
  if (rows.length > 50000 || rows.some(row => row.length > 256)) throw new Error('Для XLSX допустимо до 50 000 строк и 256 столбцов.');
  const spreadsheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const ns = 'http://schemas.openxmlformats.org/package/2006/content-types';
  const body = rows.map((row, i) => '<row r="' + (i + 1) + '">' + row.map((cell, j) => {
    if (!cell) return '';
    const address = columnName(j) + (i + 1);
    const numeric = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(cell) && cell.replace(/[^0-9]/g, '').length <= 15;
    if (numeric) return '<c r="' + address + '"><v>' + cell + '</v></c>';
    return '<c r="' + address + '" t="inlineStr"><is><t xml:space="preserve">' + xml(cell) + '</t></is></c>';
  }).join('') + '</row>').join('');
  const files = {
    '[Content_Types].xml': strToU8(`${header}<Types xmlns="${ns}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`),
    '_rels/.rels': strToU8(`${header}<Relationships xmlns="${packageRel}"><Relationship Id="rId1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    'xl/workbook.xml': strToU8(`${header}<workbook xmlns="${spreadsheet}" xmlns:r="${office}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(`${header}<Relationships xmlns="${packageRel}"><Relationship Id="rId1" Type="${office}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`),
    'xl/worksheets/sheet1.xml': strToU8(`${header}<worksheet xmlns="${spreadsheet}"><sheetData>${body}</sheetData></worksheet>`)
  };
  return new Blob([await archive(files, signal)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
export function makeDelimited(rows, target) {
  const sep = target === 'csv' ? ',' : '\t';
  const safeCell = value => /^\s*[=+\-@]/.test(value) && !/^[-+]?\d+(?:[.,]\d+)?$/.test(value) ? "'" + value : value;
  return '\ufeff' + rows.map(row => row.map(cell => '"' + safeCell(cell).replaceAll('"', '""') + '"').join(sep)).join('\r\n');
}
