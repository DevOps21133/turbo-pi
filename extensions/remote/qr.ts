/**
 * Minimal QR code encoder: byte mode, error correction level L, versions 1 to 9 (up to 230 bytes).
 * Enough for the address that /remote shows. No dependencies.
 */

// Per version (index = version): [error-correction codewords per block, number of blocks, data codewords per block]
const BLOCKS: Array<[number, number, number]> = [
	[0, 0, 0],
	[7, 1, 19],
	[10, 1, 34],
	[15, 1, 55],
	[20, 1, 80],
	[26, 1, 108],
	[18, 2, 68],
	[20, 2, 78],
	[24, 2, 97],
	[30, 2, 116],
];
const ALIGN: number[][] = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46]];

// GF(256) tables for Reed-Solomon, polynomial 0x11d
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
	let x = 1;
	for (let i = 0; i < 255; i++) {
		EXP[i] = x;
		LOG[x] = i;
		x <<= 1;
		if (x & 0x100) x ^= 0x11d;
	}
	for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}

function rsRemainder(data: number[], ecLen: number): number[] {
	// generator polynomial (x - a^0)(x - a^1)...(x - a^(ecLen-1))
	let gen = [1];
	for (let i = 0; i < ecLen; i++) {
		const next = new Array(gen.length + 1).fill(0);
		for (let j = 0; j < gen.length; j++) {
			next[j] ^= gen[j];
			next[j + 1] ^= gen[j] === 0 ? 0 : EXP[LOG[gen[j]] + i];
		}
		gen = next;
	}
	const rem = new Array(ecLen).fill(0);
	for (const d of data) {
		const factor = d ^ rem[0];
		rem.shift();
		rem.push(0);
		if (factor !== 0) for (let j = 0; j < ecLen; j++) rem[j] ^= gen[j + 1] === 0 ? 0 : EXP[LOG[gen[j + 1]] + LOG[factor]];
	}
	return rem;
}

function bch(value: number, poly: number, polyBits: number, totalBits: number): number {
	let v = value << (polyBits - 1);
	for (let i = totalBits - 1; i >= polyBits - 1; i--) if (v & (1 << i)) v ^= poly << (i - (polyBits - 1));
	return (value << (polyBits - 1)) | v;
}

