/**
 * Minimal QR Code encoder (ISO/IEC 18004, byte mode, ECC level M), rendered to SVG.
 * Replaces the retired Google Charts QR endpoint and keeps the TOTP secret on-device (PLAN.md P3).
 * Algorithm follows Project Nayuki's reference implementation (MIT).
 */
var QR = (function () {
  var ECC_PER_BLOCK_M = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28,
    28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28];
  var NUM_BLOCKS_M = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23,
    25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49];
  var FORMAT_BITS_M = 0;

  function getBit(x, i) { return ((x >>> i) & 1) !== 0; }

  function rawModules(ver) {
    var result = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
      var numAlign = Math.floor(ver / 7) + 2;
      result -= (25 * numAlign - 10) * numAlign - 55;
      if (ver >= 7) result -= 36;
    }
    return result;
  }

  function dataCodewords(ver) {
    return Math.floor(rawModules(ver) / 8) - ECC_PER_BLOCK_M[ver] * NUM_BLOCKS_M[ver];
  }

  function gfMul(x, y) {
    var z = 0;
    for (var i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11d);
      z ^= ((y >>> i) & 1) * x;
    }
    return z & 0xff;
  }

  function rsDivisor(degree) {
    var result = [];
    for (var i = 0; i < degree - 1; i++) result.push(0);
    result.push(1);
    var root = 1;
    for (var k = 0; k < degree; k++) {
      for (var j = 0; j < result.length; j++) {
        result[j] = gfMul(result[j], root);
        if (j + 1 < result.length) result[j] ^= result[j + 1];
      }
      root = gfMul(root, 0x02);
    }
    return result;
  }

  function rsRemainder(data, divisor) {
    var result = divisor.map(function () { return 0; });
    data.forEach(function (b) {
      var factor = b ^ result.shift();
      result.push(0);
      divisor.forEach(function (coef, i) { result[i] ^= gfMul(coef, factor); });
    });
    return result;
  }

  function utf8Bytes(text) {
    var s = unescape(encodeURIComponent(text));
    var out = [];
    for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
    return out;
  }

  /** Returns a square boolean matrix (true = dark). */
  function encode(text) {
    var bytes = utf8Bytes(text);
    var ver, capacityBits, countBits;
    for (ver = 1; ver <= 40; ver++) {
      countBits = ver <= 9 ? 8 : 16;
      capacityBits = dataCodewords(ver) * 8;
      if (4 + countBits + bytes.length * 8 <= capacityBits) break;
    }
    if (ver > 40) throw new Error('Data too long for a QR code');

    // --- bit stream
    var bits = [];
    function append(val, len) { for (var i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); }
    append(4, 4);
    append(bytes.length, countBits);
    bytes.forEach(function (b) { append(b, 8); });
    append(0, Math.min(4, capacityBits - bits.length));
    append(0, (8 - bits.length % 8) % 8);
    for (var pad = 0xec; bits.length < capacityBits; pad ^= 0xec ^ 0x11) append(pad, 8);
    var data = [];
    for (var b = 0; b < bits.length; b += 8) {
      var v = 0;
      for (var k = 0; k < 8; k++) v = (v << 1) | bits[b + k];
      data.push(v);
    }

    // --- ECC + interleave
    var numBlocks = NUM_BLOCKS_M[ver];
    var eccLen = ECC_PER_BLOCK_M[ver];
    var rawCodewords = Math.floor(rawModules(ver) / 8);
    var numShort = numBlocks - rawCodewords % numBlocks;
    var shortLen = Math.floor(rawCodewords / numBlocks);
    var divisor = rsDivisor(eccLen);
    var blocks = [];
    for (var i = 0, off = 0; i < numBlocks; i++) {
      var dat = data.slice(off, off + shortLen - eccLen + (i < numShort ? 0 : 1));
      off += dat.length;
      var ecc = rsRemainder(dat, divisor);
      if (i < numShort) dat.push(0);
      blocks.push(dat.concat(ecc));
    }
    var codewords = [];
    for (var ci = 0; ci < blocks[0].length; ci++) {
      blocks.forEach(function (blk, j) {
        if (ci !== shortLen - eccLen || j >= numShort) codewords.push(blk[ci]);
      });
    }

    // --- matrix
    var size = ver * 4 + 17;
    var modules = [], isFn = [];
    for (var y = 0; y < size; y++) {
      modules.push(new Array(size).fill(false));
      isFn.push(new Array(size).fill(false));
    }
    function setFn(x, y, dark) { modules[y][x] = dark; isFn[y][x] = true; }

    for (var t = 0; t < size; t++) {
      setFn(6, t, t % 2 === 0);
      setFn(t, 6, t % 2 === 0);
    }
    [[3, 3], [size - 4, 3], [3, size - 4]].forEach(function (c) {
      for (var dy = -4; dy <= 4; dy++) {
        for (var dx = -4; dx <= 4; dx++) {
          var d = Math.max(Math.abs(dx), Math.abs(dy));
          var xx = c[0] + dx, yy = c[1] + dy;
          if (xx >= 0 && xx < size && yy >= 0 && yy < size) setFn(xx, yy, d !== 2 && d !== 4);
        }
      }
    });
    var align = [];
    if (ver > 1) {
      var numAlign = Math.floor(ver / 7) + 2;
      var step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (numAlign * 2 - 2)) * 2;
      align = [6];
      for (var pos = size - 7; align.length < numAlign; pos -= step) align.splice(1, 0, pos);
    }
    align.forEach(function (ax, ai) {
      align.forEach(function (ay, aj) {
        if ((ai === 0 && aj === 0) || (ai === 0 && aj === align.length - 1) || (ai === align.length - 1 && aj === 0)) return;
        for (var dy = -2; dy <= 2; dy++) {
          for (var dx = -2; dx <= 2; dx++) setFn(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      });
    });

    function drawFormat(mask) {
      var d = (FORMAT_BITS_M << 3) | mask;
      var rem = d;
      for (var i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      var fb = ((d << 10) | rem) ^ 0x5412;
      for (var a = 0; a <= 5; a++) setFn(8, a, getBit(fb, a));
      setFn(8, 7, getBit(fb, 6));
      setFn(8, 8, getBit(fb, 7));
      setFn(7, 8, getBit(fb, 8));
      for (var b2 = 9; b2 < 15; b2++) setFn(14 - b2, 8, getBit(fb, b2));
      for (var c2 = 0; c2 < 8; c2++) setFn(size - 1 - c2, 8, getBit(fb, c2));
      for (var e = 8; e < 15; e++) setFn(8, size - 15 + e, getBit(fb, e));
      setFn(8, size - 8, true);
    }
    drawFormat(0);
    if (ver >= 7) {
      var vr = ver;
      for (var q = 0; q < 12; q++) vr = (vr << 1) ^ ((vr >>> 11) * 0x1f25);
      var vb = (ver << 12) | vr;
      for (var n = 0; n < 18; n++) {
        var bit = getBit(vb, n);
        var p1 = size - 11 + n % 3, p2 = Math.floor(n / 3);
        setFn(p1, p2, bit);
        setFn(p2, p1, bit);
      }
    }

    // --- place data (zig-zag)
    var bi = 0;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var vert = 0; vert < size; vert++) {
        for (var jj = 0; jj < 2; jj++) {
          var x = right - jj;
          var upward = ((right + 1) & 2) === 0;
          var yy2 = upward ? size - 1 - vert : vert;
          if (!isFn[yy2][x] && bi < codewords.length * 8) {
            modules[yy2][x] = getBit(codewords[bi >>> 3], 7 - (bi & 7));
            bi++;
          }
        }
      }
    }

    function applyMask(mask) {
      for (var y = 0; y < size; y++) {
        for (var x = 0; x < size; x++) {
          var inv;
          switch (mask) {
            case 0: inv = (x + y) % 2 === 0; break;
            case 1: inv = y % 2 === 0; break;
            case 2: inv = x % 3 === 0; break;
            case 3: inv = (x + y) % 3 === 0; break;
            case 4: inv = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; break;
            case 5: inv = x * y % 2 + x * y % 3 === 0; break;
            case 6: inv = (x * y % 2 + x * y % 3) % 2 === 0; break;
            default: inv = ((x + y) % 2 + x * y % 3) % 2 === 0;
          }
          if (!isFn[y][x] && inv) modules[y][x] = !modules[y][x];
        }
      }
    }

    function penalty() {
      var score = 0, dark = 0;
      function lineScore(get) {
        var s = 0;
        for (var a = 0; a < size; a++) {
          var run = 1;
          for (var b = 1; b <= size; b++) {
            if (b < size && get(a, b) === get(a, b - 1)) { run++; continue; }
            if (run >= 5) s += run - 2;
            run = 1;
          }
          for (var c = 0; c + 11 <= size; c++) {
            var pat = '';
            for (var k = 0; k < 11; k++) pat += get(a, c + k) ? '1' : '0';
            if (pat === '10111010000' || pat === '00001011101') s += 40;
          }
        }
        return s;
      }
      score += lineScore(function (r, c) { return modules[r][c]; });
      score += lineScore(function (c, r) { return modules[r][c]; });
      for (var y = 0; y < size - 1; y++) {
        for (var x = 0; x < size - 1; x++) {
          var cc = modules[y][x];
          if (cc === modules[y][x + 1] && cc === modules[y + 1][x] && cc === modules[y + 1][x + 1]) score += 3;
        }
      }
      modules.forEach(function (row) { row.forEach(function (m) { if (m) dark++; }); });
      var total = size * size;
      score += Math.floor(Math.abs(dark * 20 - total * 10) / total) * 10;
      return score;
    }

    var bestMask = 0, best = Infinity;
    for (var m = 0; m < 8; m++) {
      applyMask(m);
      drawFormat(m);
      var pen = penalty();
      if (pen < best) { best = pen; bestMask = m; }
      applyMask(m); // undo (XOR)
    }
    applyMask(bestMask);
    drawFormat(bestMask);
    return modules;
  }

  /** SVG markup with a 4-module quiet zone. Colors are fixed (black on white) for scannability. */
  function toSvg(text, pixelSize) {
    var m = encode(text);
    var n = m.length + 8;
    var d = '';
    m.forEach(function (row, y) {
      row.forEach(function (dark, x) { if (dark) d += 'M' + (x + 4) + ',' + (y + 4) + 'h1v1h-1z'; });
    });
    var px = pixelSize || 232;
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + n + ' ' + n + '" width="' + px + '" height="' + px +
      '" shape-rendering="crispEdges" role="img" aria-label="QR code for authenticator setup">' +
      '<rect width="' + n + '" height="' + n + '" fill="#fff"/><path d="' + d + '" fill="#000"/></svg>';
  }

  return { encode: encode, toSvg: toSvg };
})();
