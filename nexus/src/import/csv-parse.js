export function detectDelimiter(headerLine) {
  let commas = 0;
  let semis = 0;
  let inQ = false;
  for (let i = 0; i < headerLine.length; i += 1) {
    const ch = headerLine[i];
    if (ch === '"') {
      if (inQ && headerLine[i + 1] === '"') i += 1;
      else inQ = !inQ;
    } else if (!inQ) {
      if (ch === ',') commas += 1;
      else if (ch === ';') semis += 1;
    }
  }
  return semis > commas ? ';' : ',';
}

export function splitSingleCsvLine(line, sep) {
  const out = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQ && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQ = !inQ;
      }
    } else if (ch === sep && !inQ) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export function createRfc4180Parser(options = {}) {
  const onHeaders = options.onHeaders || null;
  const onRow = options.onRow || null;

  let headerBuf = '';
  let headerInQ = false;
  let headerPrevQ = false;
  let delimiter = null;
  let inQuotes = false;
  let justClosedQuote = false;
  let field = '';
  let row = [];
  let headers = null;
  let sawCr = false;

  const flushField = () => {
    row.push(field.trim());
    field = '';
    justClosedQuote = false;
  };

  const finalizeHeaderLine = () => {
    const trimmed = headerBuf.trim();
    headerBuf = '';
    headerInQ = false;
    headerPrevQ = false;
    if (!trimmed) return;
    delimiter = detectDelimiter(trimmed);
    const parsed = splitSingleCsvLine(trimmed, delimiter).map((h, idx) => h || ('Col_' + (idx + 1)));
    if (parsed.length > 0 && parsed[0].charCodeAt(0) === 0xFEFF) {
      parsed[0] = parsed[0].slice(1).trim() || 'Col_1';
    }
    headers = parsed;
    if (onHeaders) onHeaders(headers);
  };

  const emitRow = () => {
    const isEmpty = row.length === 1 && row[0] === '';
    const current = row;
    row = [];
    if (!isEmpty && onRow) onRow(current);
  };

  function feed(chunkStr) {
    const s = chunkStr;
    for (let i = 0; i < s.length; i += 1) {
      const ch = s[i];

      if (sawCr) {
        sawCr = false;
        if (ch === '\n') continue;
      }

      if (!headers) {
        if (headerInQ) {
          headerBuf += ch;
          if (ch === '"') {
            if (i + 1 < s.length) {
              if (s[i + 1] === '"') {
                headerBuf += '"';
                i += 1;
              } else {
                headerInQ = false;
              }
            } else {
              headerPrevQ = true;
              headerInQ = false;
            }
          }
          continue;
        }
        if (headerPrevQ) {
          headerPrevQ = false;
          if (ch === '"') {
            headerBuf += ch;
            headerInQ = true;
            continue;
          }
        }
        if (ch === '"') {
          headerInQ = true;
          headerBuf += ch;
          continue;
        }
        if (ch === '\r') {
          sawCr = true;
          finalizeHeaderLine();
          continue;
        }
        if (ch === '\n') {
          finalizeHeaderLine();
          continue;
        }
        headerBuf += ch;
        continue;
      }

      if (inQuotes) {
        if (ch === '"') {
          if (i + 1 < s.length) {
            if (s[i + 1] === '"') {
              field += '"';
              i += 1;
            } else {
              inQuotes = false;
            }
          } else {
            justClosedQuote = true;
            inQuotes = false;
          }
        } else {
          field += ch;
        }
        continue;
      }

      if (justClosedQuote) {
        justClosedQuote = false;
        if (ch === '"') {
          field += '"';
          inQuotes = true;
          continue;
        }
      }

      if (ch === '"') {
        inQuotes = true;
      } else if (ch === delimiter) {
        flushField();
      } else if (ch === '\r') {
        flushField();
        sawCr = true;
        emitRow();
      } else if (ch === '\n') {
        flushField();
        emitRow();
      } else {
        field += ch;
      }
    }
  }

  function finish() {
    if (!headers && headerBuf.length > 0) {
      finalizeHeaderLine();
    } else if (headers && (field.length > 0 || row.length > 0 || inQuotes)) {
      flushField();
      emitRow();
    }
    return headers;
  }

  return { feed, finish };
}

export function parseCsvText(text) {
  if (!text || typeof text !== 'string') return null;
  let headers = null;
  const rows = [];
  const parser = createRfc4180Parser({
    onHeaders: (h) => {
      headers = h;
    },
    onRow: (cells) => {
      const obj = {};
      for (let idx = 0; idx < headers.length; idx += 1) {
        obj[headers[idx]] = cells[idx] !== undefined ? cells[idx] : '';
      }
      rows.push(obj);
    }
  });
  parser.feed(text);
  parser.finish();
  if (!headers || rows.length === 0) return null;
  return { headers, rows };
}

export async function parseCsvStreamToArrays(stream, onProgress = null, totalBytes = 0) {
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8');
  let headers = null;
  const rowsArray = [];
  let bytesRead = 0;

  const parser = createRfc4180Parser({
    onHeaders: (h) => {
      headers = h;
    },
    onRow: (cells) => {
      rowsArray.push(cells);
    }
  });

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytesRead += value.byteLength;
    const textChunk = decoder.decode(value, { stream: true });
    parser.feed(textChunk);
    if (onProgress && totalBytes > 0) {
      onProgress(Math.min(1, bytesRead / totalBytes), rowsArray.length);
    }
  }
  const tail = decoder.decode();
  if (tail) parser.feed(tail);
  parser.finish();

  if (!headers || rowsArray.length === 0) return null;
  return { headers, rowsArray };
}
