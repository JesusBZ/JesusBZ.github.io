const ENC = new TextEncoder();
const DOS_TIME = 0x0000;
const DOS_DATE = 0x0021; // 1980-01-01

const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function escapeXml(str) {
  return String(str)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function sanitizeSheetName(raw, usedNames, fallbackIdx = 1) {
  let base = String(raw ?? '')
    .replace(/[\x00-\x1F]/g, '')
    .replace(/[\[\]:*?\/\\]/g, '_')
    .replace(/^'+|'+$/g, '')
    .trim();
  if (!base) base = `Sheet${fallbackIdx}`;
  base = base.slice(0, 31).trim() || `Sheet${fallbackIdx}`;

  let candidate = base;
  let n = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    const suffix = ` (${n})`;
    candidate = base.slice(0, Math.max(1, 31 - suffix.length)).trim() + suffix;
    n += 1;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

function colRef(colIdx) {
  let n = colIdx + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function encodeCell(ref, val, isHeader) {
  if (val == null || val === '') return '';
  const styleAttr = isHeader ? ' s="1"' : '';
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return '';
    return `<c r="${ref}"${styleAttr}><v>${val}</v></c>`;
  }
  if (typeof val === 'boolean') {
    return `<c r="${ref}"${styleAttr} t="b"><v>${val ? 1 : 0}</v></c>`;
  }
  const clean = escapeXml(String(val));
  const preserve = /^\s|\s$/.test(clean) ? ' xml:space="preserve"' : '';
  return `<c r="${ref}"${styleAttr} t="inlineStr"><is><t${preserve}>${clean}</t></is></c>`;
}

function buildWorksheetXml(rows) {
  const safeRows = Array.isArray(rows) ? rows : [];
  const parts = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
  ];
  for (let r = 0; r < safeRows.length; r += 1) {
    const row = Array.isArray(safeRows[r]) ? safeRows[r] : [];
    const rNum = r + 1;
    let cellsXml = '';
    for (let c = 0; c < row.length; c += 1) {
      cellsXml += encodeCell(`${colRef(c)}${rNum}`, row[c], r === 0);
    }
    if (cellsXml) {
      parts.push(`<row r="${rNum}">${cellsXml}</row>`);
    }
  }
  parts.push('</sheetData></worksheet>');
  return parts.join('');
}

function buildStoreZip(entries) {
  let totalSize = 0;
  const prepared = entries.map((e) => {
    const nameBytes = ENC.encode(e.name);
    const dataBytes = typeof e.data === 'string' ? ENC.encode(e.data) : e.data;
    const sum = crc32(dataBytes);
    const localSize = 30 + nameBytes.length + dataBytes.length;
    const cdSize = 46 + nameBytes.length;
    const rec = { nameBytes, dataBytes, crc: sum, offset: totalSize, cdSize };
    totalSize += localSize;
    return rec;
  });

  const cdStart = totalSize;
  let cdLength = 0;
  for (const r of prepared) cdLength += r.cdSize;
  const eocdSize = 22;

  const buf = new Uint8Array(cdStart + cdLength + eocdSize);
  const view = new DataView(buf.buffer);

  // Local file headers + file bytes
  let pos = 0;
  for (const r of prepared) {
    view.setUint32(pos, 0x04034b50, true);
    view.setUint16(pos + 4, 20, true);
    view.setUint16(pos + 6, 0x0800, true);
    view.setUint16(pos + 8, 0, true);
    view.setUint16(pos + 10, DOS_TIME, true);
    view.setUint16(pos + 12, DOS_DATE, true);
    view.setUint32(pos + 14, r.crc, true);
    view.setUint32(pos + 18, r.dataBytes.length, true);
    view.setUint32(pos + 22, r.dataBytes.length, true);
    view.setUint16(pos + 26, r.nameBytes.length, true);
    view.setUint16(pos + 28, 0, true);
    buf.set(r.nameBytes, pos + 30);
    buf.set(r.dataBytes, pos + 30 + r.nameBytes.length);
    pos += 30 + r.nameBytes.length + r.dataBytes.length;
  }

  // Central directory headers
  for (const r of prepared) {
    view.setUint32(pos, 0x02014b50, true);
    view.setUint16(pos + 4, 20, true);
    view.setUint16(pos + 6, 20, true);
    view.setUint16(pos + 8, 0x0800, true);
    view.setUint16(pos + 10, 0, true);
    view.setUint16(pos + 12, DOS_TIME, true);
    view.setUint16(pos + 14, DOS_DATE, true);
    view.setUint32(pos + 16, r.crc, true);
    view.setUint32(pos + 20, r.dataBytes.length, true);
    view.setUint32(pos + 24, r.dataBytes.length, true);
    view.setUint16(pos + 28, r.nameBytes.length, true);
    view.setUint16(pos + 30, 0, true);
    view.setUint16(pos + 32, 0, true);
    view.setUint16(pos + 34, 0, true);
    view.setUint16(pos + 36, 0, true);
    view.setUint32(pos + 38, 0, true);
    view.setUint32(pos + 42, r.offset, true);
    buf.set(r.nameBytes, pos + 46);
    pos += 46 + r.nameBytes.length;
  }

  // End of central directory
  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 4, 0, true);
  view.setUint16(pos + 6, 0, true);
  view.setUint16(pos + 8, prepared.length, true);
  view.setUint16(pos + 10, prepared.length, true);
  view.setUint32(pos + 12, cdLength, true);
  view.setUint32(pos + 16, cdStart, true);
  view.setUint16(pos + 20, 0, true);

  return buf;
}

export function buildXlsx(sheets) {
  const input = Array.isArray(sheets) && sheets.length > 0
    ? sheets
    : [{ name: 'Data', rows: [] }];

  const usedNames = new Set();
  const normSheets = input.map((sh, i) => ({
    name: sanitizeSheetName(sh?.name, usedNames, i + 1),
    rows: Array.isArray(sh?.rows) ? sh.rows : []
  }));

  const contentTypes = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
    ...normSheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`),
    '</Types>'
  ].join('');

  const rootRels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>';

  const workbookXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>',
    ...normSheets.map((sh, i) => `<sheet name="${escapeXml(sh.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`),
    '</sheets></workbook>'
  ].join('');

  const wbRels = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    ...normSheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`),
    `<Relationship Id="rId${normSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
    '</Relationships>'
  ].join('');

  const stylesXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
    '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
    '</styleSheet>';

  const entries = [
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: wbRels },
    { name: 'xl/styles.xml', data: stylesXml },
    ...normSheets.map((sh, i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: buildWorksheetXml(sh.rows)
    }))
  ];

  return buildStoreZip(entries);
}
