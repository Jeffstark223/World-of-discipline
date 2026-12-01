'use strict';
/**
 * CSV export (opens correctly in Excel: UTF-8 with a BOM).
 * Cells that start with = + - @ (or tab/CR) are prefixed with ' so a spreadsheet can never run them as a
 * formula ("CSV injection"): important because participants and customers type their own text.
 */
function cell(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') v = JSON.stringify(v);
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function toCSV(columns, rows) {
  const head = columns.map((c) => cell(c.label)).join(',');
  const body = rows.map((r) => columns.map((c) => cell(typeof c.get === 'function' ? c.get(r) : r[c.key])).join(','));
  return '\ufeff' + [head, ...body].join('\r\n') + '\r\n';
}
function sendCSV(res, filename, columns, rows) {
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${filename.replace(/[^\w.\-]+/g, '_')}"`);
  res.send(toCSV(columns, rows));
}
module.exports = { toCSV, sendCSV, cell };
