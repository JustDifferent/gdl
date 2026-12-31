import { CELL, type CellValue } from '../types/game';

/**
 * Compact, reversible run-length encoding for maze grids.
 *
 * Format: each run is a value letter (`a`=0 floor, `b`=1 wall, `c`=2 rift,
 * `d`=3 mist, `e`=4 fake wall) followed by the decimal run length, the length
 * being omitted when it equals 1. Example: `b16ab5a3b` ->
 * 16 walls, 1 floor, 5 walls, 3 floors, 1 wall.
 */
const VALUE_CHARS = 'abcde';

export function encodeRLE(grid: Uint8Array | number[]): string {
  const len = grid.length;
  if (len === 0) return '';
  let out = '';
  let current = grid[0];
  let count = 1;
  const flush = () => {
    const ch = VALUE_CHARS[current];
    if (ch === undefined) throw new Error(`encodeRLE: invalid cell value ${current}`);
    out += count === 1 ? ch : ch + count;
  };
  for (let i = 1; i < len; i++) {
    const v = grid[i];
    if (v === current) {
      count++;
    } else {
      flush();
      current = v;
      count = 1;
    }
  }
  flush();
  return out;
}

/** Decodes an RLE string. Throws when the data is malformed or the length mismatches. */
export function decodeRLE(rle: string, expectedLength: number): Uint8Array {
  if (typeof rle !== 'string') throw new Error('decodeRLE: not a string');
  if (!Number.isInteger(expectedLength) || expectedLength < 0) {
    throw new Error('decodeRLE: invalid expected length');
  }
  const out = new Uint8Array(expectedLength);
  let pos = 0;
  let i = 0;
  const n = rle.length;
  while (i < n) {
    const value = VALUE_CHARS.indexOf(rle[i]);
    if (value < 0) throw new Error(`decodeRLE: unexpected char '${rle[i]}' at ${i}`);
    i++;
    let count = 0;
    let digits = 0;
    while (i < n) {
      const code = rle.charCodeAt(i);
      if (code < 48 || code > 57) break;
      count = count * 10 + (code - 48);
      digits++;
      i++;
    }
    if (digits === 0) count = 1;
    if (count <= 0) throw new Error('decodeRLE: zero-length run');
    if (pos + count > expectedLength) throw new Error('decodeRLE: data exceeds expected length');
    if (value !== 0) out.fill(value, pos, pos + count);
    pos += count;
  }
  if (pos !== expectedLength) throw new Error(`decodeRLE: length ${pos} != expected ${expectedLength}`);
  return out;
}

/** Cell value at (x, y); anything outside the grid reads as a wall. */
export function cellAt(grid: Uint8Array, width: number, x: number, y: number): CellValue {
  if (x < 0 || y < 0 || x >= width || !Number.isInteger(x) || !Number.isInteger(y)) return CELL.WALL;
  const idx = y * width + x;
  if (idx >= grid.length) return CELL.WALL;
  return grid[idx] as CellValue;
}

/** FLOOR, RIFT, MIST are walkable; WALL and FAKE_WALL block movement. */
export function isWalkable(cell: CellValue): boolean {
  return cell === CELL.FLOOR || cell === CELL.RIFT || cell === CELL.MIST;
}
