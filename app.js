import { abortCheck, catalog, category, convert, documentText, extension, formatHint, formatLabel, formats, imageCanvas, makeResultArchive, parseMediaTime, renderPdf } from './engine.js?v=0.1.8';

const byId = id => document.getElementById(id);
const queue = byId('queue');
const status = byId('status');
const detail = byId('detail');
const format = byId('format');
const preview = byId('preview');
const trimFields = byId('trim-fields');
const trimStart = byId('trim-start');
const trimEnd = byId('trim-end');
const trimPosition = byId('trim-position');
const trimError = byId('trim-error');
const markStart = byId('mark-start');
const markEnd = byId('mark-end');
let trimPlayer;
const resultPreview = byId('result-preview');
const pendingPreviews = new WeakMap();
const items = [];
let selected;
let operation;
let installPrompt;

function previewMessage(container, text) {
  const message = document.createElement('p');
  message.textContent = text;
  container.replaceChildren(message);
}

function clearPreview(container) {
  const previous = pendingPreviews.get(container);
  previous?.controller.abort();
  container.querySelector('audio,video')?.pause();
  if (previous?.url) URL.revokeObjectURL(previous.url);
  pendingPreviews.delete(container);
  container.replaceChildren();
}

async function showPreview(container, file, connectPlayer) {
  clearPreview(container);
  const state = { controller: new AbortController() };
  const signal = state.controller.signal;
  pendingPreviews.set(container, state);
  const kind = category(file);
  if (kind === 'Фото' || kind === 'Видео' || kind === 'Аудио') {
    const node = document.createElement({ 'Фото':'img', 'Видео':'video', 'Аудио':'audio' }[kind]);
    state.url = URL.createObjectURL(file);
    node.src = state.url;
    if (node instanceof HTMLImageElement) node.alt = file.name;
    else {
      node.controls = true;
      node.preload = 'metadata';
      node.playsInline = true;
      connectPlayer?.(node, signal);
    }
    node.onerror = async () => {
      if (signal.aborted) return;
      if (['heic', 'heif'].includes(extension(file))) {
        try {
          const canvas = await imageCanvas(file, signal);
          container.replaceChildren(canvas);
          return;
        } catch { if (signal.aborted) return; }
      }
      previewMessage(container, 'Браузер не может показать этот формат. Можно попробовать конвертацию.');
    };
    container.append(node);
    return;
  }
  if (extension(file) === 'zip') {
    previewMessage(container, 'ZIP-архив. Скачайте его, чтобы открыть извлечённые изображения.');
    return;
  }
  if (kind !== 'Документы') {
    previewMessage(container, 'Предпросмотр для этого формата недоступен.');
    return;
  }
  previewMessage(container, 'Открываю предпросмотр…');
  try {
    let node;
    if (extension(file) === 'pdf') {
      let page = 1;
      const showPage = async () => {
        const { canvas, pages } = await renderPdf(file, page);
        abortCheck(signal);
        if (pages === 1) { container.replaceChildren(canvas); return; }
        const nav = document.createElement('div');
        const prev = document.createElement('button');
        const next = document.createElement('button');
        const label = document.createElement('span');
        prev.textContent = '←';
        prev.setAttribute('aria-label', 'Предыдущая страница');
        next.textContent = '→';
        next.setAttribute('aria-label', 'Следующая страница');
        label.textContent = ' ' + page + ' / ' + pages + ' ';
        prev.disabled = page === 1;
        next.disabled = page === pages;
        const changePage = async direction => {
          prev.disabled = next.disabled = true;
          page += direction;
          try { await showPage(); }
          catch { if (!signal.aborted) previewMessage(container, 'Не удалось открыть страницу.'); }
        };
        prev.onclick = () => changePage(-1);
        next.onclick = () => changePage(1);
        nav.append(prev, label, next);
        container.replaceChildren(canvas, nav);
      };
      await showPage();
      return;
    } else {
      node = document.createElement('pre');
      node.textContent = (await documentText(file, signal)).slice(0, 12000) || 'В документе нет доступного текста.';
    }
    abortCheck(signal);
    container.replaceChildren(node);
  } catch {
    if (!signal.aborted) previewMessage(container, 'Не удалось открыть предпросмотр документа.');
  }
}

