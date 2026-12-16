// A small reader for Apple's binary property lists and the objects archived in them (NSKeyedArchiver).
// Only what Photos' place data needs; anything unexpected throws.

class Uid {
  constructor(readonly index: number) {}
}

/** Archived objects nest a few levels deep: more means damaged data (or a loop). */
const MAX_DEPTH = 32;

/** The value stored in a binary property list. */
export function parseBplist(data: Uint8Array): unknown {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (buf.length < 40 || buf.toString("latin1", 0, 6) !== "bplist") throw new Error("not a binary property list");
  // Trailer, last 32 bytes: size of offsets, size of references, number of objects, root, position of the offsets
  const trailer = buf.length - 32;
  const offsetSize = buf.readUInt8(trailer + 6);
  const refSize = buf.readUInt8(trailer + 7);
  const top = Number(buf.readBigUInt64BE(trailer + 16));
  const table = Number(buf.readBigUInt64BE(trailer + 24));

  const uint = (at: number, size: number): number => (size === 8 ? Number(buf.readBigUInt64BE(at)) : buf.readUIntBE(at, size));
  const bytes = (at: number, length: number): Buffer => {
    if (at + length > trailer) throw new Error("damaged property list");
    return buf.subarray(at, at + length);
  };

  const read = (index: number, depth: number): unknown => {
    if (depth > MAX_DEPTH) throw new Error("damaged property list");
    let at = uint(table + index * offsetSize, offsetSize);
    const marker = buf.readUInt8(at++);
    const type = marker >> 4;
    const low = marker & 0x0f;
    if (type === 0x0) return low === 9 ? true : low === 8 ? false : null;
    if (type === 0x1) return low === 3 ? Number(buf.readBigInt64BE(at)) : uint(at, 1 << low);
    if (type === 0x2) return low === 2 ? buf.readFloatBE(at) : buf.readDoubleBE(at);
    if (type === 0x3) return buf.readDoubleBE(at); // date
    if (type === 0x8) return new Uid(uint(at, low + 1));
    let count = low;
    if (low === 0x0f) {
      const size = 1 << (buf.readUInt8(at++) & 0x0f);
      count = uint(at, size);
      at += size;
    }
    if (type === 0x4) return bytes(at, count);
    if (type === 0x5) return bytes(at, count).toString("latin1");
    if (type === 0x6) return Buffer.from(bytes(at, count * 2)).swap16().toString("utf16le");
    const ref = (i: number) => read(uint(at + i * refSize, refSize), depth + 1);
    if (type === 0xa) {
      bytes(at, count * refSize);
      return Array.from({ length: count }, (_, i) => ref(i));
    }
    if (type === 0xd) {
      bytes(at, count * 2 * refSize);
      return Object.fromEntries(Array.from({ length: count }, (_, i) => [String(ref(i)), ref(count + i)]));
    }
    throw new Error("unknown type in property list");
  };
  return read(top, 0);
}

type Dict = Record<string, unknown>;
const isDict = (v: unknown): v is Dict => typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uid) && !Buffer.isBuffer(v);

/** The object archived by NSKeyedArchiver, as plain objects and arrays (null for nil). */
export function unarchive(data: Uint8Array): unknown {
  const plist = parseBplist(data);
  if (!isDict(plist) || !Array.isArray(plist.$objects) || !isDict(plist.$top)) throw new Error("not an archive");
  const objects: unknown[] = plist.$objects;
  const resolve = (value: unknown, depth: number): unknown => {
    if (depth > MAX_DEPTH) throw new Error("damaged archive");
    if (value instanceof Uid) return value.index === 0 ? null : resolve(objects[value.index], depth + 1);
    if (Array.isArray(value)) return value.map((v) => resolve(v, depth + 1));
    if (!isDict(value)) return value;
    if (Array.isArray(value["NS.objects"])) return resolve(value["NS.objects"], depth + 1);
    if (typeof value["NS.string"] === "string") return value["NS.string"];
    return Object.fromEntries(Object.entries(value).filter(([k]) => k !== "$class").map(([k, v]) => [k, resolve(v, depth + 1)]));
  };
  return resolve(plist.$top.root, 0);
}
