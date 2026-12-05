/* Trinetra Investigation Tools — Aadhaar Verhoeff, CCTV Offset, MD5, vCard, CAF & LEA Templates Pure Logic */
var TRN_UTILS = (function () {
  'use strict';

  var VERHOEFF_D = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
    [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
    [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
    [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
    [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
    [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
    [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
    [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
    [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]
  ];
  var VERHOEFF_P = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
    [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
    [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
    [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
    [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
    [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
    [7, 0, 4, 6, 9, 1, 3, 2, 5, 8]
  ];
  var VERHOEFF_INV = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9];

  function verhoeffCheckDigit(payload) {
    var d = String(payload || '').replace(/\D/g, '');
    if (!d) return null;
    var c = 0;
    for (var i = 0; i < d.length; i++) {
      var digit = parseInt(d.charAt(d.length - 1 - i), 10);
      c = VERHOEFF_D[c][VERHOEFF_P[(i + 1) % 8][digit]];
    }
    return VERHOEFF_INV[c];
  }

  function verifyAadhaar(raw) {
    var d = String(raw || '').replace(/\D/g, '');
    if (d.length !== 12) return { valid: false, reason: 'Must be exactly 12 digits.', digits: d };
    if (d.charAt(0) === '0' || d.charAt(0) === '1') return { valid: false, reason: 'Aadhaar cannot start with 0 or 1.', digits: d };
    var c = 0;
    for (var i = 0; i < 12; i++) {
      var digit = parseInt(d.charAt(11 - i), 10);
      c = VERHOEFF_D[c][VERHOEFF_P[i % 8][digit]];
    }
    return {
      valid: c === 0,
      reason: c === 0 ? 'Valid Verhoeff checksum.' : 'Invalid Verhoeff check digit.',
      digits: d,
      formatted: d.slice(0, 4) + ' ' + d.slice(4, 8) + ' ' + d.slice(8, 12)
    };
  }

  function computeCctvOffset(actualTimeStr, dvrTimeStr) {
    var tAct = Date.parse(actualTimeStr);
    var tDvr = Date.parse(dvrTimeStr);
    if (!isFinite(tAct) || !isFinite(tDvr)) return null;
    var offsetSec = Math.round((tDvr - tAct) / 1000); // DVR = Actual + offsetSec
    var abs = Math.abs(offsetSec);
    var h = Math.floor(abs / 3600);
    var m = Math.floor((abs % 3600) / 60);
    var s = abs % 60;
    var sign = offsetSec >= 0 ? '+' : '-';
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    return {
      offsetSec: offsetSec,
      label: sign + pad(h) + ':' + pad(m) + ':' + pad(s) + (offsetSec >= 0 ? ' (DVR ahead)' : ' (DVR behind)')
    };
  }

  function convertCctvTimestamp(inputTimeStr, offsetSec, toDvr) {
    var t = Date.parse(inputTimeStr);
    if (!isFinite(t)) return '';
    var delta = (toDvr ? 1 : -1) * Number(offsetSec || 0) * 1000;
    var out = new Date(t + delta);
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    return out.getFullYear() + '-' + pad(out.getMonth() + 1) + '-' + pad(out.getDate()) + ' ' +
      pad(out.getHours()) + ':' + pad(out.getMinutes()) + ':' + pad(out.getSeconds());
  }

  function buildVcards(contacts) {
    return (contacts || []).map(function (c) {
      var name = String(c.name || c.phone || 'Contact').replace(/[\r\n;]/g, ' ').trim();
      var phone = String(c.phone || '').replace(/[^\d+]/g, '');
      if (!phone) return '';
      var org = String(c.org || '').replace(/[\r\n;]/g, ' ').trim();
      var note = String(c.note || '').replace(/[\r\n]/g, ' ').trim();
      var lines = [
        'BEGIN:VCARD',
        'VERSION:3.0',
        'FN:' + name,
        'N:' + name + ';;;;',
        'TEL;TYPE=CELL:' + phone
      ];
      if (org) lines.push('ORG:' + org);
      if (note) lines.push('NOTE:' + note);
      lines.push('END:VCARD');
      return lines.join('\r\n');
    }).filter(Boolean).join('\r\n');
  }

  function parseContactsInput(text) {
    var lines = String(text || '').split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
    var out = [];
    var seen = {};
    lines.forEach(function (l, idx) {
      var parts = l.split(/[\t,;]+/).map(function (p) { return p.trim(); });
      var phone = '', name = '', org = '', note = '';
      if (parts.length === 1) {
        phone = parts[0].replace(/[^\d+]/g, '');
        name = 'Contact ' + (idx + 1);
      } else {
        var phIdx = parts.findIndex(function (p) { return /^\+?\d{8,14}$/.test(p.replace(/[\s-]/g, '')); });
        if (phIdx !== -1) {
          phone = parts[phIdx].replace(/[\s-]/g, '');
          var rest = parts.filter(function (_, i) { return i !== phIdx; });
          name = rest[0] || ('Contact ' + (idx + 1));
          org = rest[1] || '';
          note = rest[2] || '';
        }
      }
      if (phone && !seen[phone]) {
        seen[phone] = true;
        out.push({ name: name, phone: phone, org: org, note: note });
      }
    });
    return out;
  }

  // RFC 1321 pure-JS MD5 for Uint8Array (for forensic legacy MD5 parity alongside WebCrypto SHA-256/SHA-512)
  function md5Hex(bytes) {
    function add(x, y) { return (x + y) >>> 0; }
    function rol(v, s) { return ((v << s) | (v >>> (32 - s))) >>> 0; }
    function cmn(q, a, b, x, s, t) { return add(rol(add(add(a, q), add(x, t)), s), b); }
    function ff(a, b, c, d, x, s, t) { return cmn((b & c) | ((~b) & d), a, b, x, s, t); }
    function gg(a, b, c, d, x, s, t) { return cmn((b & d) | (c & (~d)), a, b, x, s, t); }
    function hh(a, b, c, d, x, s, t) { return cmn(b ^ c ^ d, a, b, x, s, t); }
    function ii(a, b, c, d, x, s, t) { return cmn(c ^ (b | (~d)), a, b, x, s, t); }

    var len = bytes.length;
    var wordsLen = (((len + 8) >>> 6) + 1) * 16;
    var w = new Uint32Array(wordsLen);
    for (var i = 0; i < len; i++) {
      w[i >>> 2] |= bytes[i] << ((i % 4) * 8);
    }
    w[len >>> 2] |= 0x80 << ((len % 4) * 8);
    var bitLen = len * 8;
    w[wordsLen - 2] = bitLen >>> 0;
    w[wordsLen - 1] = Math.floor(bitLen / 4294967296) >>> 0;

    var a = 0x67452301, b = 0xefcdab89, c = 0x98badcfe, d = 0x10325476;
    for (var k = 0; k < wordsLen; k += 16) {
      var aa = a, bb = b, cc = c, dd = d;
      a = ff(a, b, c, d, w[k + 0], 7, 0xd76aa478); d = ff(d, a, b, c, w[k + 1], 12, 0xe8c7b756);
      c = ff(c, d, a, b, w[k + 2], 17, 0x242070db); b = ff(b, c, d, a, w[k + 3], 22, 0xc1bdceee);
      a = ff(a, b, c, d, w[k + 4], 7, 0xf57c0faf); d = ff(d, a, b, c, w[k + 5], 12, 0x4787c62a);
      c = ff(c, d, a, b, w[k + 6], 17, 0xa8304613); b = ff(b, c, d, a, w[k + 7], 22, 0xfd469501);
      a = ff(a, b, c, d, w[k + 8], 7, 0x698098d8); d = ff(d, a, b, c, w[k + 9], 12, 0x8b44f7af);
      c = ff(c, d, a, b, w[k + 10], 17, 0xffff5bb1); b = ff(b, c, d, a, w[k + 11], 22, 0x895cd7be);
      a = ff(a, b, c, d, w[k + 12], 7, 0x6b901122); d = ff(d, a, b, c, w[k + 13], 12, 0xfd987193);
      c = ff(c, d, a, b, w[k + 14], 17, 0xa679438e); b = ff(b, c, d, a, w[k + 15], 22, 0x49b40821);

      a = gg(a, b, c, d, w[k + 1], 5, 0xf61e2562); d = gg(d, a, b, c, w[k + 6], 9, 0xc040b340);
      c = gg(c, d, a, b, w[k + 11], 14, 0x265e5a51); b = gg(b, c, d, a, w[k + 0], 20, 0xe9b6c7aa);
      a = gg(a, b, c, d, w[k + 5], 5, 0xd62f105d); d = gg(d, a, b, c, w[k + 10], 9, 0x02441453);
      c = gg(c, d, a, b, w[k + 15], 14, 0xd8a1e681); b = gg(b, c, d, a, w[k + 4], 20, 0xe7d3fbc8);
      a = gg(a, b, c, d, w[k + 9], 5, 0x21e1cde6); d = gg(d, a, b, c, w[k + 14], 9, 0xc33707d6);
      c = gg(c, d, a, b, w[k + 3], 14, 0xf4d50d87); b = gg(b, c, d, a, w[k + 8], 20, 0x455a14ed);
      a = gg(a, b, c, d, w[k + 13], 5, 0xa9e3e905); d = gg(d, a, b, c, w[k + 2], 9, 0xfcefa3f8);
      c = gg(c, d, a, b, w[k + 7], 14, 0x676f02d9); b = gg(b, c, d, a, w[k + 12], 20, 0x8d2a4c8a);

      a = hh(a, b, c, d, w[k + 5], 4, 0xfffa3942); d = hh(d, a, b, c, w[k + 8], 11, 0x8771f681);
      c = hh(c, d, a, b, w[k + 11], 16, 0x6d9d6122); b = hh(b, c, d, a, w[k + 14], 23, 0xfde5380c);
      a = hh(a, b, c, d, w[k + 1], 4, 0xa4beea44); d = hh(d, a, b, c, w[k + 4], 11, 0x4bdecfa9);
      c = hh(c, d, a, b, w[k + 7], 16, 0xf6bb4b60); b = hh(b, c, d, a, w[k + 10], 23, 0xbebfbc70);
      a = hh(a, b, c, d, w[k + 13], 4, 0x289b7ec6); d = hh(d, a, b, c, w[k + 0], 11, 0xeaa127fa);
      c = hh(c, d, a, b, w[k + 3], 16, 0xd4ef3085); b = hh(b, c, d, a, w[k + 6], 23, 0x04881d05);
      a = hh(a, b, c, d, w[k + 9], 4, 0xd9d4d039); d = hh(d, a, b, c, w[k + 12], 11, 0xe6db99e5);
      c = hh(c, d, a, b, w[k + 15], 16, 0x1fa27cf8); b = hh(b, c, d, a, w[k + 2], 23, 0xc4ac5665);

      a = ii(a, b, c, d, w[k + 0], 6, 0xf4292244); d = ii(d, a, b, c, w[k + 7], 10, 0x432aff97);
      c = ii(c, d, a, b, w[k + 14], 15, 0xab9423a7); b = ii(b, c, d, a, w[k + 5], 21, 0xfc93a039);
      a = ii(a, b, c, d, w[k + 12], 6, 0x655b59c3); d = ii(d, a, b, c, w[k + 3], 10, 0x8f0ccc92);
      c = ii(c, d, a, b, w[k + 10], 15, 0xffeff47d); b = ii(b, c, d, a, w[k + 1], 21, 0x85845dd1);
      a = ii(a, b, c, d, w[k + 8], 6, 0x6fa87e4f); d = ii(d, a, b, c, w[k + 15], 10, 0xfe2ce6e0);
      c = ii(c, d, a, b, w[k + 6], 15, 0xa3014314); b = ii(b, c, d, a, w[k + 13], 21, 0x4e0811a1);
      a = ii(a, b, c, d, w[k + 4], 6, 0xf7537e82); d = ii(d, a, b, c, w[k + 11], 10, 0xbd3af235);
      c = ii(c, d, a, b, w[k + 2], 15, 0x2ad7d2bb); b = ii(b, c, d, a, w[k + 9], 21, 0xeb86d391);

      a = add(a, aa); b = add(b, bb); c = add(c, cc); d = add(d, dd);
    }

    var hex = '';
    [a, b, c, d].forEach(function (v) {
      for (var j = 0; j < 4; j++) {
        var byteVal = (v >>> (j * 8)) & 0xff;
        hex += (byteVal < 16 ? '0' : '') + byteVal.toString(16);
      }
    });
    return hex;
  }

  function parseCafText(text) {
    var out = {};
    var lines = String(text || '').split(/\r?\n/);
    lines.forEach(function (l) {
      var m = /^\s*([A-Za-z0-9 \/._\-]{2,40})\s*[:\-]\s*(.+?)\s*$/.exec(l);
      if (m) out[m[1].trim()] = m[2].trim();
    });
    var ids = typeof TRN_FINANCE !== 'undefined' ? TRN_FINANCE.extractIdentifiers(text) : { phones: [] };
    return { fields: out, phones: ids.phones || [] };
  }

  function buildLeaNotice(p) {
    var today = p.date || new Date().toISOString().slice(0, 10);
    var kind = p.kind || 'TELECOM_CDR';
    var header = [
      'OFFICE OF THE ' + (p.officerDesignation || 'INVESTIGATING OFFICER').toUpperCase(),
      (p.station || '[Police Station / Unit]') + (p.district ? ', ' + p.district : ''),
      'Date: ' + today + (p.caseRef ? '    |    Case / FIR Ref: ' + p.caseRef : ''),
      '',
      'To,',
      p.recipientName || 'The Nodal Officer (LEA Compliance)',
      p.recipientOrg || '[Organization / TSP / Bank]',
      p.recipientEmail ? 'Email: ' + p.recipientEmail : '',
      ''
    ].filter(function (x) { return x !== null; }).join('\n');

    var body = '';
    if (kind === 'TELECOM_CDR') {
      body = 'Subject: Requisition u/s 94 BNSS (Sec 91 CrPC) for CAF, CDR & Tower Location Details\n\n' +
        'Sir/Madam,\n\n' +
        'In connection with the lawful investigation of ' + (p.caseRef || '[Case / FIR No.]') + ', you are hereby requested to furnish the certified Customer Application Form (CAF / e-KYC), Call Detail Records (CDR) with Cell IDs, and IMEI logs for the following target(s) for the period ' + (p.period || '[From Date] to [To Date]') + ':\n\n' +
        (p.targets || '[Target Mobile Numbers / IMEIs]') + '\n\n' +
        'Kindly provide the records in standard CSV/Excel format along with the Certificate u/s 63 of the Bharatiya Sakshya Adhiniyam (BSA), 2023.\n';
    } else if (kind === 'BANK_FREEZE') {
      body = 'Subject: Notice u/s 94 & 106 BNSS for KYC, Statement & Lien/Debit Freeze of Suspect Account\n\n' +
        'Sir/Madam,\n\n' +
        'During investigation of ' + (p.caseRef || '[Case / FIR No.]') + ', fraudulent proceeds are traced to the following account/transaction:\n\n' +
        (p.targets || '[Account No. / IFSC / UTR / Disputed Amount]') + '\n\n' +
        'You are requested to immediately place a debit freeze / lien on the suspected amount, preserve CCTV footage of ATM/branch withdrawals, and furnish certified KYC documents and complete account statement for ' + (p.period || '[Period]') + '.\n';
    } else if (kind === 'ISP_IPDR') {
      body = 'Subject: Requisition u/s 94 BNSS for IPDR Subscriber & NAT Port Allocation Logs\n\n' +
        'Sir/Madam,\n\n' +
        'In connection with ' + (p.caseRef || '[Case / FIR No.]') + ', please furnish subscriber identity (CAF/KYC) and IPDR session logs for the following IPv4/IPv6 address(es), port(s), and exact IST timestamp(s):\n\n' +
        (p.targets || '[IP Address | Source Port | Exact IST Timestamp]') + '\n';
    } else {
      body = 'Subject: Certificate u/s 63 of Bharatiya Sakshya Adhiniyam (BSA), 2023 (Electronic Record)\n\n' +
        'I, ' + (p.officerName || '[Officer Name]') + ', ' + (p.officerDesignation || '[Rank]') + ', posted at ' + (p.station || '[Station]') + ', do hereby certify that the electronic record(s) described below were produced from the computer system operated in regular lawful duty and verified via cryptographic hash:\n\n' +
        (p.targets || '[File Name | SHA-256 Hash | Acquisition Timestamp]') + '\n';
    }

    var footer = '\nYours faithfully,\n\n' +
      (p.officerName || '[Officer Name]') + '\n' +
      (p.officerDesignation || '[Designation]') + '\n' +
      (p.station || '[Station]') + (p.officerPhone ? ' · Tel: ' + p.officerPhone : '');
    return header + body + footer;
  }

  return {
    verhoeffCheckDigit: verhoeffCheckDigit,
    verifyAadhaar: verifyAadhaar,
    computeCctvOffset: computeCctvOffset,
    convertCctvTimestamp: convertCctvTimestamp,
    buildVcards: buildVcards,
    parseContactsInput: parseContactsInput,
    md5Hex: md5Hex,
    parseCafText: parseCafText,
    buildLeaNotice: buildLeaNotice
  };
})();