function updateQueue() {
  queue.replaceChildren();
  byId('count').textContent = items.length ? String(items.length) : '';
  for (const item of items) {
    const row = document.createElement('li');
    const choose = document.createElement('button');
    choose.textContent = item.file.name;
    choose.setAttribute('aria-current', String(item === selected));
    choose.onclick = () => select(item);
    const remove = document.createElement('button');
    remove.textContent = '×';
    remove.setAttribute('aria-label', 'Удалить ' + item.file.name);
    remove.onclick = () => {
      if (operation?.item === item) operation.controller.abort();
      items.splice(items.indexOf(item), 1);
      disposeResult(item.result);
      if (item === selected) select(items[0]);
      else updateQueue();
    };
    row.append(choose, remove);
    queue.append(row);
  }
  if (!items.length) {
    const empty = document.createElement('li');
    empty.textContent = 'Файлы ещё не выбраны.';
    queue.append(empty);
  }
}

function invalidateArchive(batch) {
  batch.archiveJob?.abort();
  batch.archiveJob = undefined;
  if (batch.archiveURL) URL.revokeObjectURL(batch.archiveURL);
  batch.archiveURL = undefined;
}

function disposeResult(batch) {
  if (!batch) return;
  if (batch.fileURL) URL.revokeObjectURL(batch.fileURL);
  invalidateArchive(batch);
}

function activeResult() {
  const batch = selected?.result;
  return batch?.files[batch.active];
}

function updateArchiveControls() {
  const batch = selected.result;
  const count = batch.checked.size;
  byId('toggle-zip-selection').hidden = !batch.archiveName || batch.files.length < 2;
  byId('toggle-zip-selection').textContent = count === batch.files.length ? 'Снять все отметки ZIP' : 'Отметить все для ZIP';
  byId('zip-controls').hidden = !batch.archiveName;
  byId('prepare-zip').textContent = 'Собрать ZIP (' + count + ')';
  byId('prepare-zip').disabled = !count || Boolean(batch.archiveJob);
  const link = byId('download-zip');
  link.hidden = !batch.archiveURL;
  if (batch.archiveURL) {
    link.href = batch.archiveURL;
    link.download = batch.archiveName;
  } else link.removeAttribute('href');
}

function showResult() {
  const batch = selected?.result;
  byId('result').hidden = !batch;
  const list = byId('result-files');
  list.replaceChildren();
  if (!batch) { clearPreview(resultPreview); return; }
  const multi = Boolean(batch.archiveName);
  byId('result-title').textContent = multi ? 'Файлы результата (' + batch.files.length + ')' : 'Результат';
  list.hidden = !multi;
  if (multi) {
    for (const [index, file] of batch.files.entries()) {
      const row = document.createElement('li');
      const open = document.createElement('button');
      open.type = 'button';
      open.textContent = file.name;
      open.setAttribute('aria-current', String(index === batch.active));
      open.onclick = () => {
        batch.active = index;
        for (const button of list.querySelectorAll('button')) button.setAttribute('aria-current', String(button === open));
        showActiveResult();
      };
      const label = document.createElement('label');
      label.className = 'zip-choice';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = batch.checked.has(index);
      box.setAttribute('aria-label', 'Добавить в ZIP: ' + file.name);
      box.onchange = () => {
        if (box.checked) batch.checked.add(index);
        else batch.checked.delete(index);
        invalidateArchive(batch);
        byId('zip-status').textContent = '';
        updateArchiveControls();
      };
      label.append(box, 'В ZIP');
      row.append(open, label);
      list.append(row);
    }
  }
  byId('zip-status').textContent = '';
  updateArchiveControls();
  showActiveResult();
}

