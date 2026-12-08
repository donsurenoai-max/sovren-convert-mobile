export function markupText(source, bodyOnly = false) {
  const template = document.createElement('template');
  const html = bodyOnly ? source.match(/<body\b[^>]*>([\s\S]*?)<\/body\s*>/i)?.[1] || source : source;
  template.innerHTML = html;
  const fragment = template.content;
  fragment.querySelectorAll('script,style,template,noscript,head,title,iframe,object').forEach(node => node.remove());
  fragment.querySelectorAll('br, p, div, li, tr, h1, h2, h3, h4, h5, h6').forEach(node => node.after('\n'));
  fragment.querySelectorAll('td,th').forEach(node => node.after('\t'));
  return fragment.textContent.replace(/[ \t]+\n/g, '\n').trim();
}

export function readRtf(source) {
  const output = [];
  const stack = [];
  let state = { hidden: false, fallback: 1, codePage: 1252 };
  let skip = 0;
  let decoder = new TextDecoder('windows-1252');
  let encoded = [];
  const flush = () => {
    if (encoded.length && !state.hidden) output.push(decoder.decode(Uint8Array.from(encoded)));
    encoded = [];
  };
  const emit = value => {
    if (skip) { skip--; return; }
    if (!state.hidden) output.push(value);
  };
  const setCodePage = value => {
    try { decoder = new TextDecoder('windows-' + value); }
    catch { decoder = new TextDecoder('windows-1252'); }
  };
  const hiddenGroups = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'header', 'footer', 'listtable', 'listoverridetable', 'themedata', 'datastore', 'fldinst']);
  const tokens = /[{}]|\\(?:'[0-9a-f]{2}|[a-z]+-?\d* ?|[^\r\n])|[^{}\\\r\n]+/gi;
  for (const match of source.matchAll(tokens)) {
    const token = match[0];
    if (/^\\'[0-9a-f]{2}$/i.test(token)) {
      if (skip) skip--;
      else if (!state.hidden) encoded.push(parseInt(token.slice(2), 16));
      continue;
    }
    flush();
    if (token === '{') { stack.push(state); state = { ...state }; }
    else if (token === '}') {
      const previous = stack.pop();
      if (previous) { if (state.codePage !== previous.codePage) setCodePage(previous.codePage); state = previous; }
    } else if (token === '\\*') state.hidden = true;
    else if (!token.startsWith('\\')) {
      if (!state.hidden) output.push(token.slice(skip));
      skip = Math.max(0, skip - token.length);
    } else if (token.length === 2) {
      const symbol = { '\\':'\\', '{':'{', '}':'}', '~':'\u00a0', '_':'‑' }[token[1]];
      if (symbol) emit(symbol);
    } else {
      const [, command, argument] = /^\\([a-z]+)(-?\d*)/i.exec(token) || [];
      if (hiddenGroups.has(command)) state.hidden = true;
      if (command === 'ansicpg') { state.codePage = Number(argument); setCodePage(state.codePage); }
      if (command === 'uc') state.fallback = Math.max(0, Number(argument));
      if (command === 'u') {
        if (!state.hidden) output.push(String.fromCharCode(Number(argument) & 0xffff));
        skip = state.fallback;
      }
      if (command === 'par' || command === 'line' || command === 'row') emit('\n');
      if (command === 'tab' || command === 'cell') emit('\t');
      if (command === 'emdash') emit('—');
      if (command === 'endash') emit('–');
      if (command === 'bullet') emit('•');
    }
  }
  flush();
  return output.join('').trim();
}

export function readDelimited(text, delimiter) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  text = text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && !cell) quoted = true;
    else if (char === delimiter || char === '\n') {
      row.push(cell);
      cell = '';
      if (char === '\n') { rows.push(row); row = []; }
    } else cell += char;
  }
  if (row.length || cell || !rows.length) rows.push([...row, cell]);
  return rows;
}
