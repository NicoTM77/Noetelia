/**
 * Colour conversion of JPEG pixels to sRGB (MEDIA_STORAGE.md §2.1: "convert to sRGB").
 *
 * The metadata of an upload is dropped on re-encoding, including its embedded ICC profile, so a
 * picture tagged with a wide-gamut profile (Display P3 from a phone, Adobe RGB from a camera) would
 * show washed-out colours once the tag is gone. The pixels are therefore converted to sRGB first.
 *
 * Supported: RGB **matrix/TRC** profiles, which is what cameras, phones and editors embed (sRGB,
 * Display P3, Adobe RGB, ProPhoto, Rec. 2020 and the like): the three tone curves are applied, the
 * result goes through the profile's matrix to the D50 connection space and through the inverse
 * sRGB matrix, and sRGB encoding is applied. Out-of-gamut values are clipped. A profile of
 * another kind (LUT-based, grey, CMYK) or a malformed one cannot be applied: the pixels are left
 * as decoded and the caller is told (`'unsupported'`), never an error, because the picture is
 * safe either way.
 */

const SIGNATURE = Buffer.from('ICC_PROFILE\0', 'latin1');
/** A bound on what is read as a profile; real matrix/TRC profiles are a few hundred bytes. */
const MAX_PROFILE_BYTES = 1_048_576;
const HEADER_BYTES = 128;
const OETF_STEPS = 16_384;

export type Conversion = 'converted' | 'unchanged' | 'unsupported';

/** The profile embedded in a JPEG (APP2 segments in sequence), or `undefined` if there is none. */
export function jpegIccProfile(bytes: Uint8Array): Uint8Array | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts = new Map<number, Uint8Array>();
  let count = 0;
  let offset = 2;
  while (offset + 4 <= bytes.length && bytes[offset] === 0xff) {
    const marker = bytes[offset + 1] ?? 0;
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break;
    const length = view.getUint16(offset + 2);
    if (length < 2 || offset + 2 + length > bytes.length) break;
    if (marker === 0xe2 && length >= 2 + SIGNATURE.length + 2) {
      const body = bytes.subarray(offset + 4, offset + 2 + length);
      if (Buffer.from(body.subarray(0, SIGNATURE.length)).equals(SIGNATURE)) {
        const sequence = body[SIGNATURE.length] ?? 0;
        const total = body[SIGNATURE.length + 1] ?? 0;
        if (sequence < 1 || sequence > total || (count !== 0 && total !== count)) return undefined;
        count = total;
        if (parts.has(sequence)) return undefined;
        parts.set(sequence, body.subarray(SIGNATURE.length + 2));
      }
    }
    offset += 2 + length;
  }
  if (count === 0 || parts.size !== count) return undefined;
  const ordered: Uint8Array[] = [];
  let size = 0;
  for (let sequence = 1; sequence <= count; sequence += 1) {
    const part = parts.get(sequence);
    if (part === undefined) return undefined;
    size += part.length;
    if (size > MAX_PROFILE_BYTES) return undefined;
    ordered.push(part);
  }
  return Buffer.concat(ordered);
}

const u32 = (view: DataView, offset: number): number => view.getUint32(offset);
const fixed = (view: DataView, offset: number): number => view.getInt32(offset) / 65536;
const tag = (view: DataView, offset: number): string =>
  String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  );

interface TagData {
  readonly offset: number;
  readonly size: number;
}

/** The tag table of a profile, each entry checked to lie inside the profile. */
function tagTable(view: DataView): Map<string, TagData> {
  const table = new Map<string, TagData>();
  if (view.byteLength < HEADER_BYTES + 4) throw new Error('short profile');
  if (u32(view, 0) > view.byteLength) throw new Error('size');
  if (tag(view, 36) !== 'acsp') throw new Error('not a profile');
  const count = u32(view, HEADER_BYTES);
  if (count > 1000 || HEADER_BYTES + 4 + count * 12 > view.byteLength) throw new Error('table');
  for (let i = 0; i < count; i += 1) {
    const at = HEADER_BYTES + 4 + i * 12;
    const offset = u32(view, at + 4);
    const size = u32(view, at + 8);
    if (offset + size > view.byteLength || size < 8) throw new Error('tag bounds');
    table.set(tag(view, at), { offset, size });
  }
  return table;
}