function showActiveResult() {
  const batch = selected.result;
  const file = activeResult();
  if (batch.fileURL) URL.revokeObjectURL(batch.fileURL);
  batch.fileURL = URL.createObjectURL(file);
  byId('result-name').textContent = file.name;
  const download = byId('download');
  download.href = batch.fileURL;
  download.download = file.name;
  download.setAttribute('aria-label', 'Скачать ' + file.name);
  const canShare = navigator.canShare?.({ files: [file] });
  byId('share').hidden = !canShare;
  const photo = ['jpg', 'png'].includes(extension(file));
  const video = ['mp4', 'mov'].includes(extension(file));
  byId('save-hint').textContent = canShare ?
    photo ? 'На iPhone выберите «Сохранить изображение», чтобы добавить фото в «Фото».' :
    video ? 'На iPhone выберите «Сохранить видео», чтобы добавить ролик в «Фото».' :
    'На iPhone выберите «Сохранить в Файлы».' :
    'Используйте «Скачать», чтобы сохранить файл.';
  void showPreview(resultPreview, file);
}

function updateControls() {
  const active = operation?.item === selected && Boolean(operation);
  byId('convert').disabled = Boolean(operation);
  format.disabled = active;
  trimFields.disabled = active;
  byId('cancel').hidden = !active;
  byId('progress').hidden = !active;
  if (active && operation.value > 0) byId('progress').value = operation.value;
  else byId('progress').removeAttribute('value');
}

function formatClock(seconds, fractional = false) {
  const scaled = fractional ? Math.round(seconds * 1e6) : Math.floor(seconds) * 1e6;
  const whole = Math.floor(scaled / 1e6);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor(whole / 60) % 60;
  const remainder = String(whole % 60).padStart(2, '0');
  const decimal = String(scaled % 1e6).padStart(6, '0').replace(/0+$/, '');
  const clock = hours ? hours + ':' + String(minutes).padStart(2, '0') + ':' + remainder : minutes + ':' + remainder;
  return decimal ? clock + ',' + decimal : clock;
}

function showTrimDuration(item) {
  const duration = Number.isFinite(item.duration) ? formatClock(item.duration, true) : '';
  trimEnd.placeholder = duration || 'До конца';
  byId('trim-duration').textContent = duration ? 'Длительность исходника: ' + duration : '';
}

function connectTrimPlayer(item, player, signal) {
  trimPlayer = player;
  byId('trim-player').hidden = false;
  const update = () => {
    if (signal.aborted) return;
    if (Number.isFinite(player.duration)) {
      item.duration = player.duration;
      showTrimDuration(item);
    }
    const ready = player.readyState >= 1 && !player.error && Number.isFinite(player.currentTime);
    if (ready) trimPosition.textContent = 'Позиция ' + formatClock(player.currentTime);
    markStart.disabled = markEnd.disabled = !ready || !player.paused || player.seeking;
  };
  for (const event of ['loadedmetadata', 'durationchange', 'timeupdate', 'pause', 'play', 'seeking', 'seeked', 'error']) {
    player.addEventListener(event, update, { signal });
  }
  update();
}

function setTrimTime(field, value, movePlayer) {
  if (!selected || !Number.isFinite(value)) return;
  const duration = selected.duration;
  value = Math.max(0, Math.min(value, Number.isFinite(duration) ? duration : Infinity));
  const start = parseMediaTime(trimStart.value) ?? 0;
  const end = parseMediaTime(trimEnd.value) ?? duration;
  if ((field === 'start' && value >= end) || (field === 'end' && value <= start)) {
    trimError.textContent = 'Конец должен быть позже начала.';
    return;
  }
  const input = field === 'start' ? trimStart : trimEnd;
  input.value = formatClock(value, true);
  trimError.textContent = '';
  rememberTrim();
  if (movePlayer && trimPlayer?.paused && trimPlayer.readyState >= 1) trimPlayer.currentTime = value;
}

