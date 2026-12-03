/**
 * Lightweight, zero-dependency Excel exporter for Reports.
 * Generates genuine Office Open XML (.xlsx) workbooks (valid ZIP + XML)
 * and properly styled/escaped HTML spreadsheets (.xls) with auto column widths
 * and text wrapping so headers and long text are never clipped.
 */

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function colLetter(idx) {
  let s = '';
  let n = idx + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function formatCellText(val) {
  if (typeof val === 'object' && val !== null) {
    return String(val.statusText || val.duration || '');
  }
  if (val === true) return 'True';
  if (val === false) return 'False';
  return String(val ?? '');
}

/**
 * Compute per-column display widths (in Excel character units) so every header
 * and cell value has comfortable width without excessive single-column sprawl.
 */
function computeColumnWidths(cols, rows) {
  return cols.map((c) => {
    let maxLen = (c.label || '').length;
    for (const r of rows) {
      const text = formatCellText(r[c.id]);
      for (const line of text.split(/\r?\n/)) {
        if (line.length > maxLen) maxLen = line.length;
      }
    }
    return Math.min(48, Math.max(14, maxLen + 4));
  });
}

/* ---------------- Pure-JS Stored ZIP Builder (valid PKZIP for .xlsx) ---------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function createZipBlob(entries, mimeType) {
  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, content } of entries) {
    const nameBytes = encoder.encode(name);
    const dataBytes = typeof content === 'string' ? encoder.encode(content) : content;
    const crc = crc32(dataBytes);
    const size = dataBytes.length;

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // STORE (uncompressed)
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, dataBytes);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + dataBytes.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return new Blob([...localParts, ...centralParts, eocd], { type: mimeType });
}

/* ---------------- OpenXML (.xlsx) Generator ---------------- */

export function buildXlsxBlob({ reportName, folderName = 'Complaint Management Reports', createdBy = '', isFormatted = true, cols, rows }) {
  const widths = computeColumnWidths(cols, rows);
  const colsXml = widths
    .map((w, idx) => `<col min="${idx + 1}" max="${idx + 1}" width="${w}" customWidth="1"/>`)
    .join('');

  const sheetRows = [];
  let rowNum = 1;

  const inlineCell = (colIdx, rIdx, text, styleIdx) =>
    `<c r="${colLetter(colIdx)}${rIdx}" t="inlineStr" s="${styleIdx}"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;

  const numericCell = (colIdx, rIdx, numVal, styleIdx) =>
    `<c r="${colLetter(colIdx)}${rIdx}" s="${styleIdx}"><v>${numVal}</v></c>`;

  if (isFormatted) {
    sheetRows.push(`<row r="${rowNum}" ht="24" customHeight="1">${inlineCell(0, rowNum, reportName || 'Report', 3)}</row>`);
    rowNum += 1;
    sheetRows.push(`<row r="${rowNum}">${inlineCell(0, rowNum, `Total Records: ${rows.length}`, 0)}${inlineCell(1, rowNum, `Folder: ${folderName}`, 0)}${createdBy ? inlineCell(2, rowNum, `Created By: ${createdBy}`, 0) : ''}</row>`);
    rowNum += 2; // blank spacer row
  }

  // Table header row (style 1: bold, shaded, left-aligned, wrapped, bordered)
  const headerCells = cols.map((c, idx) => inlineCell(idx, rowNum, c.label || c.id, 1)).join('');
  sheetRows.push(`<row r="${rowNum}" ht="28" customHeight="1">${headerCells}</row>`);
  rowNum += 1;

  // Data rows (style 2: wrapped, top-left aligned, bordered; style 4: numeric bordered)
  for (const r of rows) {
    const cells = cols
      .map((c, idx) => {
        const raw = r[c.id];
        if (c.type === 'number' && raw !== '' && raw !== null && raw !== undefined && !Number.isNaN(Number(raw))) {
          return numericCell(idx, rowNum, Number(raw), 4);
        }
        return inlineCell(idx, rowNum, formatCellText(raw), 2);
      })
      .join('');
    sheetRows.push(`<row r="${rowNum}">${cells}</row>`);
    rowNum += 1;
  }

  if (isFormatted) {
    const grandCells = cols
      .map((c, idx) => {
        if (idx === 0) return inlineCell(idx, rowNum, `Grand Total (${rows.length} records)`, 1);
        if (c.id === 'd1ToD3WorkingDays' || c.id === 'totalDaysTaken') {
          const sum = rows.reduce((acc, item) => acc + (Number(item[c.id]) || 0), 0);
          return numericCell(idx, rowNum, sum, 1);
        }
        return inlineCell(idx, rowNum, '', 1);
      })
      .join('');
    sheetRows.push(`<row r="${rowNum}" ht="22" customHeight="1">${grandCells}</row>`);
  }

  const sheetXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<cols>${colsXml}</cols>` +
    `<sheetData>${sheetRows.join('')}</sheetData>` +
    `</worksheet>`;

  const stylesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<fonts count="3">` +
    `<font><sz val="11"/><name val="Calibri"/></font>` +
    `<font><b/><sz val="11"/><name val="Calibri"/></font>` +
    `<font><b/><sz val="14"/><name val="Calibri"/></font>` +
    `</fonts>` +
    `<fills count="3">` +
    `<fill><patternFill patternType="none"/></fill>` +
    `<fill><patternFill patternType="gray125"/></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/></patternFill></fill>` +
    `</fills>` +
    `<borders count="2">` +
    `<border><left/><right/><top/><bottom/><diagonal/></border>` +
    `<border><left style="thin"><color rgb="FFCBD5E1"/></left><right style="thin"><color rgb="FFCBD5E1"/></right><top style="thin"><color rgb="FFCBD5E1"/></top><bottom style="thin"><color rgb="FFCBD5E1"/></bottom><diagonal/></border>` +
    `</borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="5">` +
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
    `<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>` +
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>` +
    `<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>` +
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>` +
    `</cellXfs>` +
    `</styleSheet>`;

  const contentTypesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    `</Types>`;

  const rootRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`;

  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets><sheet name="Report" sheetId="1" r:id="rId1"/></sheets>` +
    `</workbook>`;

  const workbookRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `</Relationships>`;

  return createZipBlob(
    [
      { name: '[Content_Types].xml', content: contentTypesXml },
      { name: '_rels/.rels', content: rootRelsXml },
      { name: 'xl/workbook.xml', content: workbookXml },
      { name: 'xl/_rels/workbook.xml.rels', content: workbookRelsXml },
      { name: 'xl/styles.xml', content: stylesXml },
      { name: 'xl/worksheets/sheet1.xml', content: sheetXml },
    ],
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
}

/* ---------------- Legacy Excel (.xls HTML with widths, wrap & escaping) ---------------- */

export function buildXlsHtmlBlob({ reportName, isFormatted = true, cols, rows }) {
  const widths = computeColumnWidths(cols, rows);
  const colTags = widths
    .map((w) => `<col style="width:${Math.round(w * 7.5 + 14)}px; mso-width-source:userset;" />`)
    .join('');

  const headerRow = cols
    .map(
      (c, idx) =>
        `<th style="border:1px solid #cbd5e1; padding:6px 8px; background:#f1f5f9; font-weight:bold; text-align:left; vertical-align:middle; white-space:normal; word-wrap:break-word; width:${Math.round(
          widths[idx] * 7.5 + 14,
        )}px;">${escapeHtml(c.label || c.id)}</th>`,
    )
    .join('');

  const bodyRows = rows
    .map(
      (r) =>
        `<tr>${cols
          .map((c) => {
            const text = formatCellText(r[c.id]);
            const align = c.type === 'number' ? 'right' : 'left';
            const numFmt = c.type === 'number' ? '' : ` mso-number-format:'\\@';`;
            return `<td style="border:1px solid #d2d2d2; padding:6px 8px; text-align:${align}; vertical-align:top; white-space:normal; word-wrap:break-word;${numFmt}">${escapeHtml(
              text,
            )}</td>`;
          })
          .join('')}</tr>`,
    )
    .join('');

  const totalRow = isFormatted
    ? `<tr>${cols
        .map((c, idx) => {
          if (idx === 0) {
            return `<td style="border:1px solid #cbd5e1; padding:6px 8px; background:#f1f5f9; font-weight:bold; text-align:left;">Grand Total (${rows.length})</td>`;
          }
          if (c.id === 'd1ToD3WorkingDays' || c.id === 'totalDaysTaken') {
            const sum = rows.reduce((acc, item) => acc + (Number(item[c.id]) || 0), 0);
            return `<td style="border:1px solid #cbd5e1; padding:6px 8px; background:#f1f5f9; font-weight:bold; text-align:right;">${sum}</td>`;
          }
          return `<td style="border:1px solid #cbd5e1; padding:6px 8px; background:#f1f5f9;"></td>`;
        })
        .join('')}</tr>`
    : '';

  const headerSection = isFormatted
    ? `<h2 style="margin:0 0 6px 0;">${escapeHtml(reportName || 'Report')}</h2><p style="margin:0 0 10px 0;"><strong>Total Records:</strong> ${rows.length}</p>`
    : '';

  const html = `
    <html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">
    <head>
      <meta charset="utf-8" />
      <style>
        table { border-collapse: collapse; font-family: Calibri, Arial, sans-serif; font-size: 11pt; }
        th, td { mso-displayed-decimal-separator:"\\."; mso-displayed-thousand-separator:"\\,"; }
      </style>
    </head>
    <body>
      ${headerSection}
      <table border="1" cellpadding="6" cellspacing="0">
        <colgroup>${colTags}</colgroup>
        <thead><tr>${headerRow}</tr></thead>
        <tbody>${bodyRows}${totalRow}</tbody>
      </table>
    </body>
    </html>
  `;

  return new Blob(['\uFEFF', html], { type: 'application/vnd.ms-excel;charset=utf-8;' });
}