function requireTag(table: Map<string, TagData>, name: string): TagData {
  const found = table.get(name);
  if (found === undefined) throw new Error(`no ${name}`);
  return found;
}

/** The colorant of an `XYZ ` tag as three numbers. */
function xyz(view: DataView, data: TagData): [number, number, number] {
  if (tag(view, data.offset) !== 'XYZ ' || data.size < 20) throw new Error('XYZ tag');
  return [
    fixed(view, data.offset + 8),
    fixed(view, data.offset + 12),
    fixed(view, data.offset + 16),
  ];
}

/** The tone curve of a `curv` or `para` tag as the linear value of each of the 256 input levels. */
function toneCurve(view: DataView, data: TagData): Float64Array {
  const out = new Float64Array(256);
  const kind = tag(view, data.offset);
  const end = data.offset + data.size;
  if (kind === 'curv') {
    const count = u32(view, data.offset + 8);
    if (count > 65_536 || data.offset + 12 + count * 2 > end) throw new Error('curv');
    for (let i = 0; i < 256; i += 1) {
      const x = i / 255;
      if (count === 0) out[i] = x;
      else if (count === 1) out[i] = x ** (view.getUint16(data.offset + 12) / 256);
      else {
        const position = x * (count - 1);
        const low = Math.min(count - 2, Math.floor(position));
        const a = view.getUint16(data.offset + 12 + low * 2) / 65535;
        const b = view.getUint16(data.offset + 14 + low * 2) / 65535;
        out[i] = a + (b - a) * (position - low);
      }
    }
    return out;
  }
  if (kind === 'para') {
    const type = view.getUint16(data.offset + 8);
    const counts = [1, 3, 4, 5, 7];
    const needed = counts[type];
    if (needed === undefined || data.offset + 12 + needed * 4 > end) throw new Error('para');
    const p = (n: number): number => fixed(view, data.offset + 12 + n * 4);
    const g = p(0);
    for (let i = 0; i < 256; i += 1) {
      const x = i / 255;
      let y: number;
      if (type === 0) y = x ** g;
      else if (type === 1) y = x >= -p(2) / p(1) ? (p(1) * x + p(2)) ** g : 0;
      else if (type === 2) y = x >= -p(2) / p(1) ? (p(1) * x + p(2)) ** g + p(3) : p(3);
      else if (type === 3) y = x >= p(4) ? (p(1) * x + p(2)) ** g : p(3) * x;
      else y = x >= p(4) ? (p(1) * x + p(2)) ** g + p(5) : p(3) * x + p(6);
      out[i] = Number.isFinite(y) ? Math.min(1, Math.max(0, y)) : 0;
    }
    return out;
  }
  throw new Error('tone curve');
}

/** Linear sRGB from XYZ relative to D50 (the profile connection space), Bradford-adapted. */
const XYZ_D50_TO_SRGB = [
  [3.1338561, -1.6168667, -0.4906146],
  [-0.9787684, 1.9161415, 0.033454],
  [0.0719453, -0.2289914, 1.4052427],
] as const;

const OETF = ((): Uint8Array => {
  const table = new Uint8Array(OETF_STEPS + 1);
  for (let i = 0; i <= OETF_STEPS; i += 1) {
    const linear = i / OETF_STEPS;
    const encoded = linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055;
    table[i] = Math.round(encoded * 255);
  }
  return table;
})();

interface MatrixProfile {
  readonly curves: readonly [Float64Array, Float64Array, Float64Array];
  /** Linear source RGB to linear sRGB. */
  readonly matrix: readonly (readonly [number, number, number])[];
}

