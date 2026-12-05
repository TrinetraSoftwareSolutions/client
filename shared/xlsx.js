/**
 * TRN_XLSX: read and write .xlsx workbooks in the browser with no library.
 *
 * An .xlsx file is a ZIP of XML parts. Reading uses the platform DecompressionStream('deflate-raw') (Chrome 80+,
 * Firefox 113+, Safari 16.4+, Node 18+); writing uses CompressionStream when present and falls back to stored
 * (uncompressed) entries. Old binary .xls files are not supported: the caller should ask for .xlsx or .csv.
 */
var TRN_XLSX = (function () {
  'use strict';

  // ---------------------------------------------------------------------------------------------- zip
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(bytes) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function streamBytes(bytes, stream) {
    var body = new Blob([bytes]).stream().pipeThrough(stream);
    return new Response(body).arrayBuffer().then(function (ab) { return new Uint8Array(ab); });
  }
  function inflate(bytes) {
    if (typeof DecompressionStream === 'undefined') return Promise.reject(new Error('This browser cannot open .xlsx files (no DecompressionStream). Save the file as CSV.'));
    return streamBytes(bytes, new DecompressionStream('deflate-raw'));
  }
  /** Lists the entries of a ZIP and returns { name -> () => Promise<Uint8Array> }. */
  function readZip(buf) {
    var u8 = new Uint8Array(buf), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    var eocd = -1;
    for (var i = u8.length - 22; i >= Math.max(0, u8.length - 66000); i--) { if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; } }
    if (eocd < 0) throw new Error('Not an .xlsx file (no ZIP directory). Old .xls files must be saved as .xlsx or .csv.');
    var count = dv.getUint16(eocd + 10, true), off = dv.getUint32(eocd + 16, true), out = {};
    var dec = new TextDecoder();
    for (var e = 0; e < count; e++) {
      if (dv.getUint32(off, true) !== 0x02014b50) break;
      var method = dv.getUint16(off + 10, true), csize = dv.getUint32(off + 20, true);
      var nlen = dv.getUint16(off + 28, true), xlen = dv.getUint16(off + 30, true), clen = dv.getUint16(off + 32, true);
      var local = dv.getUint32(off + 42, true);
      var name = dec.decode(u8.subarray(off + 46, off + 46 + nlen));
      (function (method, local, csize) {
        out[name] = function () {
          var lnlen = dv.getUint16(local + 26, true), lxlen = dv.getUint16(local + 28, true);
          var start = local + 30 + lnlen + lxlen, data = u8.subarray(start, start + csize);
          if (method === 0) return Promise.resolve(data);
          if (method === 8) return inflate(data);
          return Promise.reject(new Error('Unsupported ZIP compression method ' + method));
        };
      })(method, local, csize);
      off += 46 + nlen + xlen + clen;
    }
    return out;
  }

  // ---------------------------------------------------------------------------------------------- read
  function xmlText(s) {
    return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/&#(\d+);/g, function (_, d) { return String.fromCharCode(+d); })
      .replace(/&#x([0-9a-f]+);/gi, function (_, h) { return String.fromCharCode(parseInt(h, 16)); }).replace(/&amp;/g, '&');
  }
  function colIndex(ref) {
    var m = /^([A-Z]+)/.exec(ref || ''), n = 0;
    if (!m) return -1;
    for (var i = 0; i < m[1].length; i++) n = n * 26 + (m[1].charCodeAt(i) - 64);
    return n - 1;
  }
  function textOf(xml) {
    var parts = [], re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g, m;
    while ((m = re.exec(xml))) parts.push(xmlText(m[1]));
    return parts.join('');
  }
  /**
   * Reads every worksheet. Resolves to [{ name, rows: [[cell strings]] }]. Numbers are returned as written in the
   * sheet (dates stay Excel serials, which TRN_CDR.parseDateTime understands).
   */
  function readWorkbook(arrayBuffer) {
    var zip;
    try { zip = readZip(arrayBuffer); } catch (e) { return Promise.reject(e); }
    var dec = new TextDecoder();
    function get(name) { return zip[name] ? zip[name]().then(function (b) { return dec.decode(b); }) : Promise.resolve(''); }
    return Promise.all([get('xl/workbook.xml'), get('xl/_rels/workbook.xml.rels'), get('xl/sharedStrings.xml')]).then(function (r) {
      var wb = r[0], rels = r[1], ssx = r[2];
      var shared = [], m, re = /<si>([\s\S]*?)<\/si>/g;
      while ((m = re.exec(ssx))) shared.push(textOf(m[1]));
      var relMap = {};
      re = /<Relationship\b[^>]*>/g;
      while ((m = re.exec(rels))) {
        var id = /Id="([^"]+)"/.exec(m[0]), target = /Target="([^"]+)"/.exec(m[0]);
        if (id && target) relMap[id[1]] = target[1].replace(/^\/?xl\//, '').replace(/^\//, '');
      }
      var sheets = [];
      re = /<sheet\b[^>]*>/g;
      while ((m = re.exec(wb))) {
        var nm = /name="([^"]*)"/.exec(m[0]), rid = /r:id="([^"]+)"/.exec(m[0]);
        var path = rid && relMap[rid[1]] ? 'xl/' + relMap[rid[1]] : null;
        if (path) sheets.push({ name: xmlText(nm ? nm[1] : 'Sheet'), path: path });
      }
      if (!sheets.length) Object.keys(zip).filter(function (k) { return /^xl\/worksheets\/[^/]+\.xml$/.test(k); }).sort()
        .forEach(function (k) { sheets.push({ name: k.replace(/^.*\/|\.xml$/g, ''), path: k }); });
      return Promise.all(sheets.map(function (sh) {
        return get(sh.path).then(function (x) { return { name: sh.name, rows: parseSheet(x, shared) }; });
      }));
    });
  }
  function parseSheet(xml, shared) {
    var rows = [], rre = /<row\b[^>]*>([\s\S]*?)<\/row>/g, rm;
    while ((rm = rre.exec(xml))) {
      var row = [], cre = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, cm, auto = 0;
      while ((cm = cre.exec(rm[1]))) {
        var attrs = cm[1], inner = cm[2] || '';
        var ref = /\br="([A-Z]+\d+)"/.exec(attrs), t = /\bt="([^"]+)"/.exec(attrs);
        var idx = ref ? colIndex(ref[1]) : auto;
        auto = idx + 1;
        var type = t ? t[1] : 'n', val = '';
        var v = /<v>([\s\S]*?)<\/v>/.exec(inner);
        if (type === 's') val = v ? (shared[+v[1]] || '') : '';
        else if (type === 'inlineStr') val = textOf(inner);
        else if (type === 'b') val = v && v[1] === '1' ? 'TRUE' : 'FALSE';
        else val = v ? xmlText(v[1]) : '';
        while (row.length < idx) row.push('');
        row[idx] = val;
      }
      rows.push(row);
    }
    return rows;
  }

  // ---------------------------------------------------------------------------------------------- write
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
  }
  function colName(i) { var s = ''; i++; while (i > 0) { var m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }
  function sheetName(n, used) {
    var s = String(n || 'Sheet').replace(/[\[\]:*?/\\]/g, ' ').slice(0, 31).trim() || 'Sheet', base = s, k = 2;
    while (used[s.toLowerCase()]) { s = base.slice(0, 28) + ' ' + k++; }
    used[s.toLowerCase()] = 1;
    return s;
  }
  /**
   * Builds a workbook. `sheets` = [{ name, header: [..], rows: [[..]], title?: 'line above the header' }].
   * Cells that are finite numbers are written as numbers; everything else as text (phone numbers stay text, so
   * Excel never turns them into 9.19E+11). Resolves to a Blob.
   */
  function writeWorkbook(sheets, meta) {
    var used = {}, enc = new TextEncoder(), files = [];
    var sheetDefs = sheets.map(function (sh, i) { return { name: sheetName(sh.name, used), file: 'sheet' + (i + 1) + '.xml', sh: sh }; });
    sheetDefs.forEach(function (d) {
      var sh = d.sh, out = [], r = 1, widths = [];
      function cell(v, ci, style) {
        var ref = colName(ci) + r;
        var s = v == null ? '' : v;
        var len = String(s).length; if (!widths[ci] || widths[ci] < len) widths[ci] = len;
        if (typeof s === 'number' && isFinite(s)) return '<c r="' + ref + '"' + (style ? ' s="' + style + '"' : '') + '><v>' + s + '</v></c>';
        if (s === '') return '';
        return '<c r="' + ref + '" t="inlineStr"' + (style ? ' s="' + style + '"' : '') + '><is><t xml:space="preserve">' + esc(s) + '</t></is></c>';
      }
      if (sh.title) { out.push('<row r="' + r + '">' + cell(sh.title, 0, 2) + '</row>'); r++; }
      var headRow = r;
      out.push('<row r="' + r + '">' + sh.header.map(function (h, ci) { return cell(h, ci, 1); }).join('') + '</row>'); r++;
      sh.rows.forEach(function (row) { out.push('<row r="' + r + '">' + row.map(function (v, ci) { return cell(v, ci, 0); }).join('') + '</row>'); r++; });
      var cols = widths.map(function (w, ci) { return '<col min="' + (ci + 1) + '" max="' + (ci + 1) + '" width="' + Math.min(60, Math.max(8, (w || 8) + 2)) + '" customWidth="1"/>'; }).join('');
      var xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        '<sheetViews><sheetView workbookViewId="0"><pane ySplit="' + headRow + '" topLeftCell="A' + (headRow + 1) + '" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
        (cols ? '<cols>' + cols + '</cols>' : '') + '<sheetData>' + out.join('') + '</sheetData>' +
        (sh.rows.length ? '<autoFilter ref="A' + headRow + ':' + colName(Math.max(0, sh.header.length - 1)) + (headRow + sh.rows.length) + '"/>' : '') +
        '</worksheet>';
      files.push({ name: 'xl/worksheets/' + d.file, data: enc.encode(xml) });
    });
    var x = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    files.push({ name: '[Content_Types].xml', data: enc.encode(x + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
      sheetDefs.map(function (d) { return '<Override PartName="/xl/worksheets/' + d.file + '" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'; }).join('') + '</Types>') });
    files.push({ name: '_rels/.rels', data: enc.encode(x + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>') });
    var now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    files.push({ name: 'docProps/core.xml', data: enc.encode(x + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
      '<dc:title>' + esc((meta && meta.title) || 'Trinetra report') + '</dc:title><dc:creator>' + esc((meta && meta.author) || 'Trinetra Client Console') + '</dc:creator>' +
      '<dcterms:created xsi:type="dcterms:W3CDTF">' + now + '</dcterms:created></cp:coreProperties>') });
    files.push({ name: 'xl/workbook.xml', data: enc.encode(x + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
      sheetDefs.map(function (d, i) { return '<sheet name="' + esc(d.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'; }).join('') + '</sheets></workbook>') });
    files.push({ name: 'xl/_rels/workbook.xml.rels', data: enc.encode(x + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheetDefs.map(function (d, i) { return '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/' + d.file + '"/>'; }).join('') +
      '<Relationship Id="rId' + (sheetDefs.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>') });
    files.push({ name: 'xl/styles.xml', data: enc.encode(x + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="13"/><name val="Calibri"/></font></fonts>' +
      '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF2B2A27"/><bgColor indexed="64"/></patternFill></fill></fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
      '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>') });
    return zipFiles(files).then(function (bytes) { return new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }); });
  }
  function deflate(bytes) {
    if (typeof CompressionStream === 'undefined') return Promise.resolve(null);
    return streamBytes(bytes, new CompressionStream('deflate-raw')).catch(function () { return null; });
  }
  function zipFiles(files) {
    var enc = new TextEncoder();
    return Promise.all(files.map(function (f) { return deflate(f.data); })).then(function (packed) {
      var parts = [], central = [], offset = 0;
      files.forEach(function (f, i) {
        var name = enc.encode(f.name), crc = crc32(f.data), comp = packed[i] && packed[i].length < f.data.length ? packed[i] : null;
        var body = comp || f.data, method = comp ? 8 : 0;
        var lh = new DataView(new ArrayBuffer(30));
        lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, method, true);
        lh.setUint32(14, crc, true); lh.setUint32(18, body.length, true); lh.setUint32(22, f.data.length, true); lh.setUint16(26, name.length, true);
        parts.push(new Uint8Array(lh.buffer), name, body);
        var ch = new DataView(new ArrayBuffer(46));
        ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, method, true);
        ch.setUint32(16, crc, true); ch.setUint32(20, body.length, true); ch.setUint32(24, f.data.length, true); ch.setUint16(28, name.length, true);
        ch.setUint32(42, offset, true);
        central.push(new Uint8Array(ch.buffer), name);
        offset += 30 + name.length + body.length;
      });
      var csize = central.reduce(function (a, b) { return a + b.length; }, 0);
      var end = new DataView(new ArrayBuffer(22));
      end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
      end.setUint32(12, csize, true); end.setUint32(16, offset, true);
      var all = parts.concat(central, [new Uint8Array(end.buffer)]);
      var total = all.reduce(function (a, b) { return a + b.length; }, 0), out = new Uint8Array(total), p = 0;
      all.forEach(function (b) { out.set(b, p); p += b.length; });
      return out;
    });
  }

  return { readWorkbook: readWorkbook, writeWorkbook: writeWorkbook, crc32: crc32 };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = TRN_XLSX;