markStart.onclick = () => setTrimTime('start', Math.floor(trimPlayer.currentTime), false);
markEnd.onclick = () => {
  const cursor = trimPlayer.currentTime;
  const start = parseMediaTime(trimStart.value) ?? 0;
  const whole = Math.floor(cursor);
  setTrimTime('end', whole <= start || trimPlayer.ended ? cursor : whole, false);
};
for (const button of trimFields.querySelectorAll('[data-trim-field]')) {
  button.onclick = () => {
    const field = button.dataset.trimField;
    const input = field === 'start' ? trimStart : trimEnd;
    const time = parseMediaTime(input.value);
    const base = time ?? (field === 'start' ? 0 : selected.duration ?? trimPlayer?.currentTime ?? 0);
    if (!Number.isFinite(base)) { trimError.textContent = 'Введите время, например 1:20.'; return; }
    setTrimTime(field, base + Number(button.dataset.step), true);
  };
}

function select(item) {
  selected = item;
  trimPlayer = undefined;
  byId('trim-player').hidden = true;
  trimPosition.textContent = 'Позиция 0:00';
  trimError.textContent = '';
  updateQueue();
  detail.hidden = !item;
  if (!item) {
    clearPreview(preview);
    clearPreview(resultPreview);
    return;
  }
  byId('file-name').textContent = item.file.name + ' · ' + new Intl.NumberFormat('ru', {
    style: 'unit', unit: 'megabyte', maximumFractionDigits: 2
  }).format(item.file.size / 1e6);
  trimFields.hidden = !['Аудио', 'Видео'].includes(category(item.file));
  trimStart.value = item.trimStart || '';
  trimEnd.value = item.trimEnd || '';
  showTrimDuration(item);
  void showPreview(preview, item.file, (player, signal) => connectTrimPlayer(item, player, signal));
  const targets = formats(item.file);
  format.replaceChildren(...targets.map(ext => new Option(formatLabel(ext), ext)));
  if (item.target) format.value = item.target;
  byId('format-hint').textContent = formatHint(item.file, format.value);
  byId('conversion').hidden = !targets.length;
  if (!targets.length) status.textContent = 'Для выбранного файла нет доступных форматов результата.';
  showResult();
  updateControls();
}

function addFiles(files) {
  const added = Array.from(files, file => ({ file }));
  items.push(...added);
  status.textContent = '';
  if (added.length) select(added[0]);
}
byId('pick').onclick = () => byId('files').click();
byId('files').onchange = event => {
  addFiles(event.target.files);
  event.target.value = '';
};
document.addEventListener('dragover', event => {
  if (event.dataTransfer.types.includes('Files')) event.preventDefault();
});
document.addEventListener('drop', event => {
  if (!event.dataTransfer.files.length) return;
  event.preventDefault();
  addFiles(event.dataTransfer.files);
});
format.onchange = () => {
  if (!selected) return;
  selected.target = format.value;
  byId('format-hint').textContent = formatHint(selected.file, format.value);
};
function rememberTrim() {
  if (!selected) return;
  selected.trimStart = trimStart.value;
  selected.trimEnd = trimEnd.value;
}
trimStart.oninput = trimEnd.oninput = () => {
  trimError.textContent = '';
  rememberTrim();
};
for (const input of [trimStart, trimEnd]) {
  input.addEventListener('blur', () => {
    const time = parseMediaTime(input.value);
    if (!Number.isFinite(time)) return;
    input.value = formatClock(time, true);
    rememberTrim();
  });
}
byId('conversion').onsubmit = async event => {
  event.preventDefault();
  if (operation || !selected || !format.value) return;
  const item = selected;
  const target = item.target = format.value;
  rememberTrim();
  const trim = trimFields.hidden ? undefined : { start: item.trimStart, end: item.trimEnd, sourceDuration: item.duration };
  trimError.textContent = '';
  const controller = new AbortController();
  operation = { item, controller, value: 0 };
  const { signal } = controller;
  status.textContent = 'Конвертация · ' + item.file.name;
  updateControls();
  try {
    const result = await convert(item.file, target, signal, (value, message) => {
      if (message) status.textContent = message;
      operation.value = value;
      if (selected === item) updateControls();
    }, trim);
    disposeResult(item.result);
    item.result = { ...result, active: 0, checked: new Set(result.files.keys()) };
    status.textContent = 'Готово · ' + (result.archiveName ? 'Файлов: ' + result.files.length : result.files[0].name);
    if (selected === item) showResult();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    status.textContent = signal.aborted ? 'Конвертация отменена.' : 'Ошибка · ' + message;
    if (trim && !signal.aborted && selected === item) trimError.textContent = message;
  } finally {
    operation = undefined;
    updateControls();
  }
};
byId('cancel').onclick = () => operation?.controller.abort();
byId('share').onclick = async () => {
  const file = activeResult();
  if (!file) return;
  try {
    await navigator.share({ files: [file] });
  } catch (error) {
    if (error.name !== 'AbortError') status.textContent = 'Системное меню недоступно для этого файла. Используйте «Скачать».';
  }
};

