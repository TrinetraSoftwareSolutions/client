/*
 * Report.html -- pure logic, no DOM and no network (tools/test_report.js runs it in Node):
 *   detectQuery(text, catalog)       what a typed value is, and which API lookups fit it
 *   buildReport(query, results, cat) API results -> ONE report model
 *   reportToHtml(model)              the on-screen view
 *   reportToText(model, format)      share text: 'whatsapp' | 'telegram' | 'plain'
 * The same model goes to Pdf.gs for the PDF, so screen, share text and PDF always agree.
 *
 * model: { title, subtitle, query, sources: [names], blocks: [
 *   { type:'heading', text, tags:[{text,tone}] } | { type:'kv', title, rows:[[k,v]] } |
 *   { type:'table', title, head:[..], rows:[[cell|{tag:true,text,tone}]] } | { type:'note', text, tone } ] }
 */
var TRN = (function () {

  // Mandatory closing line of every report (share text, screen). Same text as REPORT_DISCLAIMER in Config.gs (PDF).
  var DISCLAIMER = 'Confidential: For Police / LEA only. Data from legal sources. Use with consent/authorization. Intermediary service, no storage, not liable. IT Act & DPDP compliant. Do not share publicly.';

  // ------------------------------------------------------------ helpers

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  // source values keep the SDR exports' "!" field separators ("Prepaid!!!!") -- display-only cleanup
  function clean(v) {
    return String(v == null ? '' : v).replace(/!+/g, ', ').replace(/\s{2,}/g, ' ')
      .replace(/^[\s"',;:-]+|[\s"',;:-]+$/g, '')            // stray quotes / " - " / commas at the edges
      .replace(/\s*,\s*(,\s*)+/g, ', ')                        // ", ," runs
      .replace(/(\s+\.+)+$/, '');                              // "Alexander ." / "MR. ALEXANDER ." -- a filler dot
  }
  function isEmpty(v) {
    if (v === null || v === undefined || v === false) return true;
    if (Array.isArray(v)) return v.every(isEmpty);
    if (typeof v === 'object') return Object.keys(v).every(function (k) { return isEmpty(v[k]); });
    return clean(v) === '';
  }
  var ACRONYMS = { pos: 'POS', imsi: 'IMSI', iccid: 'ICCID', imei: 'IMEI', tac: 'TAC', caf: 'CAF', kyc: 'KYC', ekyc: 'eKYC',
    pan: 'PAN', dob: 'DOB', id: 'ID', ids: 'IDs', uid: 'UID', otp: 'OTP', mnp: 'MNP', ifsc: 'IFSC', micr: 'MICR', atm: 'ATM',
    bin: 'BIN', upi: 'UPI', vpa: 'VPA', ip: 'IP', isp: 'ISP', asn: 'ASN', isd: 'ISD', lrn: 'LRN', sms: 'SMS', url: 'URL',
    gst: 'GST', cgi: 'CGI', lac: 'LAC', mcc: 'MCC', mnc: 'MNC', rdap: 'RDAP', aadhaar: 'Aadhaar', npci: 'NPCI' };
  function humanize(k) {
    return String(k).replace(/~alt$/, ' (alt)').replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim()
      .split(/\s+/).map(function (w, i) {
        var a = ACRONYMS[w.toLowerCase()];
        return a || (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w.toLowerCase());
      }).join(' ');
  }
  function addr(p) {
    if (!p || typeof p !== 'object') return '';
    var parts = [p.houseNo || p.house_no || p.hno, p.houseName || p.house_name || p.hname, p.street, p.desom, p.village || p.vill,
      p.taluk ? p.taluk + ' taluk' : '', p.district || p.dist, p.state, p.pincode || p.pin, p.landmark ? 'near ' + p.landmark : '']
      .filter(function (x) { return x && clean(x); }).map(clean);
    parts = parts.filter(function (x, i) {
      var lx = x.toLowerCase();
      return !parts.slice(0, i).some(function (prev) { return prev.toLowerCase().indexOf(lx) !== -1; });
    });
    if (parts.length < 2 && p.raw) return clean(p.raw);
    return parts.join(', ');
  }
  function looksLikeAddress(o) {
    return o && typeof o === 'object' && !Array.isArray(o) && (o.pincode || o.pin) && (o.street || o.raw || o.district || o.village || o.house_name || o.houseName);
  }
  function fmtVal(v) {
    if (v === true) return 'Yes';
    if (Array.isArray(v)) return v.filter(function (x) { return !isEmpty(x); }).map(fmtVal).join(', ');
    if (v && typeof v === 'object') {
      if (looksLikeAddress(v)) return addr(v);
      return Object.keys(v).filter(function (k) { return !isEmpty(v[k]); }).map(function (k) { return humanize(k) + ': ' + fmtVal(v[k]); }).join('; ');
    }
    return clean(v);
  }
  // object -> [[label, value]] rows; nested objects flatten into "Parent › child"; address-like ones become one line
  function kvRows(obj, prefix, skip) {
    var rows = [];
    Object.keys(obj || {}).forEach(function (k) {
      if (skip && skip.indexOf(k) !== -1) return;
      var v = obj[k];
      if (isEmpty(v)) return;
      // list positions read as #1, #2 ("0 - Branch" in a report meant the first bank account)
      var label = (prefix ? prefix + ' › ' : '') + (/^\d+$/.test(k) ? '#' + (Number(k) + 1) : humanize(k));
      if (looksLikeAddress(v)) { rows.push([label, addr(v)]); return; }
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        var keys = Object.keys(v).filter(function (kk) { return !isEmpty(v[kk]); });
        if (keys.length === 1 && (typeof v[keys[0]] !== 'object' || Array.isArray(v[keys[0]]))) { rows.push([label, fmtVal(v[keys[0]])]); return; }
        rows = rows.concat(kvRows(v, label));
        return;
      }
      if (Array.isArray(v) && v.some(function (x) { return x && typeof x === 'object'; })) {
        v.forEach(function (x, i) { if (!isEmpty(x)) rows = rows.concat(typeof x === 'object' ? kvRows(x, label + ' ' + (i + 1)) : [[label, fmtVal(x)]]); });
        return;
      }
      rows.push([label, fmtVal(v)]);
    });
    return rows;
  }
  function tag(text, tone) { return { tag: true, text: String(text), tone: tone || 'muted' }; }
  var MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  function periodKey(p) {
    var m = String(p).match(/([A-Za-z]{3})[A-Za-z]*\W*(\d{4})/);
    return m && MONTHS[m[1].toLowerCase()] ? m[2] + '-' + ('0' + MONTHS[m[1].toLowerCase()]).slice(-2) : '9999-' + p;
  }
  function refFile(r) { return r ? String(r).split('#')[0].split(/[\\/]/).pop() : ''; }

  // ------------------------------------------------------------ detection

  function digits(s) { return String(s).replace(/\D/g, ''); }
  /**
   * Returns [{ key, label, on, targets:[{apiId, fn, args, label}] }]. "on" = searched by default;
   * ambiguous readings start off. Only APIs present in the catalog AND configured are offered.
   */
  function detectQuery(text, catalog) {
    var raw = String(text || '').trim();
    var compact = raw.replace(/[\s()-]/g, '');
    var ok = {};
    (catalog || []).forEach(function (e) { if (e.configured) ok[e.id] = e; });
    var out = [];
    function add(key, label, on, targets) {
      targets = targets.filter(function (t) { return ok[t.apiId] || t.apiId === 'CRIME'; });   // CRIME = the console's own Crime.gs
      if (targets.length) out.push({ key: key, label: label, on: on, targets: targets });
    }
    function T(apiId, fn, args, label) { return { apiId: apiId, fn: fn, args: args, label: label }; }
    function sdrKey(type, value, label) { return T('SDR', 'adminTestKeysLookup', [type, value, '', ''], label); }
    function mobile(m, on, label) {
      // the current holder + crime check first; earlier holders' details and linked numbers wait for "More details" (user, 2026-11-28)
      add('mobile:' + m, label || 'Mobile number ' + m, on, [T('SDR', 'adminTestCurrentOwner', [m], 'Subscriber'),
        T('OSINT', 'adminTestLookup', [m], 'Leak records'), T('MOBILE_CIRCLE', 'adminTestLookup', [m.substring(0, 5)], 'Home circle')]);
    }
    if (!raw) return out;

    // Crime case: number/year plus an Act or office ("NDPS CR 22/2025 ERO Kollam", "Cr 415/2010 Alappuzha South PS"),
    // a bare "22/2025", or "CR 12" with an office. Crime.gs (CrimeCase.gs) does the real reading.
    var crimeNoYear = /(^|[^\d\/])\d{1,5}\s*(\/|-|\bof\b)\s*((19|20)\d{2}|\d{2})(?![\d\/])/i.test(raw);
    if ((crimeNoYear && (/[A-Za-z]{2}/.test(raw) || /^\d{1,5}\s*\/\s*\d{2,4}$/.test(raw)) && !/@/.test(raw)) ||
        /\b(cr|crime)\b\.?\s*(no\b\.?)?\s*\d{1,5}\b.*[A-Za-z]{3}/i.test(raw)) {
      add('crime-case', 'Crime case ' + raw, true, [T('CRIME', 'crimeCaseSearch', [raw], 'Crime case')]);
      return out;
    }

    var upi = raw.match(/^([\w.\-]+)@([A-Za-z][A-Za-z0-9]*)$/);           // 9876543210@ybl (no dot after @)
    var email = raw.match(/^[^\s@]+@([A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+)$/);
    if (upi) {
      add('upi', 'UPI ID — handle @' + upi[2], true, [T('NPCI', 'adminTestLookup', ['', upi[2]], 'UPI handle')]);
      var lp = digits(upi[1]);
      if (/^[6-9]\d{9}$/.test(lp)) mobile(lp, true, 'Mobile number in the UPI ID');
      return out;
    }
    if (email) {
      add('sdr-email', 'Email in subscriber records', true, [sdrKey('EMAIL', raw, 'Subscribers by email')]);
      add('domain', 'Email domain ' + email[1], true, [T('DOMAIN', 'adminTestLookup', [email[1].toLowerCase()], 'WHOIS')]);
      return out;
    }
    if (/^([0-9A-Fa-f]{2}[:\-]){5}[0-9A-Fa-f]{2}$/.test(raw) || /^([0-9A-Fa-f]{4}\.){2}[0-9A-Fa-f]{4}$/.test(raw)) {
      add('mac', 'MAC address ' + raw.toUpperCase(), true, [T('MAC', 'adminTestLookup', [raw], 'OUI Vendor')]);
      return out;
    }
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(raw) || /^[0-9a-f:]+:[0-9a-f:]*$/i.test(raw) && raw.indexOf(':') !== raw.lastIndexOf(':')) {
      add('ip', 'IP address', true, [T('IP', 'adminTestLookup', [raw], 'Owner range'), T('ISP', 'adminTestLookup', [raw], 'ISP / ASN')]);
      return out;
    }
    var dom = raw.match(/^(?:https?:\/\/)?(?:www\.)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?:[\/:?#].*)?$/i);
    if (dom && !/^\d+(\.\d+)+$/.test(dom[1])) {
      add('domain', 'Domain ' + dom[1].toLowerCase(), true, [T('DOMAIN', 'adminTestLookup', [dom[1].toLowerCase()], 'WHOIS 2016-18')]);
      add('domain-live', 'Live RDAP for ' + dom[1].toLowerCase(), false, [T('DOMAIN', 'adminTestLiveLookup', [dom[1].toLowerCase()], 'WHOIS live')]);
      return out;
    }
    if (/^[A-Z]{4}0[A-Z0-9]{6}$/i.test(compact)) {
      add('ifsc', 'IFSC ' + compact.toUpperCase(), true, [T('BANK', 'adminTestIfscLookup', [compact.toUpperCase()], 'Branch')]);
      return out;
    }

    // Cell ID (CGI). Written in parts -- 404-19-20615-62103, 40419-20615-62103, 405 857 031E 023 -- or as hex
    // run together (405857031E023), it can only be a cell, so it is the one reading. All digits run together
    // and starting 404/405 it is most likely a cell too (no IMEI TAC or card BIN starts 404/405 in practice),
    // so cell is on and IMEI / card are offered switched off.
    var cellTarget = function (on) { add('cell', 'Cell ID (tower) ' + raw, on, [T('CELL_ID', 'adminTestLookup', ['', '', raw], 'Cell tower')]); };
    var parts = raw.split(/[\s\-\/.:_,]+/).filter(function (x) { return x; });
    var hexPart = /^[0-9A-Fa-f]+$/;
    if ((parts.length === 4 && /^40[45]$/.test(parts[0]) && /^\d{2,3}$/.test(parts[1]) && hexPart.test(parts[2]) && hexPart.test(parts[3])) ||
        (parts.length === 3 && /^40[45]\d{2,3}$/.test(parts[0]) && hexPart.test(parts[1]) && hexPart.test(parts[2])) ||
        (/^40[45][0-9A-Fa-f]{7,17}$/.test(compact) && /[A-Fa-f]/.test(compact))) {
      cellTarget(true);
      return out;
    }
    var cellLike = /^40[45]\d{7,16}$/.test(compact);

    var intl = /^(\+|00)/.test(compact);
    var d = digits(compact);
    if (cellLike) cellTarget(true);
    if (/^\d+$/.test(compact.replace(/^\+/, '')) && d.length) {
      if (intl) {
        var rest = compact.charAt(0) === '+' ? d : d.substring(2);
        if (/^91[6-9]\d{9}$/.test(rest)) mobile(rest.substring(2), true);
        // up to 5 digits: NANP members are 1xxx (+1 876 Jamaica) and territories sit under a parent code (+44 1624 Isle of Man)
        add('isd', 'International number (country code)', true, [1, 2, 3, 4, 5].filter(function (n) { return n < rest.length; }).map(function (n) {
          return T('ISD', 'adminTestLookup', [rest.substring(0, n)], 'Code +' + rest.substring(0, n));
        }));
        return out;
      }
      if (/^[6-9]\d{9}$/.test(d)) mobile(d, true);
      else if (/^91[6-9]\d{9}$/.test(d)) mobile(d.substring(2), true, 'Mobile number ' + d.substring(2) + ' (with 91)');
      else if (/^0[6-9]\d{9}$/.test(d)) mobile(d.substring(1), true, 'Mobile number ' + d.substring(1) + ' (with 0)');
      if (/^0\d{8,11}$/.test(d)) add('landline', 'Landline ' + d, !/^0[6-9]\d{9}$/.test(d), [T('SDR', 'adminTestLookup', [d], 'Subscriber')]);
      if (/^5\d{12}$/.test(d)) add('m2m', 'M2M SIM ' + d, true, [T('SDR', 'adminTestLookup', [d], 'Subscriber')]);
      if (/^[2-9]\d{11}$/.test(d)) add('aadhaar', 'Aadhaar ' + d.replace(/(\d{4})(?=\d)/g, '$1 '), !/^91[6-9]/.test(d),
        [sdrKey('AADHAAR', d, 'Subscribers with this Aadhaar'), T('OSINT', 'adminTestAadhaarLookup', [d], 'Numbers for this Aadhaar')]);
      if (d.length === 15 || d.length === 14) add('imei', 'IMEI ' + d, !cellLike, [T('IMEI', 'adminTestLookup', [d], 'Device model')]);
      if (d.length >= 13 && d.length <= 19 && !/^5\d{12}$/.test(d)) add('card', 'Card number (BIN ' + d.substring(0, 6) + ')', d.length === 16 && !cellLike, [T('BIN', 'adminTestLookup', [d], 'Card issuer')]);
      if (d.length >= 6 && d.length <= 8 && d.charAt(0) !== '0') add('bin', 'Card BIN ' + d, false, [T('BIN', 'adminTestLookup', [d], 'Card issuer')]);
      if (d.length === 5) add('train', 'Train ' + d, true, [T('RAILWAY', 'adminTestLookup', ['', d], 'Train schedule')]);
      if (d.length === 4) {
        add('series', 'Mobile series ' + d, true, [T('MOBILE_CIRCLE', 'adminTestLookup', [d], 'Home circle')]);
        add('lrn', 'LRN code ' + d, true, [T('LRN', 'adminTestLookup', [d], 'Routing circle')]);
      }
      if (d.length >= 1 && d.length <= 4) add('isd-code', 'ISD code +' + d, d.length <= 3, [T('ISD', 'adminTestLookup', [d], 'Country')]);
      return out;
    }

    var up = compact.toUpperCase();
    // ID documents -> SDR keys index (checked before SMS / flight / station, which can't take these shapes)
    if (/^[A-Z]{3}[PCHFATBLJG][A-Z]\d{4}[A-Z]$/.test(up)) { add('pan', 'PAN ' + up, true, [sdrKey('PAN', up, 'Subscribers with this PAN')]); return out; }
    if (/^[A-Z]{3}\d{7}$/.test(up)) { add('voter', 'Voter ID ' + up, true, [sdrKey('VOTER_ID', up, 'Subscribers with this Voter ID')]); return out; }
    if (/^[A-Z]{2}\d{13}$/.test(up)) { add('dl', 'Driving licence ' + up, true, [sdrKey('DRIVING_LICENCE', up, 'Subscribers with this licence')]); return out; }
    if (/^[A-Z]\d{7}$/.test(up)) add('passport', 'Passport ' + up, true, [sdrKey('PASSPORT', up, 'Subscribers with this passport')]);
    if (/^[A-Z]{2}-?[A-Z0-9]{6}$/.test(up) || /^[A-Z]{6}$/.test(up)) {
      add('sms', 'SMS sender ' + up, true, [T('SMS_HEADER', 'adminTestLookup', [up], 'Sender owner')]);
    }
    var fl = up.match(/^([A-Z][A-Z0-9]|[0-9][A-Z])(\d{1,4})$/);
    if (fl) add('flight', 'Flight ' + fl[1] + ' ' + fl[2], true, [T('FLIGHT', 'adminTestLiveFlightStatus', [fl[1], fl[2]], 'Live status'),
      T('FLIGHT', 'adminTestLookup', ['', fl[1], fl[2]], 'Schedule')]);
    if (/^[A-Z]{3}$/.test(up)) add('airport', 'Airport ' + up, true, [T('FLIGHT', 'adminTestLookup', [up, '', ''], 'Airport schedule')]);
    if (/^[A-Z]{2,5}$/.test(up)) add('station', 'Railway station ' + up, /^[A-Z]{3,4}$/.test(up), [T('RAILWAY', 'adminTestLookup', [up, ''], 'Station schedule')]);
    if (/^[A-Z][A-Za-z .&]{3,}$/.test(raw)) add('bank', 'Bank name "' + raw + '"', false, [T('BANK', 'adminSearchBanks', [raw], 'Bank names')]);
    return out;
  }

  // ------------------------------------------------------------ builders

  // family relation = the OTHER number's relation to the searched one (sdr_export_family.py)
  var FAMILY_LABEL = { FATHER: 'Father', MOTHER: 'Mother', CHILD: 'Child', SIBLING: 'Sibling', HUSBAND: 'Husband', WIFE: 'Wife',
    GUARDIAN: 'Guardian (relation not recorded)', WARD: 'Lists this person as guardian', HOUSEHOLD: 'Household (same guardian + address)',
    RELATED_NUMBER: 'Household (listed as alternate number)', LISTED_RELATED: 'Household (lists this number as alternate)',
    // same name a generation apart (SDR Code.gs splitSameNameFamily_): named after an elder, or the other way round
    // by DOB gap: 15-39y one generation, 40-59y two, 60y+ three (SDR Code.gs namesakeGeneration_)
    NAMESAKE_FATHER: 'Elder namesake (father)', NAMESAKE_GRANDFATHER: 'Elder namesake (grandfather)',
    NAMESAKE_GREAT_GRANDFATHER: 'Elder namesake (great-grandfather)', NAMESAKE_CHILD: 'Younger namesake (child)',
    NAMESAKE_GRANDCHILD: 'Younger namesake (grandchild)', NAMESAKE_GREAT_GRANDCHILD: 'Younger namesake (great-grandchild)',
    // an organisation on either side: not family, shown under Related (SDR Code.gs splitSameNameFamily_)
    BUSINESS: 'Business link (same signatory / office)',
    // weak category (sdr_export_family.py, user rule 2026-10-17): same area but a house is not recorded on one
    // side, so the shared guardian name is all there is -- its own table, never shown as family
    SAME_GUARDIAN_AREA: 'Same guardian name, same area', GUARDIAN_NAME_AREA: 'Name matches the guardian, same area' };
  var WEAK_FAMILY = { SAME_GUARDIAN_AREA: true, GUARDIAN_NAME_AREA: true };
  var FAMILY_RANK = { FATHER: 1, MOTHER: 1, HUSBAND: 2, WIFE: 2, SIBLING: 3, CHILD: 4, NAMESAKE_FATHER: 4, NAMESAKE_CHILD: 4,
    NAMESAKE_GRANDFATHER: 4, NAMESAKE_GRANDCHILD: 4, NAMESAKE_GREAT_GRANDFATHER: 4, NAMESAKE_GREAT_GRANDCHILD: 4, GUARDIAN: 5, WARD: 6,
    HOUSEHOLD: 7, RELATED_NUMBER: 8 };
  var FAMILY_TONE = { FATHER: 'good', MOTHER: 'good', HUSBAND: 'good', WIFE: 'good', SIBLING: 'good', CHILD: 'good', GUARDIAN: 'info', WARD: 'info',
    HOUSEHOLD: 'muted', RELATED_NUMBER: 'muted' };
  Object.keys(FAMILY_LABEL).forEach(function (r) { if (/^NAMESAKE_/.test(r)) FAMILY_TONE[r] = 'info'; });
  // Alternate Numbers confidence: same-person links (DEFINITE / LIKELY) and the form's own alternate-number claims
  var TIER_LABEL = { DEFINITE: 'Definite', VERIFIED: 'Verified', LIKELY: 'Likely', SELF_REPORTED: 'Self-reported' };
  var TIER_TONE = { DEFINITE: 'good', VERIFIED: 'good', LIKELY: 'warn', SELF_REPORTED: 'muted' };
  // Related numbers: a friend when the two ages are this close (user rule, 2026-10-15), else unknown
  var FRIEND_AGE_GAP = 5;
  var CATEGORY_TONE = { 'Alternate Number': 'good', 'Related Number': 'info', 'Associate Number': 'warn', 'Unknown': 'muted' };
  var BOUNDARY_TONE = { FIRST: 'good', MNP_CONTINUATION: 'info', REISSUE: 'warn', AMBIGUOUS: 'bad' };
  var SDR_SHOWN = ['phone', 'recordType', 'segmentIndex', 'chronoStart', 'chronoEnd', 'chronoKeySource', 'operator', 'operatorLabels',
    'prevOperator', 'activationDateRaw', 'terminationDate', 'simSwapDate', 'statusSet', 'subscriberName', 'dateOfBirth', 'guardian',
    'uidNumber', 'panNumber', 'alternatePhone', 'altContactNoOwner', 'altNumRelation', 'localAddressHouseNo', 'localAddressStreet',
    'localAddressLocality', 'localAddressPincode', 'permanentAddressHouseNo', 'permanentAddressStreet', 'permanentAddressLocality',
    'permanentAddressPincode', 'boundaryType', 'confidence', 'reviewReason', 'rowCount', 'periods', 'firstRef', 'lastRef', 'gender',
    'emailId', 'aadhaarFull', 'aadhaarMaskedLast4', 'aadhaarConflict', 'idDocs', 'localAddressParsed', 'permanentAddressParsed',
    'otherAddresses', 'localAddressHistory', 'activationInfo', 'kycInfo', 'contactsInfo', 'simIds', 'lifecycleInfo', 'bankInfo',
    'identityExtra', 'mediaRefs', 'flags', 'extraFields', 'contentHash'];

  /**
   * otherAddresses comes in two shapes: a plain list (mobile records) or grouped by role
   * ({ Installation_Address: [..], Billing_Address: [..] } -- landline / FTTH records).
   * Each address becomes its own row, labelled by role.
   */
  function otherAddressRows(o) {
    function one(a) { return typeof a === 'string' ? clean(a) : addr(a) || fmtVal(a); }
    var rows = [];
    if (Array.isArray(o)) {
      o.forEach(function (a, i) { if (!isEmpty(a)) rows.push(['Other address' + (o.length > 1 ? ' ' + (i + 1) : ''), one(a)]); });
    } else if (o && typeof o === 'object') {
      Object.keys(o).forEach(function (role) {
        var list = Array.isArray(o[role]) ? o[role] : [o[role]];
        var seen = {};
        list = list.filter(function (a) { return !isEmpty(a); }).map(one).filter(function (txt) {
          var k = txt.toLowerCase().replace(/[^a-z0-9]/g, '');
          if (!k || seen[k]) return false;
          seen[k] = true;
          return true;
        });
        list.forEach(function (txt, i) { rows.push([humanize(role) + (list.length > 1 ? ' ' + (i + 1) : ''), txt]); });
      });
    } else if (!isEmpty(o)) {
      rows.push(['Other address', clean(o)]);
    }
    return rows;
  }
  function arr(v) { return Array.isArray(v) ? v : v == null || v === '' ? [] : [v]; }
  var MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  /** A DOB as [y, m, d], or null when unparsable. */
  function parseDob(raw) {
    var v = clean(raw), x;
    if (!v) return null;
    if ((x = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(v))) return [+x[1], +x[2], +x[3]];
    if ((x = /^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})$/.exec(v))) return [+x[3], +x[2], +x[1]];
    if ((x = /^(\d{1,2})[-\s]([A-Za-z]{3})[A-Za-z]*[-\s](\d{4})$/.exec(v)) && MON[x[2].toLowerCase()]) return [+x[3], MON[x[2].toLowerCase()], +x[1]];
    return null;
  }
  /**
   * Years between the subscriber's DOB and the closest of the other person's DOBs, or null when either is
   * missing or a placeholder (before 1920, e.g. the operators' 01/01/1900 filler).
   */
  function ageGap(mine, theirs) {
    if (!realDob(mine)) return null;
    var a = parseDob(mine);
    var best = null;
    (theirs || []).forEach(function (raw) {
      if (!realDob(raw)) return;
      var b = parseDob(raw);
      var g = Math.abs(Date.UTC(a[0], a[1] - 1, a[2]) - Date.UTC(b[0], b[1] - 1, b[2])) / (365.25 * 86400000);
      if (best == null || g < best) best = g;
    });
    return best;
  }
  /**
   * A date of birth that means something: parseable, after 1920, and not 1 January -- the usual filler when the
   * operator didn't know the real date (2026-10-17: a "Friend (similar age)" verdict was built on 01/01/1996).
   */
  function realDob(raw) {
    var p = parseDob(raw);
    return !!(p && p[0] >= 1920 && !(p[1] === 1 && p[2] === 1));
  }
  /** The subscriber's own DOB line: with age, and a warning when it is the 1 January filler. */
  function dobLine(raw) {
    var p = parseDob(raw), s = dobWithAge(raw);
    return s && p && p[0] >= 1920 && p[1] === 1 && p[2] === 1 ? s + ' -- 1 January, often a placeholder' : s;
  }

  /**
   * A number's records grouped into people: the same first name and the same date of birth (or one has none).
   * Records of a reused number's earlier holder stay a separate person. -> [[record, ...], ...] in record order.
   */
  var NAME_TITLES = /^(MR|MRS|MS|MISS|DR|SRI|SHRI|SMT|KUM|LATE)$/;
  function firstName(name) {
    var w = String(name || '').toUpperCase().replace(/[^A-Z ]+/g, ' ').split(/\s+/).filter(function (x) { return x.length > 1 && !NAME_TITLES.test(x); });
    return w[0] || '';
  }
  function newestFirst(tenure) {
    return (tenure || []).slice().sort(function (a, b) {
      return String(b.chronoEnd || '').localeCompare(String(a.chronoEnd || '')) || Number(b.segmentIndex) - Number(a.segmentIndex);
    });
  }
  /** A number's holders as the report shows them, newest first: [{ keys: ['mobile|3', ...] }] (console "More details"). */
  function sdrHolders(tenure) {
    return personGroups(newestFirst(tenure)).map(function (segs) {
      return { keys: segs.map(function (t) { return t.recordType + '|' + t.segmentIndex; }) };
    });
  }

  function personGroups(tenure) {
    var groups = [];
    tenure.forEach(function (t) {
      var given = firstName(t.subscriberName), p = parseDob(t.dateOfBirth), dob = p && p[0] >= 1920 ? p.join('-') : '';
      var g = given ? groups.filter(function (x) { return x.given === given && (!x.dob || !dob || x.dob === dob); })[0] : null;
      if (!g) { g = { given: given, dob: dob, segs: [] }; groups.push(g); }
      if (!g.dob) g.dob = dob;
      g.segs.push(t);
    });
    return groups.map(function (g) { return g.segs; });
  }

  /**
   * Record sections, tidied for reading (user report, 2026-10-17):
   *  - placeholders the operators write for "unknown" (NA, N/A, NIL, XXXX, -) are left out, also inside lists
   *    ("NA&IT-System" -> "IT-System"), and repeated parts appear once ("IT System,IT SYSTEM" -> "IT System")
   *  - an encrypted Aadhaar reference (Airtel's 01000856... token) is labelled as such -- it is not the number
   *  - one-time passwords recorded at activation are left out (no investigative value)
   *  - "<field> raw" copies of a field already shown are left out
   *  - the same value under several sub-labels ("KYC gps › Customer OTP / Identity doc / Address doc") is one row
   *  - times written 13/30/58 read 13:30:58; statuses "Activated|Active" read "Activated, Active"
   */
  var PLACEHOLDER = /^(NA|N\/A|NIL|NULL|NONE|-+|X+|[X ]{4,}|NOT AVAILABLE)$/i;
  var AADHAAR_TOKEN = /\b(?=[A-Za-z0-9+\/]*[A-Za-z])(?=[A-Za-z0-9+\/]*\d)[A-Za-z0-9+\/]{30,}={0,2}/g;
  function tidyValue(label, v) {
    v = String(v == null ? '' : v).trim();
    if (PLACEHOLDER.test(v)) return '';
    var seen = {}, parts = v.split(/\s*(?:,|&|\|)\s*/).filter(function (x) {
      var k = x.toUpperCase().replace(/\s+/g, ' ');
      if (!x || PLACEHOLDER.test(x) || seen[k]) return false;
      seen[k] = true;
      return true;
    });
    if (!parts.length) return '';
    if (/^Status$/i.test(label)) return parts.map(function (x) { return x.charAt(0).toUpperCase() + x.slice(1).toLowerCase(); }).join(', ');
    if (parts.length < v.split(/\s*(?:,|&|\|)\s*/).length) v = parts.join(', ');
    v = v.replace(/(\d{1,2}\/\d{1,2}\/\d{4}\s+)([01]?\d|2[0-3])\/([0-5]\d)\/([0-5]\d)\b/g, '$1$2:$3:$4');
    if (/time/i.test(label)) v = v.replace(/^([01]?\d|2[0-3])\/([0-5]\d)\/([0-5]\d)$/, '$1:$2:$3');
    if (/aadhaar|id doc/i.test(label)) v = v.replace(AADHAAR_TOKEN, function (tok) { return tok + ' (encrypted reference, not the Aadhaar number)'; });
    return v;
  }
  function tidyRows(rows) {
    var out = [];
    (rows || []).forEach(function (r) {
      if (!r) return;
      var label = String(r[0]), v = tidyValue(label, r[1]);
      if (!v) return;
      if (/\bOTP\b/i.test(label) && /^\d{4,8}$/.test(v)) return;
      out.push([label, v]);
    });
    var labels = {};
    out.forEach(function (r) { labels[r[0].toLowerCase()] = true; });
    out = out.filter(function (r) { return !(/\s+raw$/i.test(r[0]) && labels[r[0].replace(/\s+raw$/i, '').toLowerCase()]); });
    // same value under several sub-labels of one field -> one row
    var merged = [], byKey = {};
    out.forEach(function (r) {
      var m = /^(.*) › (.*)$/.exec(r[0]);
      if (!m) { merged.push(r); return; }
      var k = m[1] + '\u0000' + r[1];
      if (byKey[k]) { byKey[k].subs.push(m[2]); return; }
      byKey[k] = { row: [r[0], r[1]], prefix: m[1], subs: [m[2]] };
      merged.push(byKey[k].row);
    });
    Object.keys(byKey).forEach(function (k) {
      var x = byKey[k];
      if (x.subs.length > 1) x.row[0] = x.prefix + ' (' + x.subs.join(', ') + ')';
    });
    return merged;
  }

  /** "1989-05-05" / "05-05-1989" / "05/05/1989" / "05-May-1989" -> "1989-05-05 (37 yrs)"; anything else unchanged. */
  function dobWithAge(raw, now) {
    var v = clean(raw), p = parseDob(raw), y, m, d;
    if (!v) return '';
    if (!p) return v;
    y = p[0]; m = p[1]; d = p[2];
    now = now || new Date();
    var age = now.getFullYear() - y - ((now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < d)) ? 1 : 0);
    return age >= 0 && age < 120 ? v + ' (' + age + ' yrs)' : v;
  }

  /** SDR lookup -> one heading + sections per tenure segment (newest first), each with its own links. */
  function sdrBlocks(res) {
    var blocks = [];
    // linkedNumbers (console lookups): each linked number's own segments, for activation date / name
    var linked = {};
    Object.keys(res.linkedNumbers || {}).forEach(function (ph) { linked[ph] = res.linkedNumbers[ph]; });
    // numbers already in this result aren't looked up again -- use their own records
    (res.tenure || []).forEach(function (t) {
      if ((res.linkedNumbers || {})[t.phone]) return;
      var act = t.activationInfo || {};
      (linked[t.phone] = linked[t.phone] || []).push({ phone: t.phone, segmentIndex: t.segmentIndex, subscriberName: t.subscriberName,
        operator: t.operator, chronoStart: t.chronoStart, chronoEnd: t.chronoEnd,
        activationDate: t.activationDateRaw || act.activationDate || act.posDate || '' });
    });
    function linkedSegs(phone, segIdx) {
      var all = linked[phone] || [];
      var want = (segIdx || []).filter(function (i) { return i !== '' && i != null; }).map(String);
      var hit = all.filter(function (x) { return want.indexOf(String(x.segmentIndex)) !== -1; });
      return hit.length ? hit : all;
    }
    function joinU(list, sep) {
      var out = [];
      list.forEach(function (v) { v = clean(v); if (v && out.indexOf(v) === -1) out.push(v); });
      return out.join(sep || ' / ');
    }
    function span(segs) {
      var st = segs.map(function (x) { return x.chronoStart; }).filter(Boolean).sort();
      var en = segs.map(function (x) { return x.chronoEnd; }).filter(Boolean).sort();
      return st.length || en.length ? (st[0] || '?') + ' → ' + (en[en.length - 1] || '?') : '';
    }
    function uniqueBy(list, key) {
      var seen = {};
      return list.filter(function (x) { if (seen[x[key]]) return false; seen[x[key]] = true; return true; });
    }
    var segKey = function (o) { return o.phone + '|' + o.recordType + '|' + o.segmentIndex; };
    var tenure = newestFirst(res.tenure);
    var tierRank = { DEFINITE: 0, VERIFIED: 1, LIKELY: 2, SELF_REPORTED: 3 };
    if (!tenure.length) return [{ type: 'note', tone: 'muted', text: 'No subscriber record found.' }];
    // The number's records, grouped into PEOPLE: same first name and the same date of birth (or one has none).
    // A reused number's earlier holder stays a separate person. Each person's linked numbers are listed ONCE,
    // merged across all their records, so a number gets one row with its strongest confidence (user report,
    // 2026-10-17: the same 15-20 numbers were repeated under every record, with conflicting confidence).
    var groups = personGroups(tenure), listedIn = listedByGroups(groups);
    // Holder timeline (user, 2026-10-22): a mobile search shows the number's holders newest first and ONE holder's
    // page -- res.selectedHolder, set by the console, 0 = the current holder -- with "More details" for that holder
    // only; after it, that holder's linked numbers (the full lookup, cut to the holder)
    if (res.currentOwnerOnly || res.selectedHolder != null) {
      var hi = Math.min(Math.max(0, Number(res.selectedHolder) || 0), groups.length - 1);
      // shown even for a single holder (user, 2026-10-23); buildReport moves it to the top of the report
      blocks.push(timelineBlock(groups, hi));
      groups[hi].forEach(segmentBlocks);
      if (res.currentOwnerOnly) {
        blocks.push({ type: 'note', tone: 'muted', text: (hi ? 'Previous holder' : 'Current holder') +
          ' only. Not searched yet: alternate numbers, family and associates.' });
        blocks.push({ type: 'action', act: 'sdr-more', phone: tenure[0].phone, holder: hi, text: 'More details' });
        return blocks;
      }
      linkTables(groups[hi], listedIn[hi]);
      return tailNotes();
    }
    groups.forEach(function (segs, gi) {
      segs.forEach(segmentBlocks);
      linkTables(segs, listedIn[gi]);
    });
    return tailNotes();

    function tailNotes() {
    var listers = uniqueBy(res.listedBy || [], 'phone').length;
    if (res.listedByTotal > listers) blocks.push({ type: 'note', tone: 'warn', text: 'This number is given as a contact on ' +
      res.listedByTotal + ' other subscribers\' forms (a shared or business number is likely). The latest ' + listers + ' are shown.' });
    if (res.listedByError) blocks.push({ type: 'note', tone: 'warn', text: 'Could not check which other subscribers list this number as a contact.' });
    if (res.linkedTruncated) blocks.push({ type: 'note', tone: 'warn', text: 'Activation date and details shown for the first 30 of ' +
      res.linkedTruncated + ' linked numbers -- search a number to see the rest.' });
    return blocks;
    }

    /** The holders bar: one entry per person, newest first; also printed (share text / PDF) as a table. */
    function timelineBlock(groups, hi) {
      var items = groups.map(function (segs, i) {
        return { index: i, current: i === 0, selected: i === hi, period: span(segs),
          name: joinU(segs.map(function (x) { return clean(x.subscriberName); })) || '(no name)',
          operator: joinU(segs.map(function (x) { return x.operator; })) };
      });
      return { type: 'timeline', title: 'Holders of this number — newest first', phone: tenure[0].phone, items: items,
        head: ['Holder', 'Name', 'Operator', 'Period'],
        rows: items.map(function (x) {
          return [(x.current ? 'Current' : 'Previous') + (x.selected ? ' (this report)' : ''), x.name, x.operator, x.period];
        }) };
    }

    /** One record: its heading and sections (subscriber, address, connection, activation, KYC, contacts, bank, source). */
    function segmentBlocks(t) {
      var from = blocks.length;
      var la = t.localAddressParsed, pa = t.permanentAddressParsed;
      var local = addr(la) || [t.localAddressHouseNo, t.localAddressStreet, t.localAddressLocality, t.localAddressPincode].filter(Boolean).map(clean).join(', ');
      var perm = addr(pa) || [t.permanentAddressHouseNo, t.permanentAddressStreet, t.permanentAddressLocality, t.permanentAddressPincode].filter(Boolean).map(clean).join(', ');
      var periods = String(t.periods || '').split('|').filter(Boolean).sort(function (a, b) { return periodKey(a).localeCompare(periodKey(b)); });
      var tags = [];
      if (t.boundaryType) tags.push({ text: t.boundaryType.replace(/_/g, ' '), tone: BOUNDARY_TONE[t.boundaryType] || 'muted' });
      if (t.confidence) tags.push({ text: t.confidence === 'ok' ? 'confidence ok' : 'needs review', tone: t.confidence === 'ok' ? 'good' : 'bad' });
      arr(t.flags).forEach(function (f) { tags.push({ text: f.replace(/^SRC_/, ''), tone: 'muted' }); });
      blocks.push({ type: 'heading', level: 2, text: clean(t.subscriberName || '(no name)') + '  ·  ' + t.phone + '  ·  ' +
        [t.operator, String(t.recordType || '').replace(/_/g, ' ')].filter(Boolean).join(' ') + '  ·  ' + (t.chronoStart || '?') + ' → ' + (t.chronoEnd || '?'), tags: tags });
      blocks.push({ type: 'kv', title: 'Subscriber', rows: [
        ['Name', clean(t.subscriberName)], ['Gender', t.gender], ['Date of birth', dobLine(t.dateOfBirth)],
        ['Guardian', t.guardian ? ((la && la.relation ? la.relation + ' ' : '') + clean(t.guardian)) : ''], ['Email', t.emailId],
        ['Aadhaar', arr(t.aadhaarFull).concat(arr(t.aadhaarMaskedLast4).map(function (x) { return 'XXXX XXXX ' + x; })).join(', ')],
        ['Aadhaar conflict', t.aadhaarConflict ? 'Different Aadhaars across snapshots' : ''], ['PAN', t.panNumber],
        ['ID documents', arr(t.idDocs).map(function (d) {
          return (d.type || d.typeAsRecorded || 'ID') + ' ' + (d.number || '') + (d.valid === false ? ' (invalid)' : '') + (d.masked ? ' (masked)' : '');
        }).join('; ')]].concat(kvRows(t.identityExtra, '')) });
      blocks.push({ type: 'kv', title: 'Address', rows: [['Local', local], ['Permanent', perm && perm !== local ? perm : (perm ? 'Same as local' : '')]]
        .concat(otherAddressRows(t.otherAddresses)) });
      blocks.push({ type: 'kv', title: 'Connection', rows: [
        ['Operator', t.operatorLabels && t.operatorLabels !== t.operator ? t.operator + ' (seen as ' + t.operatorLabels + ')' : t.operator],
        ['Previous operator', t.prevOperator], ['Status', clean(t.statusSet)], ['Activation date', t.activationDateRaw],
        ['SIM swap', t.simSwapDate], ['Termination', t.terminationDate],
        ['Tenure', (t.chronoStart || '?') + ' → ' + (t.chronoEnd || '?')], ['Review reason', t.reviewReason]]
        .concat(kvRows(t.simIds, 'SIM')).concat(kvRows(t.lifecycleInfo, '')) });
      blocks.push({ type: 'kv', title: 'Activation / point of sale', rows: kvRows(t.activationInfo, '') });
      blocks.push({ type: 'kv', title: 'KYC', rows: kvRows(t.kycInfo, '') });
      blocks.push({ type: 'kv', title: 'Contact numbers on the form', rows: [['Alternate number', t.alternatePhone], ['Owner', t.altContactNoOwner],
        ['Relation', t.altNumRelation]].concat(kvRows(t.contactsInfo, '')) });
      blocks.push({ type: 'kv', title: 'Bank', rows: kvRows(t.bankInfo, '') });
      var other = {};
      Object.keys(t).forEach(function (f) { if (SDR_SHOWN.indexOf(f) === -1) other[f] = t[f]; });
      blocks.push({ type: 'kv', title: 'Source', rows: [
        ['Seen in', periods.length + ' snapshot' + (periods.length === 1 ? '' : 's') + ' (' + (t.rowCount || '?') + ' rows)'],
        ['Periods', periods.join(', ')], ['First file', refFile(t.firstRef)], ['Last file', refFile(t.lastRef)]]
        .concat(kvRows(t.mediaRefs, 'Media')).concat(kvRows(t.extraFields, '')).concat(kvRows(other, '')) });
      for (var i = from; i < blocks.length; i++) if (blocks[i].type === 'kv') blocks[i].rows = tidyRows(blocks[i].rows);
    }

    /** One person's linked numbers, merged across all of their records (segs). */
    /**
     * Numbers whose own form lists the searched number (SDR listedBy_, user 2026-10-22) -> per person group, the
     * listings made while that person held the number (most overlap; else the nearest in time).
     */
    function listedByGroups(groups) {
      var out = groups.map(function () { return []; });
      var day = function (s, end) { var t = Date.parse(String(s || '').slice(0, 10)); return isNaN(t) ? (end ? Infinity : -Infinity) : t; };
      (res.listedBy || []).forEach(function (x) {
        var xs = day(x.chronoStart), xe = day(x.chronoEnd, true), best = 0, bestScore = -Infinity;
        groups.forEach(function (segs, gi) {
          var score = Math.max.apply(null, segs.map(function (t) {
            var s = Math.max(xs, day(t.chronoStart)), e = Math.min(xe, day(t.chronoEnd, true));
            return e - s;   // overlap when positive, minus the gap when not
          }));
          if (score > bestScore) { bestScore = score; best = gi; }
        });
        out[best].push(x);
      });
      return out;
    }

    function linkTables(segs, listed) {
      // the subscriber's own DOB / form details for the friend-by-age and relation wording
      var t = segs.filter(function (x) { return realDob(x.dateOfBirth); })[0] || segs[0];
      // Linked numbers, in three places (user's classification, 2026-10-15), each number shown once --
      // the first place it qualifies for wins:
      //   Alternate Numbers           the same person: same-person links, alternate numbers whose own record is
      //                               this person, a form signed from the subscriber's own number
      //   Associate Numbers › Family  household / family members: family links, alternate numbers of another
      //                               person at the same address (or self-reported as family)
      //   Associate Numbers › Related every other alternate contact / reference number: a friend when the two
      //                               ages are within FRIEND_AGE_GAP years, else unknown
      var keys = {};
      segs.forEach(function (x) { keys[segKey(x)] = true; });
      var mine = function (list) { return (list || []).filter(function (x) { return keys[segKey(x)]; }); };
      var assoc = uniqueBy(mine(res.associates), 'altPhone');
      var refs = mine(res.referenceNumbers);
      var placed = {};
      placed[t.phone] = true;
      var assocSegs = function (a) {
        var ref = String(a.altSegmentRef || '').split('#');
        return linkedSegs(a.altPhone, ref[0] === a.altPhone ? [ref[1]] : []);
      };
      var formLabel = function (a) {
        return a.basis === 'verified' ? 'verified against its own record' : a.basis === 'self_reported' ? 'self-reported on the form' : (a.basis || '');
      };
      // the other direction: numbers whose own form lists this one (placed like the form's own links, each number once)
      listed = listed || [];
      var listerSegs = function (x) { var s = linkedSegs(x.phone, [x.segmentIndex]); return s.length ? s : [x]; };
      var listedAs = function (x) {
        var rel = clean(x.relation) ? ', relation recorded as ' + clean(x.relation) : '', nm = clean(x.name) ? ' (' + clean(x.name) + ')' : '';
        return x.role === 'alternate' ? 'its form lists this number as the alternate number' + rel :
          x.role === 'reference' ? 'its form gives this number as the local reference' + nm :
          x.role === 'signing' ? 'its form was signed from this number' + rel : 'its form lists this number as the office number' + nm;
      };

      // 1. Alternate Numbers -- one row per number (person rows repeat a number once per segment it matched)
      var byNum = {}, order = [];
      var addAlt = function (num, row) { if (!byNum[num]) { byNum[num] = []; order.push(num); } byNum[num].push(row); };
      mine(res.samePerson).forEach(function (x) { addAlt(x.otherPhone, x); });
      assoc.filter(function (a) { return a.category === 'Alternate Number'; }).forEach(function (a) {
        addAlt(a.altPhone, { tier: a.basis === 'verified' ? 'VERIFIED' : 'SELF_REPORTED', segs: assocSegs(a),
          basis: 'listed as the alternate number on the form, ' + formLabel(a) });
      });
      listed.filter(function (x) { return x.category === 'Alternate Number'; }).forEach(function (x) {
        addAlt(x.phone, { tier: x.basis === 'verified' ? 'VERIFIED' : 'SELF_REPORTED', segs: listerSegs(x),
          basis: listedAs(x) + ', ' + formLabel(x) });
      });
      refs.filter(function (r) { return /^self$/i.test(clean(r.relation)); }).forEach(function (r) {
        addAlt(r.otherPhone, { tier: 'SELF_REPORTED', basis: r.source.toLowerCase() + ' this number, relation recorded as Self' });
      });
      var same = order.map(function (num) {
        var rows = byNum[num].slice().sort(function (a, b) { return tierRank[a.tier] - tierRank[b.tier]; });
        var segs = rows[0].segs || linkedSegs(num, rows.map(function (x) { return x.otherSegmentIndex; }));
        var fromRows = rows.filter(function (x) { return x.otherChronoStart || x.otherChronoEnd; })
          .map(function (x) { return { chronoStart: x.otherChronoStart, chronoEnd: x.otherChronoEnd }; });
        var tenureOf = fromRows.length ? fromRows : segs;
        placed[num] = true;
        return { tier: rows[0].tier, end: span(tenureOf).split(' → ')[1] || '',
          cells: [num, joinU(rows.map(function (x) { return clean(x.otherName); })) || joinU(segs.map(function (x) { return clean(x.subscriberName); })),
            joinU(rows.map(function (x) {
              return [x.otherOperator, !x.otherRecordType || x.otherRecordType === 'mobile' ? '' : String(x.otherRecordType).replace(/_/g, ' ')].filter(Boolean).join(' ');
            })) || joinU(segs.map(function (x) { return x.operator; })),
            joinU(segs.map(function (x) { return x.activationDate; })), span(tenureOf),
            tag(TIER_LABEL[rows[0].tier] || rows[0].tier, TIER_TONE[rows[0].tier] || 'muted'),
            joinU(rows.filter(function (x) { return x.tier === rows[0].tier; }).map(function (x) { return x.basis; }), '; ')] };
      }).sort(function (a, b) { return (tierRank[a.tier] - tierRank[b.tier]) || b.end.localeCompare(a.end); });
      blocks.push({ type: 'table', title: 'Alternate Numbers — same person (' + same.length + ')',
        head: ['Number', 'Name', 'Operator', 'Activation date', 'Tenure', 'Confidence', 'Evidence'],
        rows: same.map(function (x) { return x.cells; }) });

      // 2. Associate Numbers › Family -- other PEOPLE of the household, most specific relation first
      var famBy = {}, famOrder = [], weakBy = {}, weakOrder = [];
      var business = mine(res.family).filter(function (x) { return x.relation === 'BUSINESS'; });
      var strongNum = {};
      mine(res.family).forEach(function (x) { if (x.relation !== 'BUSINESS' && !WEAK_FAMILY[x.relation]) strongNum[x.otherPhone] = true; });
      mine(res.family).forEach(function (x) {
        if (placed[x.otherPhone] || x.relation === 'BUSINESS') return;
        if (WEAK_FAMILY[x.relation]) {          // a number with a real family link shows there only
          if (strongNum[x.otherPhone]) return;
          if (!weakBy[x.otherPhone]) { weakBy[x.otherPhone] = []; weakOrder.push(x.otherPhone); }
          weakBy[x.otherPhone].push(x);
          return;
        }
        if (!famBy[x.otherPhone]) { famBy[x.otherPhone] = []; famOrder.push(x.otherPhone); }
        famBy[x.otherPhone].push(x);
      });
      var fam = famOrder.map(function (num) {
        var rows = famBy[num].slice().sort(function (a, b) { return (FAMILY_RANK[a.relation] || 9) - (FAMILY_RANK[b.relation] || 9); });
        var segs = linkedSegs(num, rows.map(function (x) { return x.otherSegmentIndex; }));
        var r0 = rows[0];
        placed[num] = true;
        return { rank: FAMILY_RANK[r0.relation] || 9, cells: [num, joinU(rows.map(function (x) { return clean(x.otherName); })),
          tag(FAMILY_LABEL[r0.relation] || r0.relation, FAMILY_TONE[r0.relation] || 'muted'),
          joinU(rows.map(function (x) { return dobWithAge(x.otherDob); })), joinU(rows.map(function (x) { return x.otherGuardian; })),
          joinU(rows.map(function (x) { return x.otherOperator; })), joinU(segs.map(function (x) { return x.activationDate; })),
          span(rows.map(function (x) { return { chronoStart: x.otherChronoStart, chronoEnd: x.otherChronoEnd }; })), r0.basis || ''] };
      });
      assoc.filter(function (a) { return a.category === 'Related Number' && !placed[a.altPhone]; }).forEach(function (a) {
        var segs = assocSegs(a);
        placed[a.altPhone] = true;
        fam.push({ rank: FAMILY_RANK.RELATED_NUMBER, cells: [a.altPhone, joinU(segs.map(function (x) { return clean(x.subscriberName); })),
          tag(FAMILY_LABEL.RELATED_NUMBER, FAMILY_TONE.RELATED_NUMBER),
          joinU(segs.map(function (x) { return dobWithAge(x.dateOfBirth); })), joinU(segs.map(function (x) { return x.guardian; })),
          joinU(segs.map(function (x) { return x.operator; })), joinU(segs.map(function (x) { return x.activationDate; })), span(segs),
          'listed as the alternate number on the form; ' + (a.basis === 'verified' ? 'another person at the same address' :
            'self-reported as ' + (clean(t.altNumRelation) || 'family'))] });
      });
      listed.filter(function (x) { return x.category === 'Related Number' && !placed[x.phone]; }).forEach(function (x) {
        var ls = listerSegs(x);
        placed[x.phone] = true;
        fam.push({ rank: FAMILY_RANK.RELATED_NUMBER, cells: [x.phone, joinU(ls.map(function (y) { return clean(y.subscriberName); })),
          tag(FAMILY_LABEL.LISTED_RELATED, FAMILY_TONE.RELATED_NUMBER),
          joinU(ls.map(function (y) { return dobWithAge(y.dateOfBirth); })), joinU(ls.map(function (y) { return y.guardian; })),
          joinU(ls.map(function (y) { return y.operator; }).concat([x.operator])), joinU(ls.map(function (y) { return y.activationDate; })), span([x]),
          listedAs(x) + '; ' + (x.basis === 'verified' ? 'another person at the same address' : 'self-reported as ' + (clean(x.relation) || 'family'))] });
      });
      fam.sort(function (a, b) { return a.rank - b.rank; });
      blocks.push({ type: 'table', title: 'Associate Numbers › Family — household / family members (' + fam.length + ')',
        head: ['Number', 'Name', 'Relation', 'Date of birth (age)', 'Guardian', 'Operator', 'Activation date', 'Tenure', 'Evidence'],
        rows: fam.map(function (x) { return x.cells; }) });

      // 2b. Associate Numbers › Possible relatives -- same guardian name in the same area, house not recorded:
      // a lead to check, not a family link (user rule, 2026-10-17)
      var weak = weakOrder.map(function (num) {
        var rows = weakBy[num];
        var segs = linkedSegs(num, rows.map(function (x) { return x.otherSegmentIndex; }));
        placed[num] = true;
        return [num, joinU(rows.map(function (x) { return clean(x.otherName); })),
          tag(FAMILY_LABEL[rows[0].relation] || rows[0].relation, 'muted'),
          joinU(rows.map(function (x) { return dobWithAge(x.otherDob); })), joinU(rows.map(function (x) { return x.otherGuardian; })),
          joinU(rows.map(function (x) { return x.otherOperator; })), joinU(segs.map(function (x) { return x.activationDate; })),
          span(rows.map(function (x) { return { chronoStart: x.otherChronoStart, chronoEnd: x.otherChronoEnd }; })), rows[0].basis || ''];
      });
      if (weak.length) blocks.push({ type: 'table',
        title: 'Associate Numbers › Possible relatives — same guardian name, same area, house not recorded (' + weak.length + ')',
        head: ['Number', 'Name', 'Link', 'Date of birth (age)', 'Guardian', 'Operator', 'Activation date', 'Tenure', 'Evidence'],
        rows: weak });

      // 3. Associate Numbers › Related -- every other number on the form: friend by age, else unknown
      var rel = [];
      var addRelated = function (num, segs, listedAs, isBusiness) {
        if (placed[num]) return;
        placed[num] = true;
        var gap = ageGap(t.dateOfBirth, segs.map(function (x) { return x.dateOfBirth; }));
        var friend = !isBusiness && gap != null && gap <= FRIEND_AGE_GAP;   // an organisation's DOB means nothing
        rel.push({ friend: friend, cells: [num, joinU(segs.map(function (x) { return clean(x.subscriberName); })),
          isBusiness ? tag(FAMILY_LABEL.BUSINESS, 'warn') : tag(friend ? 'Friend (similar age)' : 'Unknown', friend ? 'info' : 'muted'),
          joinU(segs.map(function (x) { return dobWithAge(x.dateOfBirth); })),
          gap == null ? 'DOB missing or a placeholder' : Math.round(gap) + ' yrs', listedAs,
          joinU(segs.map(function (x) { return x.operator; })), joinU(segs.map(function (x) { return x.activationDate; })), span(segs)] });
      };
      assoc.forEach(function (a) {
        addRelated(a.altPhone, assocSegs(a), 'alternate contact on the form, ' + (a.category === 'Unknown' ? 'no record to verify against' :
          a.basis === 'verified' ? 'a different person (verified)' : formLabel(a)));
      });
      refs.forEach(function (r) {
        addRelated(r.otherPhone, linkedSegs(r.otherPhone, []), r.source + (clean(r.name) ? ' (' + clean(r.name) + ')' : '') +
          (clean(r.relation) ? ', relation recorded as ' + clean(r.relation) : ''));
      });
      listed.forEach(function (x) { addRelated(x.phone, listerSegs(x), listedAs(x)); });
      business.forEach(function (x) {
        var segs = linkedSegs(x.otherPhone, [x.otherSegmentIndex]);   // empty past the linked-lookup cap: use the link's own fields
        addRelated(x.otherPhone, segs.length ? segs : [{ subscriberName: x.otherName, dateOfBirth: x.otherDob, operator: x.otherOperator,
          chronoStart: x.otherChronoStart, chronoEnd: x.otherChronoEnd }], x.basis, true);
      });
      rel.sort(function (a, b) { return (b.friend ? 1 : 0) - (a.friend ? 1 : 0); });
      blocks.push({ type: 'table', title: 'Associate Numbers › Related — alternate contacts / references, not family (' + rel.length + ')',
        head: ['Number', 'Name', 'Assessment', 'Date of birth (age)', 'Age gap', 'Listed as', 'Operator', 'Activation date', 'Tenure'],
        rows: rel.map(function (x) { return x.cells; }) });
    }
  }

  /**
   * SDR keys search (adminTestKeysLookup) -> who carries the value, then -- when the API expanded
   * them (10 numbers or fewer, SDR ADMIN_KEYS_EXPAND_MAX) -- each number's full record via sdrBlocks.
   */
  function sdrKeysBlocks(res) {
    var ms = res.keyMatches || [], seen = {}, rows = [];
    ms.forEach(function (m) {
      var k = m.phone + '|' + m.recordType + '|' + m.segmentIndex + '|' + m.key;
      if (seen[k]) return;
      seen[k] = true;
      rows.push([m.phone, clean(m.subscriberName), m.operator || '',
        [m.chronoStart, m.chronoEnd].filter(Boolean).join(' – '),
        humanize(String(m.keyType || '').toLowerCase()) + ': ' + clean(m.value) + (m.valid === false ? ' (format not valid)' : ''),
        m.keyPhoneCount ? String(m.keyPhoneCount) : '']);
    });
    var plan = (res.searchPlan || []).length ? [{ type: 'table', title: 'How the search ran', head: ['Step', 'Numbers'],
      rows: res.searchPlan.map(function (p) { return [p.search, String(p.numbers)]; }) }] : [];
    if (res.searchNote) plan.push({ type: 'note', tone: 'warn', text: res.searchNote });
    if (!rows.length) return plan.concat([{ type: 'note', tone: 'muted', text: plan.length
      ? 'No subscriber matches every field. Remove a field to widen the search.' : 'No subscriber record carries this value.' }]);
    var blocks = plan.concat([{ type: 'table', title: 'Subscribers carrying this value (' + (res.matchedNumbers || rows.length) + ' number' +
      ((res.matchedNumbers || rows.length) === 1 ? '' : 's') + ')',
      head: ['Number', 'Name', 'Operator', 'Tenure', 'Matched on', 'Numbers with this value'], rows: rows }]);
    if (res.keyMatchesTruncated) blocks.push({ type: 'note', tone: 'warn', text: 'More matches exist than one search returns -- narrow the search.' });
    if (res.tenure && res.tenure.length) blocks = blocks.concat(sdrBlocks(res));
    else blocks.push({ type: 'note', tone: 'muted', text: 'Search a number above to see its full subscriber record.' });
    return blocks;
  }

  /** Any other API: primitives -> key/value, arrays of objects -> tables, nested objects flattened. */
  // ------------------------------------------------------------ cell tower

  var CELLMAPPER_URL = 'https://cybernooby.github.io/cellmapper/';
  /** Shareable sector map: cybernooby cellmapper draws a 60° sector when az is given, a circle otherwise. */
  function cellMapLink(lat, lng, az, radiusM, info) {
    var q = ['lat=' + lat, 'lng=' + lng];
    if (az !== null && az !== undefined && az !== '' && isFinite(Number(az))) q.push('az=' + Number(az));
    q.push('radius=' + Math.round(radiusM || 1000));
    if (info) q.push('info=' + encodeURIComponent(info));
    return CELLMAPPER_URL + '?' + q.join('&');
  }
  var CELL_MATCH = { lac_area: 'Approximate area of its LAC — cell not in the database', lac_missing: 'Approximate — LAC was missing from the query',
    hex_lac_short: 'Hex LAC read without its leading zero', approx: 'Approximate — matched another antenna of the same site' };

  /** Cell ID API answer (adminTestLookup) -> identity, location, map and, for an area, the nearest known cells. */
  function cellBlocks(res, query) {
    var blocks = [];
    (res.results || []).forEach(function (r) {
      var area = r.matchType === 'lac_area';
      var kind = area || r.matchType === 'lac_missing' || r.matchType === 'hex_lac_short' ? r.matchType : r.approximate ? 'approx' : '';
      var lat = Number(r.latitude), lng = Number(r.longitude);
      var hasPos = isFinite(lat) && isFinite(lng) && !(lat === 0 && lng === 0);
      var az = r.azimuth === null || r.azimuth === '' || r.azimuth === undefined || !isFinite(Number(r.azimuth)) ? null : Number(r.azimuth);
      var radiusM = area ? Math.max(500, Math.round((r.areaRadiusKm || 1) * 1000)) : 1000;
      var title = [r.operator, r.circle].filter(Boolean).join(' · ') || 'Cell tower';
      blocks.push({ type: 'heading', level: 2, text: title + '  ·  ' + (r.cgiKey || query),
        tags: [kind ? { text: area ? 'approximate area' : 'approximate', tone: 'warn' } : { text: 'exact match', tone: 'good' }] });
      if (kind) blocks.push({ type: 'note', tone: 'warn', text: CELL_MATCH[kind] + (area ? '. The position below is the centre of the known cells of LAC ' + r.lac +
        ', not the tower itself.' : '.') });
      blocks.push({ type: 'kv', title: 'Cell identity', rows: [
        ['MCC', r.mcc ? r.mcc + (r.mcc === '404' || r.mcc === '405' ? ' (India)' : '') : ''], ['MNC', r.mnc], ['Operator', r.operator], ['Circle', r.circle],
        ['LAC', r.lac], ['Cell ID', r.cellId], ['Stored as', r.storedKey && r.storedKey !== String(r.cgiKey).replace(/\D/g, '') ? r.storedKey : ''],
        ['Matched cell', r.approximate && !area && r.matchedCgiKey ? r.matchedCgiKey : ''], ['Radio', r.radioType ? String(r.radioType).toUpperCase() : '']] });
      blocks.push({ type: 'kv', title: area ? 'Approximate area' : 'Tower location', rows: [
        [area ? 'Centre' : 'Latitude, longitude', hasPos ? lat.toFixed(6) + ', ' + lng.toFixed(6) : 'not recorded'],
        ['Azimuth', area ? '' : az === null ? 'not recorded' : az + '°'],
        ['Area radius', area ? r.areaRadiusKm + ' km (90% of ' + r.areaCells + ' known cells), farthest ' + r.areaRadiusMaxKm + ' km' : ''],
        ['Address', area ? '' : clean(r.address)]] });
      if (hasPos) {
        var info = (r.cgiKey || query) + (title !== 'Cell tower' ? ' · ' + title : '') + (area ? ' · approximate area of LAC ' + r.lac : az !== null ? ' · azimuth ' + az + '°' : '');
        // a LAC area also plots its nearest known cells (each with its own sector), so the map shows real towers
        var points = area ? (r.nearestKnownCells || []).filter(function (c) { return isFinite(Number(c.latitude)) && isFinite(Number(c.longitude)); })
          .map(function (c) { return { lat: Number(c.latitude), lng: Number(c.longitude), az: c.azimuth == null ? null : Number(c.azimuth),
            label: c.cgiKey + ' · ' + c.distanceKm + ' km from centre' + (c.azimuth == null ? '' : ' · azimuth ' + c.azimuth + '°') + (c.address ? ' · ' + clean(c.address) : '') }; }) : [];
        blocks.push({ type: 'map', lat: lat, lng: lng, az: area ? null : az, radiusM: radiusM, area: area, label: info, points: points,
          link: cellMapLink(lat.toFixed(6), lng.toFixed(6), area ? null : az, radiusM, info) });
      }
      if (area && (r.nearestKnownCells || []).length) {
        blocks.push({ type: 'table', title: 'Nearest known cells of LAC ' + r.lac + ' (blue on the map)', head: ['Cell', 'From centre', 'Azimuth', 'Radio', 'Position', 'Address'],
          rows: r.nearestKnownCells.map(function (c) {
            return [c.cgiKey, c.distanceKm + ' km', c.azimuth == null ? '' : c.azimuth + '°', c.radioType ? String(c.radioType).toUpperCase() : '',
              c.latitude != null ? Number(c.latitude).toFixed(5) + ', ' + Number(c.longitude).toFixed(5) : '', clean(c.address)];
          }) });
      }
      if ((r.otherAntennas || []).length) {
        blocks.push({ type: 'table', title: 'Other antennas at this site', head: ['Cell', 'Radio', 'Azimuth'],
          rows: r.otherAntennas.map(function (o) { return [o.cgiKey, o.radioType || '', o.azimuth == null ? '' : o.azimuth + '°']; }) });
      }
    });
    if ((res.notFound || []).length) {
      blocks.push({ type: 'note', tone: 'muted', text: 'Not in the cell database: ' + res.notFound.join(', ') +
        '. Write the ID with separators (e.g. 404-19-20615-62103) to get its LAC\'s approximate area.' });
    }
    return blocks;
  }

  /**
   * Crime records for the people in the SDR results (Crime.gs crimeCheck_). Excise / Police rows carry no
   * phone or DOB, so every row says WHY it matched and how sure: STRONG (name + father/husband + the same house)
   * or POSSIBLE (name + father/husband + a shared place / taluk / district -- verify before use).
   */
  /** Shallow copy of a CRIME/crimeCheck result item keeping only subjects belonging to holderKeys (user, 2026-11-28). */
  function crimeForHolder(item, holderKeys) {
    if (!item || item.apiId !== 'CRIME' || item.fn !== 'crimeCheck' || !item.ok || !item.result || !Array.isArray(holderKeys)) return item;
    var want = {};
    holderKeys.forEach(function (k) { want[k] = true; });
    var subs = (item.result.subjects || []).filter(function (s) {
      if (!s || !Array.isArray(s.keys) || !s.keys.length) return true;
      return s.keys.some(function (k) { return !!want[k]; });
    });
    var copy = {}, res = {};
    Object.keys(item).forEach(function (k) { copy[k] = item[k]; });
    Object.keys(item.result).forEach(function (k) { res[k] = item.result[k]; });
    res.subjects = subs;
    copy.result = res;
    return copy;
  }

  function crimeBlocks(res) {
    var blocks = [];
    var subs = res.subjects || [];
    if (!subs.length) return blocks;
    subs.forEach(function (s) {
      var who = clean(s.name) + (s.guardian ? ' (father/husband ' + clean(s.guardian) + ')' : '') +
        ((s.phones || []).length ? '  ·  ' + s.phones.join(', ') : '');
      // records of the same names whose age at the case does not fit this DOB (CrimeMatch.ageCheck, 2026-10-21)
      var ageNote = s.ageExcluded ? { type: 'note', tone: 'muted', clientText: '', text: s.ageExcluded + ' record' +
        (s.ageExcluded === 1 ? '' : 's') + ' with the same name and father/husband name left out: the age written in the case ' +
        'does not fit this date of birth (another generation of the family).' } : null;
      if (!(s.matches || []).length && !s.commonName) {
        blocks.push({ type: 'note', tone: 'muted', text: 'No crime record found for ' + who + '.' });
        if (ageNote) blocks.push(ageNote);
        return;
      }
      blocks.push({ type: 'heading', level: 2, text: who, tags: (s.matches || []).length ?
        [{ text: s.matches.length + ' record' + (s.matches.length === 1 ? '' : 's'), tone: s.matches.some(function (m) { return m.tier === 'STRONG'; }) ? 'bad' : 'warn', keep: true }] : [] });
      if ((s.matches || []).length) {
        blocks.push({ type: 'table', title: 'Cases', head: ['Match', 'Case', 'Office / district', 'Sections', 'Status', 'Seized', 'Accused as recorded', 'Matched on'],
          rows: s.matches.map(function (m) {
            var acc = [m.accusedType, clean(m.accusedName) + (m.relative ? ' s/o-w/o ' + clean(m.relative) : ''), clean(m.house)]
              .filter(function (x) { return x; }).join(' · ') + (m.coAccused ? '  (+' + m.coAccused + ' co-accused)' : '');
            return [
              m.tier === 'STRONG' ? { tag: true, text: 'STRONG', tone: 'bad' } : { tag: true, text: 'POSSIBLE · verify', tone: 'warn' },
              m.source + (m.extra === undefined || (m.crimeNo != null && m.crimeNo !== '') || m.year ?   // a Sources row may have no case number at all
                ' ' + (m.crimeNo != null && m.crimeNo !== '' ? m.crimeNo : '?') + '/' + (m.year || '?') : '') + (m.date ? ' · ' + m.date : ''),
              [clean(m.office), clean(m.district)].filter(function (x) { return x; }).join(' · '),
              clean(m.sections), [clean(m.status), m.arrestedAt ? 'arrested at ' + clean(m.arrestedAt) : '', clean(m.extra)].filter(function (x) { return x; }).join(' · '),
              (m.seized || []).concat(m.vehicle ? ['Vehicle ' + m.vehicle] : []).join('; '),
              acc,
              (m.reasons || []).join('; ') + (m.detailsLoaded === false ? ' (case details not loaded)' : '')
            ];
          }) });
      }
      // photos of the matched accused (Sources tables): on screen only, the share text and the PDF skip this block
      var pics = (s.matches || []).filter(function (m) { return m.photo; }).map(function (m) {
        return { src: m.photo, caption: clean(m.accusedName) + ' · ' + m.source + (m.tier === 'STRONG' ? '' : ' (possible)') };
      });
      if (pics.length) blocks.push({ type: 'photos', title: 'Photos on record', items: pics });
      if (ageNote) blocks.push(ageNote);
      if (s.commonName) {
        blocks.push({ type: 'note', tone: 'warn', text: s.commonName.people + ' different accused share this name and father/husband name in the ' +
          'subscriber\'s taluk/district (' + s.commonName.cases + ' cases) -- too common to link to this person. Search them with more details ' +
          '(house name, place) before relying on any.',
          clientText: s.commonName.people + ' different accused in the area share this name -- too common to link to this person without more details.' });
      }
    });
    if (res.casesCapped) blocks.push({ type: 'note', tone: 'warn', text: 'Details loaded for the first ' + res.casesCapped + ' cases only.' });
    if (res.photosCapped) blocks.push({ type: 'note', tone: 'muted', text: 'Photos shown for the first ' + res.photosCapped + ' matches only.' });
    if (res.detailError) blocks.push({ type: 'note', tone: 'warn', text: 'Some case details could not be loaded: ' + res.detailError });
    blocks.push({ type: 'note', tone: 'muted', text: 'Checked ' + (res.sources || []).join(', ') + '. These records have no phone number or date of ' +
      'birth: matches are by name + father/husband name + address. STRONG = house name or place also matches; POSSIBLE = only the taluk/district ' +
      'matches -- confirm with the case records before use.',
      clientText: 'STRONG = very likely the same person; POSSIBLE = not confirmed. Check the case records before use.' });
    return blocks;
  }

  /** A typed case number (Crime.gs crimeCaseSearch_): each case's details + every accused, or why nothing matched. */
  function crimeCaseBlocks(res) {
    var blocks = [];
    (res.cases || []).forEach(function (c) {
      blocks.push({ type: 'heading', level: 2, text: c.source + '  CR ' + c.crimeNo + '/' + c.year + '  ·  ' + clean(c.office),
        tags: c.fit === 'closest' ? [{ text: 'closest office name', tone: 'warn', keep: true }] : [] });
      blocks.push({ type: 'kv', title: 'Case', rows: [
        ['Crime No', c.crimeNo + '/' + c.year], [c.src === 'ARREST' ? 'Date of arrest' : 'Date of detection', clean(c.date)], ['Registered office', clean(c.office)],
        ['Detecting office', clean(c.detectOffice)], [c.src === 'ARREST' ? 'Arresting officer' : 'Detecting officer', clean(c.officer)],
        ['District', [clean(c.district), c.zone ? clean(c.zone) + ' zone' : ''].filter(function (x) { return x; }).join(' · ')],
        ['Sections', clean(c.sections)], ['Status', clean(c.status)],
        ['Seized', (c.seized || []).join('; ')], ['Vehicle', clean(c.vehicle)]
      ].filter(function (row) { return row[1]; }) });
      var acc = c.accused || [];
      if (acc.length) {
        var police = c.src === 'POLICE', arrest = c.src === 'ARREST';
        blocks.push({ type: 'table', title: 'Accused (' + acc.length + ')',
          head: arrest ? ['Name', 'Father', 'Age', 'Address', 'Arrested'] : police ? ['Name', 'Address'] : ['#', 'Name', 'Father / husband', 'House', 'Address'],
          rows: acc.map(function (a) {
            return arrest ? [clean(a.name), clean(a.relative), clean(a.age), clean(a.address), clean(a.arrested)]
              : police ? [clean(a.name), clean(a.address)] : [clean(a.type), clean(a.name), clean(a.relative), clean(a.house), clean(a.address)];
          }) });
      } else {
        // ~1 in 3 Excise cases from 2020 on have no accused rows in the imported data (measured 2026-10-17)
        blocks.push({ type: 'note', tone: 'muted', text: 'The imported data has no accused rows for this case.' });
      }
    });
    (res.notes || []).forEach(function (n) { blocks.push({ type: 'note', tone: n.tone || 'muted', text: n.text }); });
    if (!(res.cases || []).length && !(res.notes || []).length) blocks.push({ type: 'note', tone: 'muted', text: 'No case found.' });
    blocks.push({ type: 'note', tone: 'muted', text: 'Searched ' + (res.searched || []).join(', ') + '.', clientText: '' });
    return blocks;
  }

  var OC_FREEMAIL = { 'gmail.com': 1, 'googlemail.com': 1, 'yahoo.com': 1, 'yahoo.co.in': 1, 'yahoo.in': 1, 'ymail.com': 1,
    'hotmail.com': 1, 'outlook.com': 1, 'live.com': 1, 'msn.com': 1, 'rediffmail.com': 1, 'icloud.com': 1, 'me.com': 1,
    'proton.me': 1, 'protonmail.com': 1, 'aol.com': 1, 'zoho.com': 1 };
  var OC_SKIP_KEY = /^(aadhaar|pan|voter|driving|dl|passport|ration|gst|imsi|iccid|imei|tac|cgi|cell|lac|mcc|mnc|bank|ifsc|micr|account|caf|txn|ref|id documents?|stored as|matched cell|record|first file|last file|periods|seen in|content hash|chrono|review reason|boundary|confidence|age gap|status|seized|sections|vehicle|crime no|date of birth|dob|gender|operator|tenure|activation|sim swap|termination|pin|pincode|numbers with this value)$/i;

  /** Extracts safe, deduplicated public-OSINT entities from a displayed report model (user, 2026-12-01). */
  function extractOsintEntities(model) {
    var out = [], seen = {};
    if (!model) return { query: '', total: 0, items: [] };
    function isSensitive(v) {
      var c = String(v || '').replace(/[\s-]/g, '').toUpperCase();
      return /^[2-9]\d{11}$/.test(c) || /^[A-Z]{5}\d{4}[A-Z]$/.test(c);
    }
    function add(kind, value, priority, context) {
      var v = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
      if (!v || isSensitive(v) || /[*X]{3,}/i.test(v)) return;
      if (kind === 'EMAIL') v = v.toLowerCase();
      if (kind === 'DOMAIN') v = v.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[\/:?#]/)[0];
      if (kind === 'IP') v = v.toLowerCase();
      var k = kind + '|' + v.toLowerCase();
      if (seen[k]) {
        if (priority < seen[k].priority) seen[k].priority = priority;
        if (context && !seen[k].context) seen[k].context = context;
        return;
      }
      var obj = { kind: kind, value: v, priority: priority, context: String(context || '').trim().slice(0, 80) };
      seen[k] = obj;
      out.push(obj);
    }
    function addPhonesFromText(txt, priority) {
      var s = String(txt || '');
      if (/[2-9]\d{11}|\d{14,}/.test(s.replace(/[\s-]/g, ''))) return;   // skip Aadhaar / IMEI / IMSI / card strings
      var re = /(?:^|[^0-9])(?:\+?91[\s-]?)?([6-9]\d{9})(?![0-9])/g, m;
      while ((m = re.exec(s)) !== null) add('PHONE', m[1], priority, '');
    }
    function addEmailsFromText(txt, priority) {
      var re = /\b([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g, m;
      while ((m = re.exec(String(txt || ''))) !== null) {
        var em = m[1].toLowerCase();
        add('EMAIL', em, priority, '');
        var dom = em.split('@')[1];
        if (dom && !OC_FREEMAIL[dom]) add('DOMAIN', dom, priority + 1, 'email domain');
      }
    }
    function cleanPersonName(raw) {
      var s = clean(raw).replace(/\s*\((?:father|husband|guardian|s\/o|w\/o|d\/o)[^)]*\)/gi, '')
        .replace(/\b(?:s\/o|w\/o|d\/o|c\/o)\b.*$/i, '').replace(/^(?:MR|MRS|MS|MISS|DR|SRI|SHRI|SMT)\.?\s+/i, '').trim();
      if (!s || s === NOT_RECORDED || /^\(no name\)$/i.test(s) || /^unknown$/i.test(s) || s.length < 3 || /^\d+$/.test(s)) return '';
      return s;
    }
    function placeFromRows(rows) {
      var p = '';
      (rows || []).forEach(function (r) {
        if (p || !r) return;
        var lb = String(r[0] || '').toLowerCase(), val = clean(cellText(r[1]));
        if (!val || val === NOT_RECORDED) return;
        if (/^(district|city|location|present address|local|office \/ district)$/.test(lb)) {
          var parts = val.split(',').map(function (x) { return x.trim(); }).filter(Boolean);
          p = parts.length > 1 ? parts[parts.length - 1].replace(/\b\d{6}\b/g, '').trim() : parts[0];
        }
      });
      return p;
    }

    // 1. Seed from top-level query if it is a single clean identifier (not a crime case or multi-field summary)
    var q = String(model.query || '').trim();
    if (q && q.indexOf(' · ') === -1 && !/\b(cr|crime)\b\.?\s*\d+/i.test(q) && !/^\d{1,5}\s*\/\s*\d{2,4}$/.test(q)) {
      var qc = q.replace(/[\s()-]/g, '');
      if (/^[\w.\-]+@[A-Za-z][A-Za-z0-9]*$/.test(q)) {
        add('USERNAME', q, 1, 'UPI handle');
        var lp = digits(q.split('@')[0]);
        if (/^[6-9]\d{9}$/.test(lp)) add('PHONE', lp, 1, '');
      } else if (/^[^\s@]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(q)) {
        addEmailsFromText(q, 1);
      } else if (/^\d{1,3}(\.\d{1,3}){3}$/.test(q)) {
        add('IP', q, 1, '');
      } else if (/^(?:\+?91|0)?([6-9]\d{9})$/.test(qc)) {
        add('PHONE', qc.slice(-10), 1, '');
      } else if (/^(?:https?:\/\/)?(?:www\.)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[\/:?#].*)?$/i.test(q)) {
        add('DOMAIN', q, 1, '');
      } else if (/^@[A-Za-z0-9._-]{2,50}$/.test(q)) {
        add('USERNAME', q.slice(1), 1, '');
      }
    }

    // 2. Extract from visible report blocks (skip timeline, action, map, photos, notes, and any existing OSINT Collection section)
    var inCollect = false, sectionPlace = '', sectionNames = [];
    (model.blocks || []).forEach(function (blk) {
      if (!blk) return;
      if (blk.osintCollect) { inCollect = true; return; }
      if (blk.type === 'heading' && blk.level !== 2) {
        inCollect = /^(OSINT Collection|Public OSINT)\b/i.test(String(blk.text || ''));
        sectionPlace = ''; sectionNames = [];
        return;
      }
      if (inCollect) return;
      if (blk.type === 'heading' && blk.level === 2) {
        sectionPlace = ''; sectionNames = [];
        addPhonesFromText(blk.text, 2);
        return;
      }
      if (blk.type === 'kv') {
        var place = placeFromRows(blk.rows);
        if (place && !sectionPlace) {
          sectionPlace = place;
          sectionNames.forEach(function (nmObj) { if (!nmObj.context) nmObj.context = place; });
        }
        (blk.rows || []).forEach(function (r) {
          if (!r) return;
          var label = String(r[0] || '').trim(), val = clean(cellText(r[1]));
          if (!val || val === NOT_RECORDED || OC_SKIP_KEY.test(label)) return;
          if (/^(email|e-mail)/i.test(label)) { addEmailsFromText(val, 2); return; }
          if (/^(upi|vpa|username|preferred username|handle)/i.test(label)) { add('USERNAME', val, 2, ''); return; }
          if (/^(domain|website|site|registrar url|reverse|host)/i.test(label)) { add('DOMAIN', val, 2, ''); return; }
          if (/^(ip|ip address|host ip)/i.test(label)) { add('IP', val, 2, ''); return; }
          if (/(phone|mobile|alternate|contact|msisdn|vlr)/i.test(label)) { addPhonesFromText(val, 2); return; }
          if (/^(name|subscriber|registrant.*name|holder|owner)$/i.test(label)) {
            var nm = cleanPersonName(val);
            if (nm) {
              add('NAME', nm, 3, place || sectionPlace);
              if (seen['NAME|' + nm.toLowerCase()]) sectionNames.push(seen['NAME|' + nm.toLowerCase()]);
            }
            return;
          }
          addEmailsFromText(val, 4);
        });
        return;
      }
      if (blk.type === 'table') {
        var head = blk.head || [];
        var isNumberTable = /^(Alternate|Associate|Numbers|Subscribers)/i.test(String(blk.title || ''));
        (blk.rows || []).forEach(function (row) {
          (row || []).forEach(function (c, j) {
            var h = String(head[j] || '').trim(), val = clean(cellText(c));
            if (!val || val === NOT_RECORDED || OC_SKIP_KEY.test(h) || isLinkCell(c)) return;
            if (/^(number|phone|mobile|phone numbers|msisdn|vlr)$/i.test(h)) { addPhonesFromText(val, isNumberTable ? 4 : 3); return; }
            if (/^(email|e-mail)/i.test(h)) { addEmailsFromText(val, 2); return; }
            if (/^(domain|website|host)/i.test(h)) { add('DOMAIN', val, 2, ''); return; }
            if (/^(ip|ip address)/i.test(h)) { add('IP', val, 2, ''); return; }
            if (/^(name|accused as recorded)$/i.test(h)) {
              var nm = cleanPersonName(val);
              if (nm) add('NAME', nm, 5, '');
              return;
            }
            addEmailsFromText(val, 4);
          });
        });
      }
    });

    out.sort(function (a, b) { return a.priority - b.priority; });
    var items = out.slice(0, 15).map(function (x) {
      return x.context ? { kind: x.kind, value: x.value, context: x.context } : { kind: x.kind, value: x.value };
    });
    return { query: q, total: out.length, items: items };
  }

  /** Renders Google_OSINT_Collection_API responses into Report.html blocks (user, 2026-12-01). */
  function osintCollectBlocks(res) {
    var blocks = [];
    var entities = (res && res.entities) || [];
    if (!entities.length) return [{ type: 'note', tone: 'muted', text: 'No public OSINT findings for the extracted items.' }];
    if (res.truncated) {
      blocks.push({ type: 'note', tone: 'info', text: 'Checked the top ' + entities.length + ' of ' + res.totalExtracted + ' extracted items (batch cap).' });
    }
    if (res.skippedSensitive) {
      blocks.push({ type: 'note', tone: 'muted', text: res.skippedSensitive + ' sensitive ID number(s) were excluded from external OSINT queries.' });
    }
    entities.forEach(function (ent) {
      var found = (ent.findings || []).filter(function (f) { return f.status === 'found'; });
      var issues = (ent.findings || []).filter(function (f) { return f.status === 'rate_limited' || f.status === 'error'; });
      var tags = [{ text: found.length ? found.length + ' hit' + (found.length === 1 ? '' : 's') : 'links only', tone: found.length ? 'good' : 'muted', keep: true }];
      if (ent.fromCache) tags.push({ text: 'cached', tone: 'muted' });
      blocks.push({ type: 'heading', level: 2, text: ent.kind + '  ·  ' + ent.value + (ent.context ? ' (' + ent.context + ')' : ''), tags: tags });
      if (ent.note) blocks.push({ type: 'note', tone: 'muted', text: ent.note });
      if (found.length || issues.length) {
        var rows = found.map(function (f) { return [f.label || f.provider, f.summary]; });
        issues.forEach(function (f) { rows.push([f.label || f.provider, f.summary]); });
        blocks.push({ type: 'kv', title: 'Public findings', rows: rows });
      }
      found.forEach(function (f) {
        if (!f.data) return;
        if (f.provider === 'crt_sh' && (f.data.hosts || []).length) {
          blocks.push({ type: 'table', title: 'TLS certificate hosts (' + (f.data.certCount || f.data.hosts.length) + ' certs)',
            head: ['Host / SAN', 'Issuers'], rows: [[f.data.hosts.join(', '), (f.data.issuers || []).join(', ')]] });
        } else if (f.provider === 'wikidata' && (f.data.matches || []).length) {
          blocks.push({ type: 'table', title: 'Wikidata matches', head: ['Entity', 'Description', 'Link'],
            rows: f.data.matches.map(function (m) { return [m.label, m.description, m.url ? { link: m.url, text: 'Wikidata' } : '']; }) });
        } else if (Array.isArray(f.data.results) && f.data.results.length) {
          var tblTitle = f.provider === 'hn_search' ? 'Hacker News mentions' : f.provider === 'duckduckgo_ia' ? 'DuckDuckGo references' : 'Public web mentions';
          blocks.push({ type: 'table', title: tblTitle, head: ['Title', 'Snippet', 'Link'],
            rows: f.data.results.map(function (r) { return [r.title, r.snippet, r.link ? { link: r.link, text: 'Open' } : '']; }) });
        } else if (f.provider === 'keybase' && (f.data.proofs || []).length) {
          blocks.push({ type: 'table', title: 'Keybase verified proofs', head: ['Service', 'Handle'],
            rows: f.data.proofs.map(function (p) { return [p.service, p.handle]; }) });
        } else if (f.provider === 'shodan_internetdb' && ((f.data.vulns || []).length || (f.data.hostnames || []).length)) {
          blocks.push({ type: 'kv', title: 'Shodan InternetDB details', rows: [
            ['Ports', (f.data.ports || []).join(', ')],
            ['Hostnames', (f.data.hostnames || []).join(', ')],
            ['Known CVEs', (f.data.vulns || []).join(', ')],
            ['Tags', (f.data.tags || []).join(', ')]
          ].filter(function (r) { return r[1]; }) });
        } else if (f.provider === 'github_email' && (f.data.users || []).length) {
          blocks.push({ type: 'table', title: 'GitHub accounts', head: ['Username', 'Profile'],
            rows: f.data.users.map(function (u) { return [u.login, u.url ? { link: u.url, text: 'GitHub' } : '']; }) });
        }
      });
      if ((ent.links || []).length) {
        blocks.push({ type: 'table', title: 'Investigate links', head: ['Platform', 'Category', 'Link'],
          rows: ent.links.map(function (l) { return [l.label, l.category || '', { link: l.url, text: 'Open ' + l.label }]; }) });
      }
    });
    return blocks;
  }

  function genericBlocks(res, title) {
    if (isEmpty(res)) return [{ type: 'note', tone: 'muted', text: 'No record found.' }];
    if (typeof res !== 'object') return [{ type: 'kv', title: title, rows: [['Result', fmtVal(res)]] }];
    if (Array.isArray(res)) return [arrayTable(res, title)];
    var blocks = [], rows = [], tables = [];
    Object.keys(res).forEach(function (k) {
      var v = res[k];
      if (isEmpty(v)) return;
      if (Array.isArray(v) && v.some(function (x) { return x && typeof x === 'object' && !Array.isArray(x); })) tables.push(arrayTable(v, humanize(k)));
      else if (v && typeof v === 'object' && !Array.isArray(v) && !looksLikeAddress(v) &&
        Object.keys(v).length >= 1 && Object.keys(v).every(function (kk) { return v[kk] && typeof v[kk] === 'object' && !Array.isArray(v[kk]); })) {
        // keyed collection ({ "<query value>": {row} }) -- one key/value block per entry
        Object.keys(v).forEach(function (kk) { blocks.push({ type: 'kv', title: humanize(k) + ' — ' + kk, rows: kvRows(v[kk], '') }); });
      } else if (looksLikeAddress(v)) {
        rows.push([humanize(k), addr(v)]);
      } else if (v && typeof v === 'object' && !Array.isArray(v)) {
        rows = rows.concat(kvRows(v, humanize(k)));
      } else {
        rows.push([humanize(k), fmtVal(v)]);
      }
    });
    if (rows.length) blocks.unshift({ type: 'kv', title: title, rows: rows });
    return blocks.concat(tables);
  }
  // "found" means data beyond the notFound* echo lists most APIs return alongside their results
  function hasData(res) {
    if (isEmpty(res)) return false;
    if (typeof res !== 'object' || Array.isArray(res)) return true;
    if ('tenure' in res || 'keyMatches' in res) {
      return ['tenure', 'associates', 'samePerson', 'family', 'listedBy', 'referenceNumbers', 'linkedNumbers', 'keyMatches']
        .some(function (k) { return !isEmpty(res[k]); });
    }
    if (Array.isArray(res.subjects)) return res.subjects.some(function (s) { return s && !isEmpty(s.matches); });
    if (Array.isArray(res.cases)) return !isEmpty(res.cases);
    if (Array.isArray(res.entities) && 'query' in res) return !isEmpty(res.entities);
    if (Array.isArray(res.entries) && 'pageSize' in res) return !isEmpty(res.entries);
    if (Array.isArray(res.rows) && ('phone' in res || 'query' in res)) return !isEmpty(res.rows);
    if (Array.isArray(res.trains)) return !isEmpty(res.trains);
    return Object.keys(res).some(function (k) {
      return !/notFound/i.test(k) &&
        !/^(matchedNumbers|currentOwnerOnly|otherRecords|listedByTotal|keyMatchesTruncated|restricted|count|total|page|pageSize|pages)$/i.test(k) &&
        !isEmpty(res[k]);
    });
  }
  function arrayTable(arr, title) {
    var objs = arr.filter(function (x) { return x && typeof x === 'object'; });
    if (!objs.length) return { type: 'kv', title: title, rows: [['Values', fmtVal(arr)]] };
    var cols = [];
    objs.forEach(function (o) { Object.keys(o).forEach(function (k) { if (cols.indexOf(k) === -1 && !isEmpty(o[k])) cols.push(k); }); });
    cols = cols.slice(0, 8);
    return { type: 'table', title: title + ' (' + objs.length + ')', head: cols.map(humanize),
      rows: objs.map(function (o) { return cols.map(function (c) { return fmtVal(o[c]); }); }) };
  }

  /**
   * results: lookup_many's items { apiId, fn, label, args, ok, result|error }.
   * Each becomes a heading + its blocks; errors and empty answers are kept as notes, never dropped.
   */
  function buildReport(query, results, catalog, caseRef) {
    var byId = {};
    (catalog || []).forEach(function (e) { byId[e.id] = e; });
    var blocks = [], sources = [];
    // OSINT lookups the console chained onto an ID search (Api.gs chainedOsintLookups_): hits render like any
    // result, the misses collapse into one line instead of a "no record" heading per number
    var chainMiss = [], chainShown = 0, chainTotal = 0;
    (results || []).forEach(function (r) {
      if (r.chained && r.apiId !== 'CRIME') { chainShown++; chainTotal = r.chainTotal || chainTotal; }
    });
    (results || []).forEach(function (r) {
      if (r.apiId === 'CRIME' && r.fn === 'crimeCaseSearch') {
        if (sources.indexOf('Crime records') === -1) sources.push('Crime records');
        var n = r.ok ? ((r.result || {}).cases || []).length : 0;
        blocks.push({ type: 'heading', text: 'Crime records · case search  —  ' + ((r.args || [])[0] || ''), clientText: 'Crime case  —  ' + ((r.args || [])[0] || ''),
          tags: [!r.ok ? { text: 'error', tone: 'bad' } : n ? { text: n + ' case' + (n === 1 ? '' : 's'), tone: 'bad' } : { text: 'no record', tone: 'muted' }] });
        if (!r.ok) { blocks.push({ type: 'note', tone: 'bad', text: r.error || 'Case search failed' }); return; }
        try { blocks = blocks.concat(crimeCaseBlocks(r.result || {})); } catch (e) {
          blocks.push({ type: 'note', tone: 'warn', text: 'Shown in plain form -- the formatter hit an unexpected value (' + String(e && e.message || e) + ').' });
          blocks = blocks.concat(genericBlocks(r.result, 'Result'));
        }
        return;
      }
      if (r.apiId === 'CRIME') {
        // not a catalog API: Crime.gs's check of the people in the SDR results
        if (sources.indexOf('Crime records') === -1) sources.push('Crime records');
        var hit = r.ok && (r.result.subjects || []).some(function (s) { return (s.matches || []).length; });
        blocks.push({ type: 'heading', text: 'Crime records · Excise (Abkari, NDPS) + Police  —  people in the SDR results above',
          clientText: 'Crime records  —  people in the results above',
          tags: [!r.ok ? { text: 'error', tone: 'bad' } : hit ? { text: 'found', tone: 'bad' } : { text: 'no record', tone: 'muted' }] });
        if (!r.ok) { blocks.push({ type: 'note', tone: 'bad', text: r.error || 'Crime check failed' }); return; }
        try { blocks = blocks.concat(crimeBlocks(r.result || {})); } catch (e) {
          blocks.push({ type: 'note', tone: 'warn', text: 'Shown in plain form -- the formatter hit an unexpected value (' + String(e && e.message || e) + ').' });
          blocks = blocks.concat(genericBlocks(r.result, 'Result'));
        }
        return;
      }
      if (r.chained && r.ok && !hasData(r.result)) { chainMiss.push((r.args || [])[0]); return; }
      var entry = byId[r.apiId] || { name: r.apiId, lookups: [] };
      var lk = (entry.lookups || []).filter(function (l) { return l.fn === r.fn; })[0] || {};
      if (sources.indexOf(entry.name) === -1) sources.push(entry.name);
      // some APIs answer with a JSON string (Cell ID does, to dodge a google.script.run encoding bug) -- read it as data
      if (r.ok && typeof r.result === 'string' && /^\s*[\[{]/.test(r.result)) { try { r.result = JSON.parse(r.result); } catch (e) {} }
      var head = entry.name + ' · ' + (r.label || lk.label || r.fn);
      var argText = (r.args || []).filter(function (a) { return a !== '' && a != null; }).map(function (a) {
        if (typeof a === 'object') {
          if (a.items && Array.isArray(a.items)) {
            return (a.query ? a.query + ' \u00b7 ' : '') + a.items.length + ' item' + (a.items.length === 1 ? '' : 's');
          }
          if (a.value) return (a.kind && a.kind !== 'AUTO' ? a.kind + ': ' : '') + a.value;
          if (a.query) return String(a.query);
          if (a.refresh || a.forceRefresh) return 'refresh';
          var ks = Object.keys(a).filter(function (k) { return a[k] !== '' && a[k] != null && a[k] !== false; });
          return ks.map(function (k) { return humanize(k) + ': ' + a[k]; }).join(' \u00b7 ');
        }
        if (typeof a !== 'string' || a.charAt(0) !== '{') return a;
        try {
          var o = JSON.parse(a);
          return Object.keys(o).filter(function (k) { return k !== 'idType' || o.idNumber; }).map(function (k) { return humanize(k) + ': ' + o[k]; }).join(' · ');
        } catch (e) { return a; }
      }).filter(Boolean).join(' / ');
      var found = lk.renderer === 'cell' ? !!(r.result && (r.result.results || []).length) : hasData(r.result);
      // the client console's view names the lookup, never the API / data source behind it (clientView)
      var clientHead = r.apiId === 'OSINT_COLLECTION' ? 'Public OSINT' : String(r.label || lk.label || r.fn).replace(/\bLeak records?\b/i, 'Other records');
      var hBlk = { type: 'heading', text: head + (argText ? '  —  ' + argText : ''), clientText: clientHead + (argText ? '  —  ' + argText : ''), tags: [r.ok ? (!found ? { text: 'no record', tone: 'muted' } : { text: 'found', tone: 'good' }) : { text: 'error', tone: 'bad' }] };
      if (r.apiId === 'OSINT_COLLECTION') hBlk.osintCollect = true;
      blocks.push(hBlk);
      if (!r.ok) { blocks.push({ type: 'note', tone: 'bad', text: r.error || 'Lookup failed' }); return; }
      var b;
      try {
        b = lk.renderer === 'cell' ? cellBlocks(r.result || {}, argText) : lk.renderer === 'sdr' ? sdrBlocks(r.result || {}) : lk.renderer === 'sdrkeys' ? sdrKeysBlocks(r.result || {}) : lk.renderer === 'osintcollect' ? osintCollectBlocks(r.result || {}) : hasData(r.result) ? genericBlocks(r.result, 'Result')
          : [{ type: 'note', tone: 'muted', text: 'No record found' + (argText ? ' for ' + argText : '') + '.' }];
      } catch (e) {
        // never lose a result to a formatting bug: show it plainly and say so
        b = [{ type: 'note', tone: 'warn', text: 'Shown in plain form -- the formatter hit an unexpected value (' + String(e && e.message || e) + ').' }];
        try { b = b.concat(genericBlocks(r.result, 'Result')); } catch (e2) { b.push({ type: 'note', tone: 'muted', text: JSON.stringify(r.result).slice(0, 4000) }); }
      }
      if (r.apiId === 'OSINT_COLLECTION') b.forEach(function (x) { x.osintCollect = true; });
      blocks = blocks.concat(b);
    });
    if (chainMiss.length || chainTotal > chainShown) {
      blocks.push({ type: 'heading', text: 'OSINT · Leak records for the numbers found above', clientText: 'Other records for the numbers found above',
        tags: [{ text: (chainShown - chainMiss.length) + ' of ' + chainShown + ' found', tone: chainShown > chainMiss.length ? 'good' : 'muted' }] });
      if (chainMiss.length) blocks.push({ type: 'note', tone: 'muted', text: 'No leak record for: ' + chainMiss.join(', ') + '.',
        clientText: 'No other records for: ' + chainMiss.join(', ') + '.' });
      if (chainTotal > chainShown) blocks.push({ type: 'note', tone: 'warn', text: 'Only the first ' + chainShown + ' of ' + chainTotal +
        ' numbers were checked in OSINT -- search the rest individually.', clientText: 'Only the first ' + chainShown + ' of ' + chainTotal +
        ' numbers were checked -- search the rest individually.' });
    }
    // the holders bar opens the report, above every section (user, 2026-10-23)
    var tl = blocks.filter(function (b) { return b.type === 'timeline'; })[0];
    if (tl) blocks = [tl].concat(blocks.filter(function (b) { return b !== tl; }));
    // first-search holder note + "More details" button sit at the bottom, below OSINT and crime records (user, 2026-11-28)
    var isHoldTail = function (b) { return b.type === 'action' || (b.type === 'note' && /^(Current|Previous) holder only/.test(String(b.text || ''))); };
    var holdTail = blocks.filter(isHoldTail);
    if (holdTail.length) blocks = blocks.filter(function (b) { return !isHoldTail(b); }).concat(holdTail);
    return { title: 'Lookup report', subtitle: query, query: query, caseRef: caseRef || '', sources: sources, blocks: blocks };
  }

  // ------------------------------------------------------------ outputs

  function isLinkCell(c) { return !!(c && typeof c === 'object' && typeof c.link === 'string' && /^https?:\/\//i.test(c.link)); }
  function cellText(c) {
    if (c && typeof c === 'object') {
      if (c.tag) return c.text;
      if (typeof c.link === 'string') return (c.text && c.text !== c.link) ? c.text + ': ' + c.link : c.link;
    }
    return String(c == null ? '' : c);
  }
  function linkShareVal(c, vFn) { return (c.text && c.text !== c.link ? vFn(c.text) + ': ' : '') + c.link; }

  function reportToHtml(model) {
    return reportBodyHtml(model) + (model.blocks && model.blocks.length ? '<div class="alert alert-danger rp-disclaimer">' + esc(DISCLAIMER) + '</div>' : '');
  }
  function reportBodyHtml(model) {
    return (model.blocks || []).map(function (b) {
      if (b.type === 'heading') {
        return '<div class="rp-head' + (b.level === 2 ? ' sub' : '') + '"><span class="rp-title">' + esc(b.text) + '</span>' +
          (b.tags || []).map(function (t) { return ' <span class="tag ' + esc(t.tone || 'muted') + '">' + esc(t.text) + '</span>'; }).join('') + '</div>';
      }
      if (b.type === 'kv') {
        var rows = (b.rows || []).filter(function (r) { return r && !isEmpty(r[1]); });
        if (!rows.length) return '';
        return '<div class="rp-sec"><h3>' + esc(b.title || '') + '</h3><div class="kv">' + rows.map(function (r) {
          var vHtml = isLinkCell(r[1]) ? '<a href="' + esc(r[1].link) + '" target="_blank" rel="noopener noreferrer">' + esc(r[1].text || r[1].link) + ' ↗</a>' : esc(r[1]);
          return '<div class="k">' + esc(r[0]) + '</div><div class="v">' + vHtml + '</div>';
        }).join('') + '</div></div>';
      }
      if (b.type === 'table') {
        if (!(b.rows || []).length) return '';
        var head = b.head || [];
        return '<div class="rp-sec"><h3>' + esc(b.title || '') + '</h3><div class="table-wrap"><table><thead><tr>' +
          head.map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('') + '</tr></thead><tbody>' +
          b.rows.map(function (r) {
            return '<tr>' + r.map(function (c, colIdx) {
              if (c && typeof c === 'object' && c.tag) return '<td><span class="tag ' + esc(c.tone) + '">' + esc(c.text) + '</span></td>';
              if (isLinkCell(c)) return '<td><a href="' + esc(c.link) + '" target="_blank" rel="noopener noreferrer">' + esc(c.text || c.link) + ' ↗</a></td>';
              if (/^(number|phone|phone number|alternate phone)$/i.test(String(head[colIdx] || '').trim()) && typeof c === 'string') {
                var ph = c.trim();
                if (/^[6-9]\d{9}$/.test(ph)) return '<td><button type="button" class="linkish mono" data-pivot-phone="' + esc(ph) + '">' + esc(ph) + ' ↗</button></td>';
              }
              return '<td>' + esc(c) + '</td>';
            }).join('') + '</tr>';
          }).join('') + '</tbody></table></div></div>';
      }
      if (b.type === 'map') {
        return '<div class="rp-sec"><h3>Map</h3><div class="rp-map" data-lat="' + esc(b.lat) + '" data-lng="' + esc(b.lng) + '" data-az="' + esc(b.az === null ? '' : b.az) +
          '" data-radius="' + esc(b.radiusM) + '" data-area="' + (b.area ? '1' : '') + '" data-label="' + esc(b.label) +
          '" data-points="' + esc(JSON.stringify(b.points || [])) + '"' + (b.fitAll ? ' data-fit="all"' : '') + (b.color ? ' data-color="' + esc(b.color) + '"' : '') + '></div>' +
          '<div class="small" style="margin-top:6px"><a href="' + esc(b.link) + '" target="_blank" rel="noopener">' + esc(b.linkText || 'Open sector map ↗') + '</a></div></div>';
      }
      if (b.type === 'photos') {
        return '<div class="rp-sec"><h3>' + esc(b.title || 'Photos') + '</h3><div style="display:flex;flex-wrap:wrap;gap:12px">' +
          (b.items || []).filter(function (x) { return /^data:image\//.test(String(x.src || '')); }).map(function (x) {
            return '<figure style="margin:0;max-width:150px"><img src="' + esc(x.src) + '" alt="' + esc(x.caption) + '" style="max-width:150px;max-height:180px;border-radius:6px;display:block">' +
              '<figcaption class="small" style="margin-top:4px">' + esc(x.caption) + '</figcaption></figure>';
          }).join('') + '</div></div>';
      }
      if (b.type === 'note') return '<div class="alert ' + (b.tone === 'bad' ? 'alert-danger' : b.tone === 'warn' ? 'alert-warning' : 'alert-info') + ' rp-note">' + esc(b.text) + '</div>';
      // on screen only: the share text and the PDF skip 'action' blocks (they print no unknown block types)
      if (b.type === 'action') return '<div class="rp-sec rp-action"><button class="btn" type="button" data-more="' + esc(b.act) + '" data-phone="' + esc(b.phone) +
        '"' + (b.holder != null ? ' data-holder="' + esc(b.holder) + '"' : '') + '>' + esc(b.text) + '</button></div>';
      // the holders bar on screen (the share text and the PDF print its rows as a table)
      if (b.type === 'timeline') {
        return '<div class="rp-sec rp-timeline"><h3>' + esc(b.title || '') + '</h3><div class="rp-tl-bar" role="tablist">' +
          (b.items || []).map(function (x) {
            return '<button type="button" role="tab" class="rp-tl-item' + (x.selected ? ' active' : '') + '" aria-selected="' + (x.selected ? 'true' : 'false') +
              '" data-holder="' + esc(x.index) + '" data-phone="' + esc(b.phone) + '"><span class="rp-tl-tag">' + (x.current ? 'Current holder' : 'Previous holder') +
              '</span><span class="rp-tl-name">' + esc(x.name) + '</span><span class="rp-tl-sub">' + esc([x.operator, x.period].filter(Boolean).join(' · ')) + '</span></button>';
          }).join('') + '</div></div>';
      }
      return '';
    }).join('');
  }

  /**
   * Share text in each messenger's OWN formatting only -- no icons, emoji or decorative symbols (user, 2026-10-17):
   *   WhatsApp  *bold*  _italic_  ```monospace```  "- " list items   (faq.whatsapp.com/539178204879377)
   *   Telegram  **bold**  __italic__  `monospace`, never nested       (Telegram's message-box markdown)
   *   plain     no markup (Messenger, SMS, email)
   * Section titles are italic, items are "- Label: value" lines, table rows are numbered "Column: value" lines.
   * The separators the screen uses (· — → ›) are written as plain punctuation / words.
   */
  function plainText(s) {
    return String(s == null ? '' : s).replace(/\s*·\s*/g, ', ').replace(/\s*[—–]\s*/g, ' - ').replace(/\s*→\s*/g, ' to ')
      .replace(/\s*›\s*/g, ' - ').replace(/…/g, '...')
      .replace(/[←-⇿⌀-⏿①-➿⬀-⯿️]|[\uD83C-\uDBFF][\uDC00-\uDFFF]/g, '')
      .replace(/ {2,}/g, ' ').trim();
  }
  function reportToText(model, format, opts) {
    opts = opts || {};
    var wa = format === 'whatsapp', tg = format === 'telegram';
    var B = wa ? '*' : tg ? '**' : '', I = wa ? '_' : tg ? '__' : '', M = wa ? '```' : tg ? '`' : '';
    // a value's own * _ ~ ` must not open or close formatting. WhatsApp has no escape, so there they become the
    // nearest look-alike characters, only where they could act as markup (next to a space or the edge); Telegram
    // only reacts to doubled markers, which get split.
    var SUB = { '*': '∗', '_': 'ˍ', '~': '∼' };
    function v(s) {
      s = plainText(s);
      if (!wa && !tg) return s;
      s = s.replace(/`/g, "'");
      return tg ? s.replace(/\*\*|__|~~|\|\|/g, function (x) { return x.charAt(0) + '​' + x.charAt(1); })
        : s.replace(/(^|[^A-Za-z0-9])([*_~])|([*_~])(?=[^A-Za-z0-9]|$)/g, function (x, pre, c1, c2) { return c1 ? pre + SUB[c1] : SUB[c2]; });
    }
    function b(s) { s = v(s); return s ? B + s + B : ''; }
    function i(s) { s = v(s); return s ? I + s + I : ''; }
    function m(s) { s = v(s); return s ? M + s + M : ''; }
    function tags(list) {
      var t = (list || []).map(function (x) { return plainText(x.text); }).filter(Boolean);
      return t.length ? '(' + t.map(function (x) { return x.charAt(0).toUpperCase() + x.slice(1); }).join(', ') + ')' : '';
    }
    var L = [];
    L.push(b('TRINETRA ' + String(model.title || 'Lookup report').toUpperCase()));
    L.push('Query: ' + m(model.query || ''));
    if (model.caseRef) L.push('Case: ' + v(model.caseRef));
    if (model.generatedBy) L.push('Report Generated By: ' + v(model.generatedBy));   // Client Console: the signed-in officer
    if ((model.sources || []).length) L.push('Sources: ' + v(model.sources.join(', ')));
    (model.blocks || []).forEach(function (blk) {
      if (blk.type === 'heading') {
        L.push('');
        if (blk.level !== 2) L.push('');
        var tg2 = v(tags(blk.tags));
        L.push(b(String(blk.text || '').replace(/\s*·\s*/g, ' - ')) + (tg2 ? ' ' + tg2 : ''));
      } else if (blk.type === 'kv') {
        var rows = (blk.rows || []).filter(function (r) { return r && !isEmpty(r[1]); });
        if (!rows.length || (opts.compact && /^(Source|Other details|KYC|Bank)$/.test(blk.title || ''))) return;
        L.push('');
        if (blk.title) L.push(i(blk.title));
        rows.forEach(function (r) { L.push('- ' + v(r[0]) + ': ' + (isLinkCell(r[1]) ? linkShareVal(r[1], v) : v(r[1]))); });
      } else if (blk.type === 'table' || blk.type === 'timeline') {
        if (!(blk.rows || []).length) return;
        L.push('');
        L.push(i(blk.title));
        blk.rows.forEach(function (r, n) {
          var parts = r.map(function (c, j) {
            if (isLinkCell(c)) return ((blk.head || [])[j] ? v(blk.head[j]) + ': ' : '') + linkShareVal(c, v);
            var t = plainText(cellText(c));
            return t ? ((blk.head || [])[j] ? v(blk.head[j]) + ': ' : '') + v(t) : '';
          }).filter(Boolean);
          L.push((n + 1) + '. ' + parts.join(', '));
        });
      } else if (blk.type === 'map') {
        L.push('Map: ' + blk.link);   // the raw URL, never inside markup, so every messenger keeps it clickable
      } else if (blk.type === 'note') {
        L.push(i(blk.text));
      }
    });
    L.push('');
    if (opts.reportId) L.push('Ref: ' + v(opts.reportId));
    L.push(DISCLAIMER);   // verbatim, never wrapped in markup -- always the last line
    return L.join('\n').replace(/\n{3,}/g, '\n\n');
  }

  // ------------------------------------------------------------ client console view
  /**
   * The Trinetra Client Console's copy of a report (user, 2026-10-17: "No need to show the source of the information
   * or the matching mechanism like name+guardian+dob or similar" -- client console only, the admin console keeps
   * everything). Applied to the finished model, so its screen, share text and PDF all lose the same things: the
   * sources list and API names, snapshot / file details, and every column or note that says HOW a record was
   * matched. Match strength (Confidence, STRONG / POSSIBLE) stays: it tells the officer how far to trust a row.
   */
  var CLIENT_DROP_ROW = /^(Source\b.*|Seen in|Periods|First file|Last file|Media\b.*|Review reason|Content hash|Chrono key source|Boundary type|Confidence)$/i;
  var CLIENT_DROP_COL = /^(Evidence|Matched on|Numbers with this value|Listed as|Age gap|Source|Source file|File)$/i;
  var CLIENT_TAG_TEXT = { 'Friend (similar age)': 'Friend', 'Household (same guardian + address)': 'Household',
    'Household (listed as alternate number)': 'Household', 'Household (lists this number as alternate)': 'Household', 'Business link (same signatory / office)': 'Business link',
    'Guardian (relation not recorded)': 'Guardian', 'POSSIBLE · verify': 'POSSIBLE' };
  function clientView(model) {
    var out = JSON.parse(JSON.stringify(model || {}));
    out.sources = [];
    out.blocks = (out.blocks || []).filter(function (b) {
      if (b.type === 'heading') {
        if (b.clientText) b.text = b.clientText;
        if (b.level === 2) b.tags = (b.tags || []).filter(function (t) { return t.keep; });   // record-type / quality / source flags
      } else if (b.type === 'note') {
        if ('clientText' in b) { if (!b.clientText) return false; b.text = b.clientText; }
      } else if (b.type === 'kv') {
        if (/^Source$/i.test(b.title || '')) b.title = 'Other details';
        // the full label ("Media › Customer photo") and its last part ("Review reason") are both checked
        b.rows = (b.rows || []).filter(function (r) { var k = String(r[0]); return !CLIENT_DROP_ROW.test(k) && !CLIENT_DROP_ROW.test(k.replace(/^.*›\s*/, '')); })
          .map(function (r) {
            if (String(r[0]) === 'Tenure') {
              var endPart = clean(String(r[1] || '').split('→').pop());
              return ['Possible Service End Date', (!endPart || endPart === '?') ? NOT_RECORDED : endPart];
            }
            return r;
          });
      } else if (b.type === 'table' || b.type === 'timeline') {
        if (/^How the search ran$/i.test(b.title || '')) return false;
        var keep = (b.head || []).map(function (h) { return !CLIENT_DROP_COL.test(h); });
        b.head = (b.head || []).filter(function (h, n) { return keep[n]; });
        b.rows = (b.rows || []).map(function (r) {
          return r.filter(function (c, n) { return keep[n] !== false; }).map(function (c) {
            return c && typeof c === 'object' && c.tag && CLIENT_TAG_TEXT[c.text] ? { tag: true, text: CLIENT_TAG_TEXT[c.text], tone: c.tone } : c;
          });
        });
      }
      delete b.clientText;
      return true;
    });
    return out;
  }

  /**
   * The Client Console's shared report -- copied text and PDF -- for a subscriber search (user, 2026-10-24): per
   * person only Operator & Circle, Name, Date of Birth, Guardian, Email, Present and Permanent Address, then the
   * warning. Everything about a mobile number is "OSINT" there (user, 2026-10-24): the section is "OSINT details",
   * built from the number's subscriber records with its OSINT records filling the gaps -- only records whose first
   * name matches, so a previous owner's email or address never lands on the current holder -- and a number found
   * only in OSINT gets a section of its own. A holder page (res.selectedHolder) gives that holder; any other result
   * gives each person in it. Circle: the Kerala SDR holds Kerala-circle subscribers, so the record's own circle when
   * recorded, else Kerala; an OSINT-only number takes its series' home circle. null = nothing about a mobile number
   * in the results (the full report is shared).
   */
  var NOT_RECORDED = 'Not recorded';
  function clientSummary(results, query, caseRef) {
    var osint = {}, osintOrder = [], homeCircle = '';
    (results || []).forEach(function (r) {
      if (!r || !r.ok || !r.result) return;
      if (r.apiId === 'OSINT') {
        (r.result.results || []).forEach(function (x) {
          var ph = String(x && x.phone || '').replace(/\D/g, '').slice(-10);
          if (!ph) return;
          if (!osint[ph]) { osint[ph] = []; osintOrder.push(ph); }
          osint[ph].push(x);
        });
      }
      if (r.apiId === 'MOBILE_CIRCLE') {
        Object.keys(r.result.results || {}).forEach(function (k) { var c = r.result.results[k]; if (!homeCircle && c && c.circle) homeCircle = clean(c.circle); });
      }
    });
    function fromList(list, f) { for (var i = 0; i < list.length; i++) { var x = clean(f(list[i])); if (x) return x; } return ''; }
    function osintAddr(x) {
      var parts = [x.address, x.city, x.state, x.pincode].map(clean).filter(Boolean);
      return parts.filter(function (p, i) { return !parts.slice(0, i).some(function (q) { return q.toLowerCase().indexOf(p.toLowerCase()) !== -1; }); }).join(', ');
    }
    function fieldClean(v) {
      var s = tidyValue('', clean(v));
      return s && !PLACEHOLDER.test(s) ? s : '';
    }
    function pickObjField(obj, keyRe, depth) {
      if (!obj || (depth || 0) > 2) return '';
      if (typeof obj === 'string') {
        var trimmed = obj.trim();
        if (!trimmed) return '';
        if (trimmed.charAt(0) === '{' || trimmed.charAt(0) === '[') {
          try { return pickObjField(JSON.parse(trimmed), keyRe, (depth || 0) + 1); } catch (e) {}
        }
        return '';
      }
      if (Array.isArray(obj)) {
        for (var i = 0; i < obj.length; i++) {
          var v = pickObjField(obj[i], keyRe, (depth || 0) + 1);
          if (v) return v;
        }
        return '';
      }
      if (typeof obj === 'object') {
        var keys = Object.keys(obj);
        for (var j = 0; j < keys.length; j++) {
          var k = keys[j];
          if (keyRe.test(k) && (typeof obj[k] !== 'object' || obj[k] == null)) {
            var val = fieldClean(obj[k]);
            if (val) return val;
          }
        }
        for (var j2 = 0; j2 < keys.length; j2++) {
          var sub = obj[keys[j2]];
          if (sub && typeof sub === 'object') {
            var nested = pickObjField(sub, keyRe, (depth || 0) + 1);
            if (nested) return nested;
          }
        }
      }
      return '';
    }
    function tenureNationality(t) {
      return fieldClean(t.nationality) ||
        pickObjField(t.identityExtra, /^(nationality|citizenship|nationality_raw|nationalityRaw)$/i, 0) ||
        pickObjField(t.kycInfo, /^(nationality|citizenship|nationality_raw|nationalityRaw)$/i, 0) ||
        pickObjField(t.extraFields, /nationalit|citizenship/i, 0);
    }
    function osintNationality(x) {
      var v = fieldClean(x.nationality) || pickObjField(x.extra, /nationalit|citizenship/i, 0);
      if (v) return v;
      if (typeof x.extra === 'string') {
        var m = x.extra.match(/\b(?:nationality|citizenship)\s*[:=]\s*([^|;\n,]+)/i);
        if (m) return fieldClean(m[1]);
      }
      return '';
    }
    function holderEndDate(segs) {
      var ends = (segs || []).map(function (t) { return fieldClean(t.chronoEnd); }).filter(Boolean).sort();
      return ends.length ? ends[ends.length - 1] : '';
    }
    function dedupeTokens(list) {
      var out = [], seen = {};
      (list || []).forEach(function (item) {
        String(item || '').split(/\s*,\s*/).forEach(function (part) {
          var s = fieldClean(part);
          var k = s.toLowerCase();
          if (s && !seen[k]) { seen[k] = true; out.push(s); }
        });
      });
      return out.join(', ');
    }
    function tenureCustomerType(t) {
      return fieldClean(t.customerType || t.custType) ||
        pickObjField(t.identityExtra, /^(customer_?type|cust_?type|subscriber_?type|customer_?category|user_?type|type_?of_?customer)$/i, 0) ||
        pickObjField(t.kycInfo, /^(customer_?type|cust_?type|subscriber_?type|customer_?category|user_?type|type_?of_?customer)$/i, 0) ||
        pickObjField(t.activationInfo, /^(customer_?type|cust_?type|subscriber_?type|customer_?category)$/i, 0) ||
        pickObjField(t.lifecycleInfo, /^(customer_?type|cust_?type|subscriber_?type|customer_?category)$/i, 0) ||
        pickObjField(t.extraFields, /customer.?type|cust.?type|subscriber.?type|customer.?category/i, 0);
    }
    function osintCustomerType(x) {
      return fieldClean(x.customerType) || pickObjField(x.extra, /customer.?type|cust.?type|subscriber.?type/i, 0);
    }
    function niceRecordType(raw) {
      var s = fieldClean(String(raw || '').replace(/_/g, ' '));
      if (!s) return '';
      if (/^(ftth|m2m|sim|gsm|cdma|voip)$/i.test(s)) return s.toUpperCase();
      return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
    }
    function tenureConnection(t) {
      var conn = fieldClean(t.connectionType || t.connection || t.serviceType) ||
        pickObjField(t.lifecycleInfo, /^(connection_?type|conn_?type|connection|service_?type|plan_?type|prepaid_?postpaid|subscriber_?plan|line_?type)$/i, 0) ||
        pickObjField(t.activationInfo, /^(connection_?type|conn_?type|connection|service_?type|plan_?type|prepaid_?postpaid|subscriber_?plan)$/i, 0) ||
        pickObjField(t.simIds, /^(connection_?type|service_?type|plan_?type|sim_?type)$/i, 0) ||
        pickObjField(t.kycInfo, /^(connection_?type|service_?type|plan_?type|prepaid_?postpaid)$/i, 0) ||
        pickObjField(t.extraFields, /connection.?type|service.?type|plan.?type|prepaid|postpaid/i, 0);
      var status = tidyValue('Status', clean(t.statusSet)) ||
        pickObjField(t.lifecycleInfo, /^(status|connection_?status|conn_?status|service_?status)$/i, 0);
      var rtRaw = String(t.recordType || '').trim();
      var rtNice = niceRecordType(rtRaw);
      var parts = [];
      if (rtNice && !/^mobile$/i.test(rtRaw)) parts.push(rtNice);
      if (conn) parts.push(conn);
      if (status) parts.push(status);
      if (!parts.length && rtNice) parts.push(rtNice);
      return dedupeTokens(parts);
    }
    function osintConnection(x) {
      return fieldClean(x.connectionType || x.connection || x.lineType) ||
        pickObjField(x.extra, /connection.?type|service.?type|plan.?type|line.?type|prepaid|postpaid/i, 0);
    }
    var sections = [], used = {};
    (results || []).forEach(function (r) {
      if (!r || !r.ok || r.apiId !== 'SDR' || !r.result) return;
      var tenure = newestFirst(r.result.tenure);
      if (!tenure.length) return;
      var groups = personGroups(tenure), holderMode = r.result.currentOwnerOnly || r.result.selectedHolder != null;
      var picks = holderMode ? [Math.min(Math.max(0, Number(r.result.selectedHolder) || 0), groups.length - 1)] : groups.map(function (g, i) { return i; });
      picks.forEach(function (gi) {
        var segs = groups[gi], ph = String(segs[0].phone || '').replace(/\D/g, '').slice(-10);
        // the newest record that has the field (a holder's older records often carry what the newest one lacks)
        function first(f) { return fromList(segs, f); }
        var name = first(function (t) { return t.subscriberName; }), given = firstName(name);
        used[ph] = true;
        // OSINT fills only the current holder's gaps, and only from records with the same first name (or no name)
        var os = holderMode && gi !== 0 ? [] : (osint[ph] || []).filter(function (x) { return !given || !firstName(x.name) || firstName(x.name) === given; });
        var present = first(function (t) {
          return addr(t.localAddressParsed) || [t.localAddressHouseNo, t.localAddressStreet, t.localAddressLocality, t.localAddressPincode].filter(Boolean).map(clean).join(', ');
        }) || fromList(os, osintAddr);
        var perm = first(function (t) {
          return addr(t.permanentAddressParsed) || [t.permanentAddressHouseNo, t.permanentAddressStreet, t.permanentAddressLocality, t.permanentAddressPincode].filter(Boolean).map(clean).join(', ');
        });
        var circle = first(function (t) { return (t.activationInfo || {}).circle; });
        circle = !circle || /^(KL|KERALA)$/i.test(circle) ? 'Kerala' : circle;
        sections.push({ phone: ph, which: holderMode ? (gi === 0 ? '' : 'previous holder') : null, rows: [
          ['Operator & Circle', [first(function (t) { return t.operator; }) || fromList(os, function (x) { return x.carrier; }), circle].filter(Boolean).join(', ')],
          ['Name', name || fromList(os, function (x) { return x.name; })],
          ['Date of Birth', dobWithAge(first(function (t) { return t.dateOfBirth; }) || fromList(os, function (x) { return x.dob; }))],
          ['Guardian', first(function (t) {
            var la = t.localAddressParsed;
            return t.guardian ? ((la && la.relation ? la.relation + ' ' : '') + clean(t.guardian)) : '';
          })],
          ['Email', first(function (t) { return t.emailId; }) || fromList(os, function (x) { return x.email; })],
          ['Present Address', present],
          ['Permanent Address', perm && perm === present ? 'Same as present address' : perm],
          ['Gender', first(function (t) { return fieldClean(t.gender) || pickObjField(t.identityExtra, /^(gender|sex)$/i, 0) || pickObjField(t.extraFields, /^(gender|sex)$/i, 0); }) || fromList(os, function (x) { return fieldClean(x.gender); })],
          ['Nationality', first(tenureNationality) || fromList(os, osintNationality)],
          ['Customer Type', first(tenureCustomerType) || fromList(os, osintCustomerType)],
          ['Connection', first(tenureConnection) || fromList(os, osintConnection)],
          ['Possible Service End Date', holderEndDate(segs)]] });
      });
    });
    osintOrder.forEach(function (ph) {
      if (used[ph]) return;
      var os = osint[ph];
      sections.push({ phone: ph, which: null, rows: [
        ['Operator & Circle', [fromList(os, function (x) { return x.carrier; }), homeCircle].filter(Boolean).join(', ')],
        ['Name', fromList(os, function (x) { return x.name; })],
        ['Date of Birth', dobWithAge(fromList(os, function (x) { return x.dob; }))],
        ['Guardian', ''],
        ['Email', fromList(os, function (x) { return x.email; })],
        ['Present Address', fromList(os, osintAddr)],
        ['Permanent Address', ''],
        ['Gender', fromList(os, function (x) { return fieldClean(x.gender); })],
        ['Nationality', fromList(os, osintNationality)],
        ['Customer Type', fromList(os, osintCustomerType)],
        ['Connection', fromList(os, osintConnection)],
        ['Possible Service End Date', '']] });
    });
    if (!sections.length) return null;
    var many = sections.filter(function (x) { return x.which === null; }).length > 1;
    var blocks = sections.map(function (x) {
      var byLabel = {};
      x.rows.forEach(function (r) { byLabel[r[0]] = r[1]; });
      // the user's layout (2026-10-24): identity, then addresses, then operator & circle
      return { type: 'kv', osint: true, title: 'OSINT detail' + (x.which ? ' · ' + x.which : many ? ' · ' + x.phone : ''),
        rows: OSINT_FIELDS.map(function (k) { return [k, byLabel[k] || NOT_RECORDED]; }) };   // every field, always
    });
    return { title: 'Lookup report', kind: 'osint', query: query, caseRef: caseRef || '', sources: [], blocks: blocks };
  }
  var OSINT_FIELDS = ['Name', 'Date of Birth', 'Gender', 'Nationality', 'Customer Type', 'Guardian', 'Email', 'Present Address', 'Permanent Address', 'Operator & Circle', 'Connection', 'Possible Service End Date'];
  var OSINT_GROUPS = [['Name', 'Date of Birth', 'Gender', 'Nationality', 'Customer Type', 'Guardian', 'Email'], ['Present Address', 'Permanent Address'], ['Operator & Circle', 'Connection', 'Possible Service End Date']];
  var OSINT_MONO = { 'Name': 1, 'Date of Birth': 1, 'Gender': 1, 'Nationality': 1, 'Customer Type': 1, 'Guardian': 1, 'Email': 1, 'Connection': 1, 'Possible Service End Date': 1 };
  var LIST_DROP = /^(Activation date|Tenure|Date of birth( \(age\))?|Guardian)$/i;     // left out of the shared number lists
  var SCREEN_LIST_DROP = /^(Activation date|Tenure)$/i;                                // ...and of the Client Console's page
  var LIST_VERDICT = /^(Confidence|Relation|Assessment|Link)$/i;                       // shown bold there

  /** "24 Oct 2026 at 2:54 PM IST" */
  function istStamp(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return '';
    var t = new Date(d.getTime() + 330 * 60000), h = t.getUTCHours(), mi = t.getUTCMinutes();
    var MONS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return t.getUTCDate() + ' ' + MONS[t.getUTCMonth()] + ' ' + t.getUTCFullYear() + ' at ' + ((h % 12) || 12) + ':' +
      (mi < 10 ? '0' : '') + mi + ' ' + (h < 12 ? 'AM' : 'PM') + ' IST';
  }

  /**
   * The OSINT report's share text in the user's exact WhatsApp layout (2026-10-24):
   *   *```TRINETRA LOOKUP REPORT```*        > *Query:* *`9497869688`* ...        *`OSINT DETAIL`*
   *   - *Name:* *```Vysakh S```*  (identity values bold monospace; age in italics)  - *Present Address:* plain
   *   *Confidential*: ```For Police / LEA only. ...```
   * Telegram can't combine bold with code and has no typed quote, so it gets the same lines with **bold** labels and
   * `code` values; plain text drops the markup.
   */
  function osintText(model, format, opts) {
    var wa = format === 'whatsapp', tg = format === 'telegram';
    var SUB = { '*': '∗', '_': 'ˍ', '~': '∼' };
    function v(s) {
      s = plainText(s);
      if (!wa && !tg) return s;
      s = s.replace(/`/g, "'");
      return tg ? s.replace(/\*\*|__|~~|\|\|/g, function (x) { return x.charAt(0) + '​' + x.charAt(1); })
        : s.replace(/(^|[^A-Za-z0-9])([*_~])|([*_~])(?=[^A-Za-z0-9]|$)/g, function (x, pre, c1, c2) { return c1 ? pre + SUB[c1] : SUB[c2]; });
    }
    function b(s) { return wa ? '*' + s + '*' : tg ? '**' + s + '**' : s; }
    function it(s) { return wa ? '_' + s + '_' : tg ? '__' + s + '__' : s; }
    function code(s) { return wa || tg ? '`' + s + '`' : s; }
    function mono(s) { return wa ? '```' + s + '```' : tg ? '`' + s + '`' : s; }
    function meta(label, val) { return (wa ? '> ' : '') + b(label + ':') + ' ' + val; }
    function idval(s) { return wa ? b(code(v(s))) : code(v(s)); }        // *`9497869688`* on WhatsApp
    var L = [wa ? b(mono('TRINETRA LOOKUP REPORT')) : b('TRINETRA LOOKUP REPORT'), ''];
    L.push(meta('Query', idval(model.query || '')));
    if (model.caseRef) L.push(meta('Case', v(model.caseRef)));
    if (model.generatedBy) L.push(meta('Report Generated By', idval(model.generatedBy)));
    var stamp = istStamp(model.generatedAt);
    if (stamp) L.push(meta('Generated On', v(stamp)));
    if (opts.reportId) L.push(meta('Ref', idval(opts.reportId)));
    // a section title: *`ALTERNATE NUMBERS - SAME PERSON (2)`* on WhatsApp, **...** on Telegram
    function section(t, tags) {
      var s = v(plainText(t).toUpperCase());
      var tg2 = (tags || []).map(function (x) { return plainText(x.text); }).filter(Boolean).join(', ');
      return (wa ? b(code(s)) : b(s)) + (tg2 ? ' ' + it('(' + v(tg2) + ')') : '');
    }
    (model.blocks || []).forEach(function (blk) {
      if (!blk.osint) return extraBlock(blk);
      var rows = {};
      (blk.rows || []).forEach(function (r) { rows[r[0]] = plainText(r[1]); });
      L.push('');
      L.push(section(String(blk.title || '').replace(/\s*·\s*/g, ' - ')));
      OSINT_GROUPS.forEach(function (group) {
        L.push('');
        group.forEach(function (k) {
          var val = rows[k] || NOT_RECORDED, out;
          if (val === NOT_RECORDED) out = it(NOT_RECORDED);
          else if (OSINT_MONO[k]) {
            var m = /^(.*?)\s*(\(.*\))$/.exec(val);       // "06-02-1991 (35 yrs)" -> value in monospace, age in italics
            out = m && m[1] && k === 'Date of Birth' ? (wa ? b(mono(v(m[1]))) : code(v(m[1]))) + ' ' + it(v(m[2]))
              : wa ? b(mono(v(val))) : code(v(val));
          } else out = v(val);
          L.push('- ' + b(k + ':') + ' ' + out);
        });
      });
    });
    /**
     * What "More details" added (user, 2026-10-24: copy / PDF must carry the Alternate, Associate and Crime details
     * too): each table row is a numbered line -- the number (or first column) as bold code, then "_Column:_ value"
     * pairs -- key-value sections are "- *Label:* value" lines, notes italic.
     */
    function extraBlock(blk) {
      if (blk.type === 'heading') {
        L.push('');
        // a person in the crime check: *```SUNDARAN (father/husband Nanchan), 9000000001```* (user, 2026-10-24)
        L.push(blk.level === 2 ? (wa ? b(mono(v(plainText(blk.text)))) : code(v(plainText(blk.text)))) : section(blk.text, blk.tags));
      } else if (blk.type === 'kv') {
        var rows = (blk.rows || []).filter(function (r) { return r && !isEmpty(r[1]); });
        if (!rows.length) return;
        L.push('');
        if (blk.title) L.push(b(v(plainText(blk.title))));
        rows.forEach(function (r) { L.push('- ' + b(v(plainText(r[0])) + ':') + ' ' + v(plainText(r[1]))); });
      } else if (blk.type === 'table') {
        if (!(blk.rows || []).length) return;
        L.push('');
        L.push(section(blk.title));
        L.push('');
        // the user's layout (2026-10-24) for the number lists: the number and name in bold monospace, the relation /
        // confidence / assessment bold, only Name, Operator and that verdict -- dates, tenure and guardian are left out
        var numberList = /^(Alternate|Associate) Numbers/i.test(String(blk.title || ''));
        // a person's crime cases: case, seized and accused as recorded bold, no status (user, 2026-10-24)
        var caseList = /^Cases$/i.test(String(blk.title || ''));
        blk.rows.forEach(function (r, n) {
          var first = '', rest = [];
          r.forEach(function (c, j) {
            var h = plainText((blk.head || [])[j] || '');
            if (isLinkCell(c)) { rest.push((h ? it(v(h) + ':') + ' ' : '') + linkShareVal(c, v)); return; }
            var t = plainText(cellText(c));
            if (!t) return;
            if (!first && j === 0) { first = wa ? b(mono(v(t))) : code(v(t)); return; }
            if (numberList && LIST_DROP.test(h)) return;
            if (caseList && /^Status$/i.test(h)) return;
            if (caseList && /^(Case|Seized|Accused as recorded)$/i.test(h)) { rest.push(it(v(h) + ':') + ' ' + b(v(t))); return; }
            if (numberList && /^Name$/i.test(h)) rest.push(b(v(h) + ':') + ' ' + (wa ? b(mono(v(t))) : code(v(t))));
            else if (numberList && LIST_VERDICT.test(h)) rest.push(it(v(h) + ':') + ' ' + b(v(t)));
            else rest.push((h ? it(v(h) + ':') + ' ' : '') + v(t));
          });
          L.push((n + 1) + '. ' + [first].concat(rest).filter(Boolean).join(' | '));
        });
      } else if (blk.type === 'note') {
        L.push('');
        L.push(it(v(plainText(blk.text))));
      } else if (blk.type === 'map') {
        L.push('- ' + b('Map:') + ' ' + blk.link);
      }
    }
    L.push('');
    var rest = DISCLAIMER.replace(/^Confidential:\s*/, '');
    L.push((wa ? b(mono('CONFIDENTIAL')) : b('CONFIDENTIAL')) + ': ' + mono(rest));   // the warning, always last: *```CONFIDENTIAL```*
    return L.join('\n');
  }

  /**
   * The same OSINT report for WhatsApp on ANDROID (user, 2026-10-25, with the exact layout): Android's WhatsApp
   * applies only ONE style to a run -- bold around a monospace block shows the asterisks literally ("*```X```*" ->
   * "* X *" in monospace), and markup inside a code block is never applied. So bold and monospace are never combined:
   *   *TRINETRA LOOKUP REPORT*        *Query:* 8089178988        *Report Generated By:* `758651`
   *   *Generated On:* ```25 Oct 2026 at 3:43 PM IST```          > *OSINT DETAIL*
   *   - *Name:* ```Farzana H```       - *Date of Birth:* ```19-08-2004``` _(22 yrs)_
   *   1. 7510153162 | *Name:* ```Farzana H``` | _Operator:_ VI | _Confidence:_ *Definite*
   *   > *CRIME RECORDS - ...* _(found)_   *SUNDARAN (father/husband Nanchan), 9000000001*   `CASES`
   *   1. *STRONG* | _Case:_ *Abkari 144/2014, 12-03-2014* | _Office / district:_ ...   (a blank line between cases)
   *   > *CONFIDENTIAL*: ```For Police / LEA only. ...```
   */
  function osintTextAndroid(model, opts) {
    var SUB = { '*': '∗', '_': 'ˍ', '~': '∼' };
    function v(s) {
      return plainText(s).replace(/`/g, "'")
        .replace(/(^|[^A-Za-z0-9])([*_~])|([*_~])(?=[^A-Za-z0-9]|$)/g, function (x, pre, c1, c2) { return c1 ? pre + SUB[c1] : SUB[c2]; });
    }
    function b(s) { return s ? '*' + s + '*' : ''; }
    function it(s) { return s ? '_' + s + '_' : ''; }
    function code(s) { return s ? '`' + s + '`' : ''; }
    function mono(s) { return s ? '```' + s + '```' : ''; }
    function section(t, tags) {
      var tg2 = (tags || []).map(function (x) { return plainText(x.text); }).filter(Boolean).join(', ');
      return '> ' + b(v(plainText(String(t || '').replace(/\s*·\s*/g, ' - ')).toUpperCase())) + (tg2 ? ' ' + it('(' + v(tg2) + ')') : '');
    }
    var L = [b('TRINETRA LOOKUP REPORT'), ''];
    L.push(b('Query:') + ' ' + v(model.query || ''));
    if (model.caseRef) L.push(b('Case:') + ' ' + v(model.caseRef));
    if (model.generatedBy) L.push(b('Report Generated By:') + ' ' + code(v(model.generatedBy)));
    var stamp = istStamp(model.generatedAt);
    if (stamp) L.push(b('Generated On:') + ' ' + mono(v(stamp)));
    if (opts.reportId) L.push(b('Ref:') + ' ' + code(v(opts.reportId)));
    (model.blocks || []).forEach(function (blk) {
      if (!blk.osint) return extraBlock(blk);
      var rows = {};
      (blk.rows || []).forEach(function (r) { rows[r[0]] = plainText(r[1]); });
      L.push('');
      L.push(section(blk.title));
      OSINT_GROUPS.forEach(function (group) {
        L.push('');
        group.forEach(function (k) {
          var val = rows[k] || NOT_RECORDED, out;
          if (val === NOT_RECORDED) out = it(NOT_RECORDED);
          else if (OSINT_MONO[k]) {
            var m = /^(.*?)\s*(\(.*\))$/.exec(val);       // "19-08-2004 (22 yrs)" -> ```19-08-2004``` _(22 yrs)_
            out = m && m[1] && k === 'Date of Birth' ? mono(v(m[1])) + ' ' + it(v(m[2])) : mono(v(val));
          } else out = v(val);
          L.push('- ' + b(k + ':') + ' ' + out);
        });
      });
    });
    function extraBlock(blk) {
      if (blk.type === 'heading') {
        L.push('');
        // a person in the crime check: *SUNDARAN (father/husband Nanchan), 9000000001*
        L.push(blk.level === 2 ? b(v(plainText(blk.text))) : section(blk.text, blk.tags));
      } else if (blk.type === 'kv') {
        var rows = (blk.rows || []).filter(function (r) { return r && !isEmpty(r[1]); });
        if (!rows.length) return;
        L.push('');
        if (blk.title) L.push(b(v(plainText(blk.title))));
        rows.forEach(function (r) { L.push('- ' + b(v(plainText(r[0])) + ':') + ' ' + v(plainText(r[1]))); });
      } else if (blk.type === 'table') {
        if (!(blk.rows || []).length) return;
        var numberList = /^(Alternate|Associate) Numbers/i.test(String(blk.title || ''));
        var caseList = /^Cases$/i.test(String(blk.title || ''));
        L.push('');
        L.push(caseList ? code(v(plainText(blk.title).toUpperCase())) : section(blk.title));
        L.push('');
        blk.rows.forEach(function (r, n) {
          var first = '', rest = [];
          r.forEach(function (c, j) {
            var h = plainText((blk.head || [])[j] || '');
            if (isLinkCell(c)) { rest.push((h ? it(v(h) + ':') + ' ' : '') + linkShareVal(c, v)); return; }
            var t = plainText(cellText(c));
            if (!t) return;
            // the number of a number list stays plain (Android links it); a case's verdict / other first cells bold
            if (!first && j === 0) { first = numberList ? v(t) : b(v(t)); return; }
            if (numberList && LIST_DROP.test(h)) return;
            if (caseList && /^Status$/i.test(h)) return;
            if (caseList && /^(Case|Seized|Accused as recorded)$/i.test(h)) { rest.push(it(v(h) + ':') + ' ' + b(v(t))); return; }
            if (numberList && /^Name$/i.test(h)) rest.push(b(v(h) + ':') + ' ' + mono(v(t)));
            else if (numberList && LIST_VERDICT.test(h)) rest.push(it(v(h) + ':') + ' ' + b(v(t)));
            else rest.push((h ? it(v(h) + ':') + ' ' : '') + v(t));
          });
          if (caseList && n > 0) L.push('');
          L.push((n + 1) + '. ' + [first].concat(rest).filter(Boolean).join(' | '));
        });
      } else if (blk.type === 'note') {
        L.push('');
        L.push(it(v(plainText(blk.text))));
      } else if (blk.type === 'map') {
        L.push('- ' + b('Map:') + ' ' + blk.link);
      }
    }
    L.push('');
    L.push('> ' + b('CONFIDENTIAL') + ': ' + mono(DISCLAIMER.replace(/^Confidential:\s*/, '')));
    return L.join('\n').replace(/\n{3,}/g, '\n\n');
  }

  /**
   * The Client Console's result page (user, 2026-10-24: "the page should also show only the details we generated in
   * the report. More Details button will give additional information on Alternate, Associate and Crime Details"):
   * the holders bar, the OSINT details (summary), the More details button, and -- once More details has run -- the
   * alternate / associate number tables and the crime sections of the full report. Without a summary (not a mobile
   * number search) the full report is shown as before.
   */
  /**
   * Copy / PDF of a mobile-number result: the result page minus what only works on screen (holders bar, More details
   * button, "current holder only" note) -- so after More details it carries the Alternate, Associate and Crime details
   * too (user, 2026-10-24). null = not an OSINT result (the screen report is shared).
   */
  function clientShare(screen) {
    if (!screen || !(screen.blocks || []).some(function (b) { return b.osint; })) return null;
    var out = {};
    Object.keys(screen).forEach(function (k) { out[k] = screen[k]; });
    out.kind = 'osint';
    out.blocks = screen.blocks.filter(function (b) {
      return b.type !== 'timeline' && b.type !== 'action' && !(b.type === 'note' && /^(Current|Previous) holder only/.test(String(b.text || '')));
    }).map(shareColumns);
    return out;
  }

  /** The PDF keeps the same columns as the copied text (user, 2026-10-24): no dates / tenure / guardian in the number
   *  lists, no status in a person's crime cases. */
  function shareColumns(b) {
    if (b.type !== 'table') return b;
    var title = String(b.title || ''), drop = /^(Alternate|Associate) Numbers/i.test(title) ? LIST_DROP : /^Cases$/i.test(title) ? /^Status$/i : null;
    return drop ? dropColumns(b, drop) : b;
  }
  /** A copy of table block `b` without the columns whose heading matches `drop`. */
  function dropColumns(b, drop) {
    var keep = (b.head || []).map(function (h) { return !drop.test(plainText(h)); });
    var c = {};
    Object.keys(b).forEach(function (k) { c[k] = b[k]; });
    c.head = (b.head || []).filter(function (h, i) { return keep[i]; });
    c.rows = (b.rows || []).map(function (r) { return r.filter(function (x, i) { return keep[i] !== false; }); });
    return c;
  }

  function clientScreen(summary, full) {
    if (!summary) return clientView(full);
    var out = {}, inKeep = false, tail = [];
    Object.keys(full).forEach(function (k) { if (k !== 'blocks') out[k] = full[k]; });
    out.title = summary.title;
    out.sources = [];
    out.blocks = full.blocks.filter(function (b) { return b.type === 'timeline'; }).concat(summary.blocks);
    full.blocks.forEach(function (b) {
      // holder note + "More details" button sit below the crime section on a first search (user, 2026-11-28)
      if (b.type === 'note' && /^Cached result from /.test(String(b.text || ''))) { out.blocks.unshift(b); return; }
      if (b.type === 'action' || (b.type === 'note' && /^(Current|Previous) holder only/.test(String(b.text || '')))) { tail.push(b); return; }
      if (b.type === 'heading' && b.level !== 2) { inKeep = /^(Crime|Public OSINT|OSINT Collection)/i.test(String(b.text || '')); if (inKeep) out.blocks.push(b); return; }
      if (inKeep) { out.blocks.push(b); return; }
      // ...without activation date / tenure, like the report (user, 2026-10-29)
      if (b.type === 'table' && /^(Alternate Numbers|Associate Numbers)/.test(String(b.title || ''))) out.blocks.push(dropColumns(b, SCREEN_LIST_DROP));
    });
    out.blocks = out.blocks.concat(tail);
    return out;
  }

  /**
   * The Client Console's share text (user, 2026-10-24: monospace, bullets, bold, italics, code and quotes wherever
   * they help). Only markup each messenger turns into formatting when pasted:
   *   WhatsApp  *bold*  _italic_  `code`  ```monospace```  "> " quote  "- " / "1. " lists
   *   Telegram  **bold**  __italic__  `code` -- its app has no typed quote or list syntax, so "- " lines stand in
   *   plain     no markup (Messenger, SMS, email)
   * Field lines are quotes on WhatsApp and bullets on Telegram, labels bold, identifiers (number, date of birth,
   * email, IDs) as code; the warning closes the report, verbatim.
   */
  var RICH_CODE_LABEL = /(^|\s)(number|phone|mobile|date of birth|dob|email|imei|imsi|iccid|pan|aadhaar|ifsc|tac|cgi|cell|lac|ip|bin|upi|vpa|pin|pincode|id)$/i;
  function reportToRichText(model, format, opts) {
    opts = opts || {};
    // WhatsApp on Android (2026-10-25): bold and monospace are never combined; elsewhere the layouts are identical
    if (format === 'whatsapp_android') {
      if (model && model.kind === 'osint') return osintTextAndroid(model, opts);
      format = 'whatsapp';
    }
    if (model && model.kind === 'osint') return osintText(model, format, opts);
    var wa = format === 'whatsapp', tg = format === 'telegram';
    var SUB = { '*': '∗', '_': 'ˍ', '~': '∼' };
    function v(s) {
      s = plainText(s);
      if (!wa && !tg) return s;
      s = s.replace(/`/g, "'");
      return tg ? s.replace(/\*\*|__|~~|\|\|/g, function (x) { return x.charAt(0) + '​' + x.charAt(1); })
        : s.replace(/(^|[^A-Za-z0-9])([*_~])|([*_~])(?=[^A-Za-z0-9]|$)/g, function (x, pre, c1, c2) { return c1 ? pre + SUB[c1] : SUB[c2]; });
    }
    function b(s) { s = v(s); return !s ? '' : wa ? '*' + s + '*' : tg ? '**' + s + '**' : s; }
    function it(s) { s = v(s); return !s ? '' : wa ? '_' + s + '_' : tg ? '__' + s + '__' : s; }
    function code(s) { s = v(s); return !s ? '' : wa || tg ? '`' + s + '`' : s; }
    function mono(s) { s = v(s); return !s ? '' : wa ? '```' + s + '```' : tg ? '`' + s + '`' : s; }
    // "1965-04-12 (61 yrs)" -> `1965-04-12` _(61 yrs)_: the code part stays copyable, the note stays readable
    function value(label, val) {
      var t = plainText(val);
      if (!t) return '';
      if (t === NOT_RECORDED) return it(t);
      if (!RICH_CODE_LABEL.test(String(label || '').trim())) return v(t);
      var m = /^(.*?)\s*(\(.*\))$/.exec(t);
      return m && m[1] ? code(m[1]) + ' ' + it(m[2]) : code(t);
    }
    function field(label, val) {
      var x = value(label, val);
      if (!x) return '';
      var head = b(label + ':');
      return wa ? '> ' + head + ' ' + x : '- ' + head + ' ' + x;
    }
    function heading(s) { return b(String(s || '').replace(/\s*·\s*/g, ' - ').toUpperCase()); }
    var L = [];
    L.push(b('TRINETRA ' + String(model.title || 'Lookup report').toUpperCase()));
    L.push(it('Confidential report for Police / LEA'));
    L.push('');
    L.push(b('Query:') + ' ' + code(model.query || ''));
    if (model.caseRef) L.push(b('Case:') + ' ' + v(model.caseRef));
    if (model.generatedBy) L.push(b('Report Generated By:') + ' ' + code(model.generatedBy));
    if (model.generatedAt) {
      var d = new Date(model.generatedAt);
      if (!isNaN(d)) L.push(b('Generated:') + ' ' + v(d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) + ' IST'));
    }
    (model.blocks || []).forEach(function (blk) {
      if (blk.type === 'heading') {
        L.push('');
        L.push(heading(blk.text));
      } else if (blk.type === 'kv') {
        var rows = (blk.rows || []).filter(function (r) { return r && !isEmpty(r[1]); });
        if (!rows.length || (opts.compact && /^(Source|Other details|KYC|Bank)$/.test(blk.title || ''))) return;
        L.push('');
        if (blk.title) L.push(heading(blk.title));
        rows.forEach(function (r) { var f = field(r[0], r[1]); if (f) L.push(f); });
      } else if (blk.type === 'table' || blk.type === 'timeline') {
        if (!(blk.rows || []).length) return;
        L.push('');
        L.push(heading(blk.title));
        blk.rows.forEach(function (r, n) {
          var parts = r.map(function (c, j) {
            var h = (blk.head || [])[j];
            if (isLinkCell(c)) return (h ? it(h + ':') + ' ' : '') + linkShareVal(c, v);
            var t = plainText(cellText(c));
            if (!t) return '';
            return j === 0 ? b(t) : (h ? it(h + ':') + ' ' : '') + value(h, t);
          }).filter(Boolean);
          L.push((n + 1) + '. ' + parts.join(' | '));
        });
      } else if (blk.type === 'map') {
        L.push('- ' + b('Map:') + ' ' + blk.link);   // the raw URL, outside markup, so every messenger keeps it clickable
      } else if (blk.type === 'note') {
        L.push('');
        L.push(wa ? '> ' + it(blk.text) : it(blk.text));
      }
    });
    L.push('');
    if (opts.reportId) L.push(b('Ref:') + ' ' + mono(opts.reportId));
    L.push(wa ? '> ' + DISCLAIMER : DISCLAIMER);   // the warning, verbatim, always last
    return L.join('\n').replace(/\n{3,}/g, '\n\n');
  }

  return { DISCLAIMER: DISCLAIMER, reportBodyHtml: reportBodyHtml, esc: esc, clean: clean, isEmpty: isEmpty, humanize: humanize, detectQuery: detectQuery, buildReport: buildReport,
    dobWithAge: dobWithAge, sdrBlocks: sdrBlocks, sdrHolders: sdrHolders, sdrKeysBlocks: sdrKeysBlocks, crimeForHolder: crimeForHolder, extractOsintEntities: extractOsintEntities, osintCollectBlocks: osintCollectBlocks, genericBlocks: genericBlocks, cellBlocks: cellBlocks, cellMapLink: cellMapLink, hasData: hasData, reportToHtml: reportToHtml, reportToText: reportToText, periodKey: periodKey,
    clientView: clientView, plainText: plainText, clientSummary: clientSummary, clientScreen: clientScreen, clientShare: clientShare, reportToRichText: reportToRichText };
})();