const MASKS: Array<(r: number, c: number) => boolean> = [
	(r, c) => (r + c) % 2 === 0,
	(r) => r % 2 === 0,
	(_r, c) => c % 3 === 0,
	(r, c) => (r + c) % 3 === 0,
	(r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
	(r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
	(r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
	(r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** Returns the modules as rows of booleans (true = dark), or undefined when the text is too long. */
export function qrMatrix(text: string): boolean[][] | undefined {
	const bytes = Array.from(new TextEncoder().encode(text));
	let version = 0;
	for (let v = 1; v <= 9; v++) {
		if (bytes.length + 2 <= BLOCKS[v][1] * BLOCKS[v][2]) {
			version = v;
			break;
		}
	}
	if (!version) return undefined;
	const [ecLen, nBlocks, blockLen] = BLOCKS[version];
	const capacity = nBlocks * blockLen;

	// data bit stream: mode 0100, 8-bit length, bytes, terminator, padding
	const bits: number[] = [];
	const push = (value: number, n: number) => {
		for (let i = n - 1; i >= 0; i--) bits.push((value >> i) & 1);
	};
	push(4, 4);
	push(bytes.length, 8);
	for (const b of bytes) push(b, 8);
	for (let i = 0; i < 4 && bits.length < capacity * 8; i++) bits.push(0);
	while (bits.length % 8) bits.push(0);
	const data: number[] = [];
	for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(""), 2));
	for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad);

	// split into blocks, add error correction, interleave
	const blocks: number[][] = [];
	const ecs: number[][] = [];
	for (let b = 0; b < nBlocks; b++) {
		const block = data.slice(b * blockLen, (b + 1) * blockLen);
		blocks.push(block);
		ecs.push(rsRemainder(block, ecLen));
	}
	const stream: number[] = [];
	for (let i = 0; i < blockLen; i++) for (const b of blocks) stream.push(b[i]);
	for (let i = 0; i < ecLen; i++) for (const e of ecs) stream.push(e[i]);

	const size = 17 + 4 * version;
	const m: boolean[][] = Array.from({ length: size }, () => new Array(size).fill(false));
	const fixed: boolean[][] = Array.from({ length: size }, () => new Array(size).fill(false));
	const set = (r: number, c: number, dark: boolean) => {
		if (r < 0 || c < 0 || r >= size || c >= size) return;
		m[r][c] = dark;
		fixed[r][c] = true;
	};

	// finder patterns with separators
	for (const [fr, fc] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
		for (let r = -1; r <= 7; r++) {
			for (let c = -1; c <= 7; c++) {
				const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
				set(fr + r, fc + c, ring <= 3 && ring !== 2);
			}
		}
	}
	// alignment patterns
	const centers = ALIGN[version];
	for (const ar of centers) {
		for (const ac of centers) {
			if ((ar === 6 && ac === 6) || (ar === 6 && ac === size - 7) || (ar === size - 7 && ac === 6)) continue;
			for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) set(ar + r, ac + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
		}
	}
	// timing patterns
	for (let i = 8; i < size - 8; i++) {
		set(6, i, i % 2 === 0);
		set(i, 6, i % 2 === 0);
	}
	// dark module and reserved format areas
	set(size - 8, 8, true);
	for (let i = 0; i < 9; i++) {
		if (!fixed[8][i]) set(8, i, false);
		if (!fixed[i][8]) set(i, 8, false);
	}
	for (let i = 0; i < 8; i++) {
		set(8, size - 1 - i, false);
		if (i < 7) set(size - 1 - i, 8, false);
	}
	// version information (versions 7 and up)
	if (version >= 7) {
		const info = bch(version, 0x1f25, 13, 18);
		for (let i = 0; i < 18; i++) {
			const bit = ((info >> i) & 1) === 1;
			set(Math.floor(i / 3), size - 11 + (i % 3), bit);
			set(size - 11 + (i % 3), Math.floor(i / 3), bit);
		}
	}

	// place data in the zigzag pattern
	const streamBits: number[] = [];
	for (const cw of stream) for (let i = 7; i >= 0; i--) streamBits.push((cw >> i) & 1);
	let idx = 0;
	let up = true;
	for (let col = size - 1; col > 0; col -= 2) {
		if (col === 6) col--;
		for (let i = 0; i < size; i++) {
			const r = up ? size - 1 - i : i;
			for (const c of [col, col - 1]) {
				if (fixed[r][c]) continue;
				m[r][c] = idx < streamBits.length ? streamBits[idx] === 1 : false;
				idx++;
			}
		}
		up = !up;
	}

	// choose the mask with the fewest long runs and the best dark/light balance
	const render = (mask: number): boolean[][] => {
		const out = m.map((row) => row.slice());
		for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (!fixed[r][c] && MASKS[mask](r, c)) out[r][c] = !out[r][c];
		const format = bch((1 << 3) | mask, 0x537, 11, 15) ^ 0x5412; // level L = 01
		for (let i = 0; i < 15; i++) {
			const bit = ((format >> i) & 1) === 1;
			// around the top-left finder
			if (i < 6) out[i][8] = bit;
			else if (i < 8) out[i + 1][8] = bit;
			else if (i === 8) out[8][7] = bit;
			else out[8][14 - i] = bit;
			// split between the other two finders
			if (i < 8) out[8][size - 1 - i] = bit;
			else out[size - 15 + i][8] = bit;
		}
		return out;
	};
	const penalty = (q: boolean[][]): number => {
		let p = 0;
		let dark = 0;
		for (let r = 0; r < size; r++) {
			let runR = 1;
			let runC = 1;
			for (let c = 0; c < size; c++) {
				if (q[r][c]) dark++;
				if (c > 0) {
					runR = q[r][c] === q[r][c - 1] ? runR + 1 : 1;
					if (runR === 5) p += 3;
					else if (runR > 5) p++;
					runC = q[c][r] === q[c - 1][r] ? runC + 1 : 1;
					if (runC === 5) p += 3;
					else if (runC > 5) p++;
				}
			}
		}
		return p + Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;
	};
	let best = render(0);
	let bestP = penalty(best);
	for (let mask = 1; mask < 8; mask++) {
		const q = render(mask);
		const p = penalty(q);
		if (p < bestP) {
			best = q;
			bestP = p;
		}
	}
	return best;
}

/** The code as text for a dark terminal: two modules per character row, with a light quiet zone. */
export function qrText(text: string): string {
	const q = qrMatrix(text);
	if (!q) return "";
	const quiet = 2;
	const n = q.length + quiet * 2;
	const dark = (r: number, c: number) => {
		const rr = r - quiet;
		const cc = c - quiet;
		return rr >= 0 && cc >= 0 && rr < q.length && cc < q.length && q[rr][cc];
	};
	const lines: string[] = [];
	for (let r = 0; r < n; r += 2) {
		let line = "";
		for (let c = 0; c < n; c++) {
			const top = dark(r, c);
			const bottom = r + 1 < n ? dark(r + 1, c) : false;
			line += top && bottom ? " " : top ? "\u2584" : bottom ? "\u2580" : "\u2588";
		}
		lines.push(line);
	}
	return lines.join("\n");
}