byId('toggle-zip-selection').onclick = () => {
  const batch = selected.result;
  const checkAll = batch.checked.size !== batch.files.length;
  batch.checked = new Set(checkAll ? batch.files.keys() : []);
  for (const box of byId('result-files').querySelectorAll('input')) box.checked = checkAll;
  invalidateArchive(batch);
  byId('zip-status').textContent = '';
  updateArchiveControls();
};
byId('prepare-zip').onclick = async () => {
  const batch = selected?.result;
  if (!batch?.checked.size || batch.archiveJob) return;
  invalidateArchive(batch);
  const controller = new AbortController();
  batch.archiveJob = controller;
  byId('zip-status').textContent = 'Собираю архив…';
  updateArchiveControls();
  try {
    const files = batch.files.filter((_, index) => batch.checked.has(index));
    const zip = await makeResultArchive(files, batch.archiveName, controller.signal);
    abortCheck(controller.signal);
    batch.archiveURL = URL.createObjectURL(zip);
    if (selected?.result === batch) byId('zip-status').textContent = 'Архив готов.';
  } catch (error) {
    if (!controller.signal.aborted && selected?.result === batch) byId('zip-status').textContent = error.message || 'Не удалось собрать архив.';
  } finally {
    if (batch.archiveJob === controller) batch.archiveJob = undefined;
    if (selected?.result === batch) updateArchiveControls();
  }
};

for (const [label, [inputs, outputs]] of catalog) {
  const paragraph = document.createElement('p');
  const title = document.createElement('strong');
  title.textContent = label;
  paragraph.append(title, ' · ' + inputs.toUpperCase().replaceAll(' ', ', ') + ' → ' + outputs.toUpperCase().replaceAll(' ', ', ') + (label === 'Документы' ? ' · OCR и экспорт изображений из PDF' : ''));
  byId('formats').append(paragraph);
}
window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); installPrompt = event; });
window.addEventListener('appinstalled', () => { byId('install').hidden = true; });
byId('install').hidden = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
byId('install').onclick = async () => {
  if (!installPrompt) { byId('installation').showModal(); return; }
  const prompt = installPrompt;
  installPrompt = undefined;
  await prompt.prompt();
};
if ('serviceWorker' in navigator) {
  const workers = navigator.serviceWorker;
  let controller = workers.controller;
  workers.addEventListener('controllerchange', () => {
    const next = workers.controller;
    const updated = controller && next && controller !== next;
    controller = next;
    if (!updated) return;
    if (!items.length && !operation) location.reload();
    else byId('update-notice').hidden = false;
  });
  byId('apply-update').onclick = () => {
    if (operation) { status.textContent = 'Дождитесь окончания конвертации, чтобы обновить приложение.'; return; }
    location.reload();
  };
  void workers.register('./sw.js', { updateViaCache: 'none' }).then(registration => {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void registration.update().catch(() => {});
    });
  }).catch(() => {
    status.textContent = 'Автономный режим недоступен. Конвертация возможна при подключении к сети.';
  });
}
updateQueue();
