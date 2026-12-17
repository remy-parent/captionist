// Photos exports keep the photo's metadata (GPS position, date, camera, sometimes names), and so does sips when it
// resizes. Only the picture itself must leave this Mac: keep what is needed to display it, drop everything else.

const ICC = "ICC_PROFILE\0";
const EXIF = "Exif\0\0";

/** The orientation (1 to 8) in an Exif segment's data; 1 = upright, or not given. */
function orientationIn(data: Buffer): number {
  const tiff = data.subarray(EXIF.length);
  if (tiff.length < 8) return 1;
  const little = tiff.toString("latin1", 0, 2) === "II";
  const u16 = (at: number) => (at + 2 > tiff.length ? 0 : little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const ifd = little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
  for (let i = 0; i < u16(ifd); i++) {
    const entry = ifd + 2 + i * 12;
    if (u16(entry) !== 0x0112) continue;
    const value = u16(entry + 8);
    return value >= 1 && value <= 8 ? value : 1;
  }
  return 1;
}

/** An Exif segment with the orientation and nothing else. */
const orientationSegment = (orientation: number): Buffer =>
  Buffer.concat([
    Buffer.from([0xff, 0xe1, 0x00, 0x22]),
    Buffer.from(`${EXIF}MM\0*`, "latin1"),
    // First directory at 8, one entry: tag 0x0112, type SHORT, count 1, value; no next directory
    Buffer.from([0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0]),
  ]);

/**
 * The same JPEG, pixels untouched, without its metadata: no Exif (except the orientation), XMP, IPTC, comment, nor
 * anything after the image. Throws if it isn't a JPEG it can read: never returns an image it hasn't cleaned.
 */
export function stripMetadata(jpeg: Buffer): Buffer {
  if (jpeg.length < 4 || jpeg.readUInt16BE(0) !== 0xffd8) throw new Error("not a JPEG image");
  const kept: Buffer[] = [];
  let orientation = 1;
  let scanned = false;
  let at = 2;
  while (at + 1 < jpeg.length) {
    if (jpeg[at] !== 0xff) throw new Error("unreadable JPEG image");
    const marker = jpeg[at + 1] as number;
    if (marker === 0xff) {
      at++; // padding
      continue;
    }
    if (marker === 0xd9) break; // end of image: what follows (previews, other images) is dropped
    const end = at + 2 + (at + 4 <= jpeg.length ? jpeg.readUInt16BE(at + 2) : 0);
    if (end < at + 4 || end > jpeg.length) throw new Error("unreadable JPEG image");
    const data = jpeg.subarray(at + 4, end);
    const startsWith = (text: string) => data.toString("latin1", 0, text.length) === text;
    const isApp = marker >= 0xe0 && marker <= 0xef;
    if (marker === 0xe1 && startsWith(EXIF)) orientation = orientationIn(data);
    // JFIF, colour profile and Adobe's colour transform change how the picture looks
    const needed = marker === 0xe0 ? startsWith("JFIF\0") : marker === 0xe2 ? startsWith(ICC) : marker === 0xee ? startsWith("Adobe") : true;
    if (marker !== 0xfe && (isApp ? needed && [0xe0, 0xe2, 0xee].includes(marker) : true)) kept.push(jpeg.subarray(at, end));
    at = end;
    if (marker !== 0xda) continue;
    // Image data, up to the next marker (FF00 and restart markers belong to the data)
    scanned = true;
    while (at + 1 < jpeg.length && !(jpeg[at] === 0xff && jpeg[at + 1] !== 0x00 && !((jpeg[at + 1] as number) >= 0xd0 && (jpeg[at + 1] as number) <= 0xd7))) at++;
    if (at + 1 >= jpeg.length) at = jpeg.length;
    kept.push(jpeg.subarray(end, at));
  }
  if (!scanned) throw new Error("unreadable JPEG image");
  const start = Buffer.from([0xff, 0xd8]);
  // JFIF, when there, comes first
  const jfif = kept[0]?.[1] === 0xe0 ? kept.splice(0, 1) : [];
  return Buffer.concat([start, ...jfif, ...(orientation > 1 ? [orientationSegment(orientation)] : []), ...kept, Buffer.from([0xff, 0xd9])]);
}
