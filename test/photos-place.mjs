// Writes place data the way Photos stores it: a binary property list made by NSKeyedArchiver.
// Same classes and keys as a real library (macOS 27), with made-up places.

class Uid {
  constructor(index) {
    this.index = index;
  }
}
class Real {
  constructor(value) {
    this.value = value;
  }
}

function bplist(root) {
  const objects = [];
  const add = (value) => {
    const index = objects.push(null) - 1;
    const u16 = (n) => Buffer.from([n >> 8, n & 0xff]);
    const head = (type, n) => (n < 15 ? Buffer.from([(type << 4) | n]) : Buffer.concat([Buffer.from([(type << 4) | 15, 0x11]), u16(n)]));
    let out;
    if (typeof value === "boolean") out = Buffer.from([value ? 9 : 8]);
    else if (value instanceof Uid) out = Buffer.concat([Buffer.from([0x81]), u16(value.index)]);
    else if (value instanceof Real) {
      out = Buffer.alloc(9, 0x23);
      out.writeDoubleBE(value.value, 1);
    } else if (typeof value === "number") out = Buffer.concat([Buffer.from([0x11]), u16(value)]);
    else if (typeof value === "string") {
      const ascii = /^[\x00-\x7f]*$/.test(value);
      out = Buffer.concat([head(ascii ? 5 : 6, value.length), ascii ? Buffer.from(value) : Buffer.from(value, "utf16le").swap16()]);
    } else if (Array.isArray(value)) out = Buffer.concat([head(10, value.length), ...value.map(add).map(u16)]);
    else out = Buffer.concat([head(13, Object.keys(value).length), ...Object.keys(value).map(add).map(u16), ...Object.values(value).map(add).map(u16)]);
    objects[index] = out;
    return index;
  };
  add(root);
  let position = 8;
  const offsets = objects.map((o) => {
    const at = Buffer.from([position >> 8, position & 0xff]);
    position += o.length;
    return at;
  });
  const trailer = Buffer.alloc(32);
  trailer[6] = 2;
  trailer[7] = 2;
  trailer.writeBigUInt64BE(BigInt(objects.length), 8);
  trailer.writeBigUInt64BE(BigInt(position), 24);
  return Buffer.concat([Buffer.from("bplist00"), ...objects, ...offsets, trailer]);
}

function archive(className, root) {
  const objects = ["$null"];
  const classes = {};
  const classOf = (name) => (classes[name] ??= new Uid(objects.push({ $classname: name, $classes: [name, "NSObject"] }) - 1));
  const add = (value, name) => {
    if (value === null || value === undefined) return new Uid(0);
    const index = objects.push(null) - 1;
    if (Array.isArray(value)) objects[index] = { "NS.objects": value.map((v) => add(v, "PLRevGeoMapItemAdditionalPlaceInfo")), $class: classOf("NSMutableArray") };
    else if (typeof value === "object") {
      const inline = (v) => typeof v === "number" || typeof v === "boolean" || v instanceof Real;
      objects[index] = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, inline(v) ? v : add(v, k)]));
      objects[index].$class = classOf(name);
    } else objects[index] = value;
    return new Uid(index);
  };
  const top = add(root, className);
  return bplist({ $version: 34464, $archiver: "NSKeyedArchiver", $top: { root: top }, $objects: objects });
}

/** ZREVERSELOCATIONDATA for one photo. */
export function photosPlace({ poi, area, district, street, city, country = "France", home = false }) {
  const info = (name, placeType, size) => ({ name, placeType, area: new Real(size), dominantOrderType: 0 });
  return archive("PLRevGeoLocationInfo", {
    version: 13,
    isHome: home,
    countryCode: "FR",
    geoServiceProvider: "7618",
    addressString: [poi, street, city, country].filter(Boolean).join(", "),
    compoundNames: null,
    compoundSecondaryNames: null,
    postalAddress: { _street: street, _subLocality: district, _city: city, _state: "Région", _postalCode: "00000", _country: country, _ISOCountryCode: "FR", _formattedAddress: null },
    mapItem: {
      sortedPlaceInfos: [
        ...(poi ? [info(poi, 8, 0), info(poi, 8, 14736.1)] : []),
        ...(area ? [info(area, 6, 900000)] : []),
        ...(city ? [info(city, 4, 64916932)] : []),
        info(country, 1, 620774293504),
      ],
      finalPlaceInfos: street ? [info(street, 8, 0)] : [],
      backupPlaceInfos: [],
    },
  });
}
