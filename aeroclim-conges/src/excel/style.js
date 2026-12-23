'use strict';

// Mise en forme commune des fichiers Excel : logo, titre, en-têtes, lignes et totaux aux couleurs AEROCLIM.

const fs = require('node:fs');
const path = require('node:path');
const ExcelJS = require('exceljs');
const { clean } = require('../lib/text');

const LOGO_FILE = path.join(__dirname, '..', '..', 'public', 'img', 'logo.png');
const C = { red: 'FFCD2B29', yellow: 'FFFBED4E', black: 'FF1E1D1B', green: 'FF1B7A43', grey: 'FF55606A', line: 'FFD9E2E7', stripe: 'FFF5F8FA' };
const HEADER_ROW = 5;
const FONT = { name: 'Calibri', size: 11 };

/** Affiche un tiret à la place des zéros : la cellule vaut toujours 0, mais les vraies valeurs ressortent. */
const quietZero = (format) => `${format};-${format};"–"`;
const solid = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });

/**
 * Construit une feuille : titre, sous-titre, tableau et ligne de totaux.
 * @param {object} o
 * @param {{key: string, header: string, width: number, num?: string, wrap?: boolean, total?: boolean}[]} o.columns
 */
async function buildSheet({ sheetName, title, subtitle, subtitleColor = C.grey, columns, rows, frozenColumns = 2, totals = true, autoFilter = false }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'AEROCLIM – Gestion des congés';
  wb.created = new Date();
  const ws = wb.addWorksheet(sheetName, {
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9, margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.5, header: 0.2, footer: 0.2 } },
    headerFooter: { oddFooter: '&L&8AEROCLIM – Gestion des congés&R&8Page &P / &N' },
    views: [{ state: 'frozen', xSplit: frozenColumns, ySplit: HEADER_ROW }],
  });
  ws.pageSetup.printTitlesRow = `${HEADER_ROW}:${HEADER_ROW}`;
  ws.columns = columns.map((c) => ({ key: c.key, width: c.width }));
  const lastCol = columns.length;
  const titleCol = Math.min(4, lastCol);

  ws.mergeCells(1, titleCol, 1, lastCol);
  const t = ws.getCell(1, titleCol);
  t.value = title;
  t.font = { ...FONT, bold: true, size: 16, color: { argb: 'FFFFFFFF' } };
  t.fill = solid(C.red);
  t.alignment = { vertical: 'middle', indent: 1 };
  ws.getRow(1).height = 28;
  ws.getRow(2).height = 18;
  ws.getRow(3).height = 16;
  if (fs.existsSync(LOGO_FILE)) {
    ws.addImage(wb.addImage({ filename: LOGO_FILE, extension: 'png' }), { tl: { col: 0.1, row: 0.1 }, ext: { width: 215, height: 63 } });
  }
  ws.mergeCells(2, titleCol, 2, lastCol);
  ws.getCell(2, titleCol).value = subtitle;
  ws.getCell(2, titleCol).font = { ...FONT, bold: true, color: { argb: subtitleColor } };
  ws.mergeCells(3, titleCol, 3, lastCol);
  ws.getCell(3, titleCol).value = `Exporté le ${new Date().toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' })}`;
  ws.getCell(3, titleCol).font = { ...FONT, size: 9, color: { argb: C.grey } };

  const header = ws.getRow(HEADER_ROW);
  header.height = 46;
  columns.forEach((c, i) => {
    const cell = header.getCell(i + 1);
    cell.value = c.header;
    cell.font = { ...FONT, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = solid(C.black);
    cell.alignment = { wrapText: true, vertical: 'middle', horizontal: c.num ? 'center' : 'left' };
    cell.border = { bottom: { style: 'medium', color: { argb: C.red } } };
  });

  let r = HEADER_ROW + 1;
  for (const row of rows) {
    const line = ws.getRow(r);
    columns.forEach((c, i) => {
      const cell = line.getCell(i + 1);
      const v = row[c.key];
      cell.value = c.num ? (v === null || v === undefined ? null : Number(v)) : clean(v);
      if (c.num) cell.numFmt = quietZero(c.num);
      cell.font = i === 0 ? { ...FONT, bold: true } : FONT;
      cell.alignment = { horizontal: c.num ? 'center' : 'left', vertical: 'top', wrapText: Boolean(c.wrap) };
      cell.border = { bottom: { style: 'thin', color: { argb: C.line } } };
      if (r % 2 === 1) cell.fill = solid(C.stripe);
    });
    r++;
  }

  if (totals && rows.length) {
    const line = ws.getRow(r);
    columns.forEach((c, i) => {
      const cell = line.getCell(i + 1);
      if (i === 0) cell.value = 'TOTAL';
      if (c.num && c.total !== false) {
        const letter = ws.getColumn(i + 1).letter;
        // La valeur calculée est fournie avec la formule : elle s'affiche même dans les aperçus qui ne recalculent pas.
        const sum = Math.round(rows.reduce((s, row) => s + Number(row[c.key] || 0), 0) * 100) / 100;
        cell.value = { formula: `SUM(${letter}${HEADER_ROW + 1}:${letter}${r - 1})`, result: sum };
        cell.numFmt = quietZero(c.num);
        cell.alignment = { horizontal: 'center' };
      }
      cell.font = { ...FONT, bold: true };
      cell.fill = solid(C.yellow);
      cell.border = { top: { style: 'medium', color: { argb: C.black } } };
    });
  }
  if (autoFilter && rows.length) ws.autoFilter = { from: { row: HEADER_ROW, column: 1 }, to: { row: HEADER_ROW, column: lastCol } };
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function sendWorkbook(res, buffer, filename) {
  res.setHeader('Content-Type', XLSX_MIME);
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(buffer);
}

module.exports = { buildSheet, sendWorkbook, COLORS: C };