function matrixProfile(profile: Uint8Array): MatrixProfile {
  const view = new DataView(profile.buffer, profile.byteOffset, profile.byteLength);
  const table = tagTable(view);
  if (tag(view, 16) !== 'RGB ' || tag(view, 20) !== 'XYZ ') throw new Error('not RGB/XYZ');
  const r = xyz(view, requireTag(table, 'rXYZ'));
  const g = xyz(view, requireTag(table, 'gXYZ'));
  const b = xyz(view, requireTag(table, 'bXYZ'));
  const curves = [
    toneCurve(view, requireTag(table, 'rTRC')),
    toneCurve(view, requireTag(table, 'gTRC')),
    toneCurve(view, requireTag(table, 'bTRC')),
  ] as const;
  const matrix = XYZ_D50_TO_SRGB.map(
    (row) =>
      [
        row[0] * r[0] + row[1] * r[1] + row[2] * r[2],
        row[0] * g[0] + row[1] * g[1] + row[2] * g[2],
        row[0] * b[0] + row[1] * b[1] + row[2] * b[2],
      ] as const,
  );
  return { curves, matrix };
}

function encodeComponent(linear: number): number {
  if (!(linear > 0)) return 0;
  if (linear >= 1) return 255;
  return OETF[Math.round(linear * OETF_STEPS)] ?? 0;
}

function convertPixel(
  profile: MatrixProfile,
  r: number,
  g: number,
  b: number,
): [number, number, number] {
  const l0 = profile.curves[0][r] ?? 0;
  const l1 = profile.curves[1][g] ?? 0;
  const l2 = profile.curves[2][b] ?? 0;
  const [m0, m1, m2] = profile.matrix;
  return [
    encodeComponent((m0?.[0] ?? 0) * l0 + (m0?.[1] ?? 0) * l1 + (m0?.[2] ?? 0) * l2),
    encodeComponent((m1?.[0] ?? 0) * l0 + (m1?.[1] ?? 0) * l1 + (m1?.[2] ?? 0) * l2),
    encodeComponent((m2?.[0] ?? 0) * l0 + (m2?.[1] ?? 0) * l1 + (m2?.[2] ?? 0) * l2),
  ];
}

/** Whether the profile maps every colour of a coarse grid to itself (to within one level). */
function isSrgb(profile: MatrixProfile): boolean {
  for (const r of [0, 64, 128, 255]) {
    for (const g of [0, 64, 128, 255]) {
      for (const b of [0, 64, 128, 255]) {
        const out = convertPixel(profile, r, g, b);
        if (Math.abs(out[0] - r) > 1 || Math.abs(out[1] - g) > 1 || Math.abs(out[2] - b) > 1) {
          return false;
        }
      }
    }
  }
  return true;
}

/**
 * Converts RGBA `data` (8-bit, alpha untouched) from the colour space of `profile` to sRGB, in
 * place. See the module comment for what is supported.
 */
export function convertToSrgb(data: Uint8ClampedArray, profile: Uint8Array): Conversion {
  let parsed: MatrixProfile;
  try {
    parsed = matrixProfile(profile);
  } catch {
    return 'unsupported';
  }
  if (isSrgb(parsed)) return 'unchanged';
  const [c0, c1, c2] = parsed.matrix;
  const [t0, t1, t2] = parsed.curves;
  if (c0 === undefined || c1 === undefined || c2 === undefined) return 'unsupported';
  for (let i = 0; i + 3 < data.length; i += 4) {
    const l0 = t0[data[i] ?? 0] ?? 0;
    const l1 = t1[data[i + 1] ?? 0] ?? 0;
    const l2 = t2[data[i + 2] ?? 0] ?? 0;
    data[i] = encodeComponent(c0[0] * l0 + c0[1] * l1 + c0[2] * l2);
    data[i + 1] = encodeComponent(c1[0] * l0 + c1[1] * l1 + c1[2] * l2);
    data[i + 2] = encodeComponent(c2[0] * l0 + c2[1] * l1 + c2[2] * l2);
  }
  return 'converted';
}
