// Minimal zero-dependency QR Code SVG generator (Byte mode, ECC Level L, Versions 1-6)
(function (global) {
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  for (let i = 0, x = 1; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];

  function gfMul(a, b) {
    return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
  }

  function rsGenPoly(ecLen) {
    let poly = [1];
    for (let i = 0; i < ecLen; i++) {
      const next = new Array(poly.length + 1).fill(0);
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], EXP[i]);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, ecLen) {
    const gen = rsGenPoly(ecLen);
    const rem = new Array(ecLen).fill(0);
    for (const b of data) {
      const factor = b ^ rem.shift();
      rem.push(0);
      if (factor !== 0) {
        for (let i = 0; i < ecLen; i++) {
          rem[i] ^= gfMul(gen[i + 1], factor);
        }
      }
    }
    return rem;
  }

  // Version tables for ECC Level L (1 block for v1-v5, 2 blocks for v6)
  const VERSIONS = [
    null,
    { size: 21, total: 26, ecPerBlock: 7, blocks: 1, align: [] },
    { size: 25, total: 44, ecPerBlock: 10, blocks: 1, align: [6, 18] },
    { size: 29, total: 70, ecPerBlock: 15, blocks: 1, align: [6, 22] },
    { size: 33, total: 100, ecPerBlock: 20, blocks: 1, align: [6, 26] },
    { size: 37, total: 134, ecPerBlock: 26, blocks: 1, align: [6, 30] },
    { size: 41, total: 172, ecPerBlock: 18, blocks: 2, align: [6, 34] },
  ];

  function encode(text) {
    const bytes = Array.from(new TextEncoder().encode(text));
    let ver = 0;
    for (let v = 1; v < VERSIONS.length; v++) {
      const info = VERSIONS[v];
      const dataCap = info.total - info.ecPerBlock * info.blocks;
      // 4 bits mode + 8 bits len + bytes*8 + 4 bits terminator
      if (bytes.length + 2 <= dataCap) {
        ver = v;
        break;
      }
    }
    if (!ver) throw new Error("QR text too long");

    const info = VERSIONS[ver];
    const dataCap = info.total - info.ecPerBlock * info.blocks;
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };
    pushBits(0b0100, 4); // Byte mode
    pushBits(bytes.length, 8);
    for (const b of bytes) pushBits(b, 8);
    pushBits(0, Math.min(4, dataCap * 8 - bits.length));
    while (bits.length % 8 !== 0) bits.push(0);

    const data = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      data.push(b);
    }
    const pad = [0xec, 0x11];
    let p = 0;
    while (data.length < dataCap) data.push(pad[p++ & 1]);

    // Split into blocks & interleave
    const blockSize = Math.floor(dataCap / info.blocks);
    const dataBlocks = [];
    const ecBlocks = [];
    for (let b = 0; b < info.blocks; b++) {
      const slice = data.slice(b * blockSize, (b + 1) * blockSize);
      dataBlocks.push(slice);
      ecBlocks.push(rsRemainder(slice, info.ecPerBlock));
    }
    const codewords = [];
    for (let i = 0; i < blockSize; i++) {
      for (let b = 0; b < info.blocks; b++) codewords.push(dataBlocks[b][i]);
    }
    for (let i = 0; i < info.ecPerBlock; i++) {
      for (let b = 0; b < info.blocks; b++) codewords.push(ecBlocks[b][i]);
    }

    const n = info.size;
    const mod = Array.from({ length: n }, () => new Int8Array(n)); // 0=empty, 1=dark, -1=light
    const isFunc = Array.from({ length: n }, () => new Uint8Array(n));

    const setMod = (r, c, dark, fn = false) => {
      if (r < 0 || r >= n || c < 0 || c >= n) return;
      mod[r][c] = dark ? 1 : -1;
      if (fn) isFunc[r][c] = 1;
    };

    const drawFinder = (r0, c0) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = r0 + dr, c = c0 + dc;
          if (r < 0 || r >= n || c < 0 || c >= n) continue;
          const dark = (dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6) &&
            (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
          setMod(r, c, dark, true);
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, n - 7);
    drawFinder(n - 7, 0);

    // Alignment patterns
    for (const r0 of info.align) {
      for (const c0 of info.align) {
        if (isFunc[r0][c0]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
            setMod(r0 + dr, c0 + dc, dark, true);
          }
        }
      }
    }

    // Timing patterns
    for (let i = 8; i < n - 8; i++) {
      setMod(6, i, i % 2 === 0, true);
      setMod(i, 6, i % 2 === 0, true);
    }

    // Dark module + reserve format info
    setMod(n - 8, 8, true, true);
    for (let i = 0; i < 9; i++) {
      if (!isFunc[8][i]) setMod(8, i, false, true);
      if (!isFunc[i][8]) setMod(i, 8, false, true);
    }
    for (let i = 0; i < 8; i++) {
      setMod(8, n - 1 - i, false, true);
      setMod(n - 1 - i, 8, false, true);
    }

    // Place data bits (mask 0: (r + c) % 2 === 0)
    const cwBits = [];
    for (const cw of codewords) {
      for (let i = 7; i >= 0; i--) cwBits.push((cw >> i) & 1);
    }
    let bi = 0;
    for (let right = n - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      const upward = ((right + 1) & 2) === 0;
      for (let v = 0; v < n; v++) {
        const r = upward ? n - 1 - v : v;
        for (let j = 0; j < 2; j++) {
          const c = right - j;
          if (!isFunc[r][c]) {
            const bit = bi < cwBits.length ? cwBits[bi++] : 0;
            const masked = bit ^ (((r + c) % 2 === 0) ? 1 : 0);
            setMod(r, c, masked === 1, false);
          }
        }
      }
    }

    // Format info for ECC L (01) + Mask 0 (000) => data = 0b01000 = 8
    // Precomputed BCH + XOR mask 0x5412 for (L, mask 0) = 0x77c4 (15 bits MSB first)
    const fmt = 0x77c4;
    for (let i = 0; i <= 5; i++) setMod(8, i, ((fmt >> (14 - i)) & 1) === 1, true);
    setMod(8, 7, ((fmt >> 8) & 1) === 1, true);
    setMod(8, 8, ((fmt >> 7) & 1) === 1, true);
    setMod(7, 8, ((fmt >> 6) & 1) === 1, true);
    for (let i = 9; i < 15; i++) setMod(14 - i, 8, ((fmt >> (14 - i)) & 1) === 1, true);
    for (let i = 0; i < 8; i++) setMod(n - 1 - i, 8, ((fmt >> (14 - i)) & 1) === 1, true);
    for (let i = 8; i < 15; i++) setMod(8, n - 15 + i, ((fmt >> (14 - i)) & 1) === 1, true);

    return { size: n, mod };
  }

  function toSVG(text, quiet = 4) {
    const { size, mod } = encode(text);
    const total = size + quiet * 2;
    let d = "";
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (mod[r][c] === 1) {
          d += `M${c + quiet},${r + quiet}h1v1h-1z`;
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${d}" fill="#0b0e14"/></svg>`;
  }

  global.SimpleQR = { encode, toSVG };
})(typeof window !== "undefined" ? window : globalThis);
