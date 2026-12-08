// Made-up data for the sample app "Pedal & Co.", a bike rental shop that does not exist.
// The same `now` and `seed` always give the same records and files, so tests can assert exact numbers.
// Every person, address and token in here is invented.

const DAY = 86_400_000;
const HOUR = 3_600_000;

const APP = '5f3e2d1c0b9a8f7e6d5c4b3a';
const SLUG = 'pedal-and-co';
const OWNER_EMAIL = 'owner@pedal.example';

/** What the generated data contains. The tests count each of these on the records themselves. */
export const SAMPLE = Object.freeze({
  appId: APP,
  slug: SLUG,
  appUrl: `https://${SLUG}.base44.app`,
  /** The admin whose access token the stand-in's Apps API accepts. */
  ownerEmail: OWNER_EMAIL,
  counts: Object.freeze({
    User: 60,
    Location: 3,
    Bike: 24,
    Customer: 180,
    Rental: 1350,
    Review: 240,
    MaintenanceLog: 45,
    Coupon: 0,
    AppSetting: 4,
  }),
  total: 1906,
  facts: Object.freeze({
    rentalsWithLegacyCode: 40,
    rentalsWithTextTotal: 3,
    rentalsWithImpossibleDate: 1,
    rentalsWithMissingBike: 5,
    rentalsWithUnknownEmail: 4,
    customerEmailsUsedTwice: 2,
    customersWithPlaceholderPhone: 9,
    customersWithNulInNotes: 1,
    customersCreatedByOwner: 12,
    reviewsWithHtmlEntities: 17,
    sampleBikes: 2,
    maintenanceLogsWithReportUri: 2,
    maintenanceDormantForDays: 200,
  }),
  files: Object.freeze({
    /** Addresses on Base44's file hosts, and what copying them should give. */
    base44: 70,
    ok: 68,
    error: 1,
    skipped: 1,
    /** Every web host that appears in the records, with the number of addresses on it. */
    census: Object.freeze({
      'base44.app': 36,
      'media.base44.com': 31,
      'storage.base44.com': 3,
      'pedal-and-co.base44.app': 1,
      'images.example.org': 10,
    }),
  }),
});

const FIRST_NAMES = [
  'Ada', 'Ben', 'Chloe', 'Dario', 'Elena', 'Farid', 'Greta', 'Hugo', 'Ines', 'Jonas', 'Kira', 'Leo', 'Mara',
  'Nico', 'Olga', 'Pablo', 'Quinn', 'Rosa', 'Sami', 'Tara', 'Uma', 'Viktor', 'Wanda', 'Xavi', 'Yara', 'Zeno',
];
const LAST_NAMES = [
  'Alder', 'Brook', 'Castell', 'Dunmore', 'Ellery', 'Fenwick', 'Garrow', 'Holloway', 'Ibsen', 'Jarvis', 'Kestrel',
  'Lindqvist', 'Moreau', 'Novak', 'Okafor', 'Prescott', 'Quill', 'Rowan', 'Sorensen', 'Thackeray', 'Underhill',
  'Vance', 'Whitlock',
];
const BIKE_NAMES = [
  'Heron', 'Kite', 'Otter', 'Wren', 'Badger', 'Finch', 'Marten', 'Swift', 'Plover', 'Stoat', 'Dipper', 'Hare',
  'Osprey', 'Vole', 'Curlew', 'Lynx', 'Teal', 'Pika', 'Rook', 'Ibex', 'Lark', 'Newt', 'Shrike', 'Tern',
];
const BIKE_MODELS = ['City 3', 'City 7', 'Gravel 11', 'Cargo Long', 'Fold 16', 'Kids 20', 'E-City'];
const BIKES_WITH_GALLERY = [2, 5, 9, 14, 20];
const SHOPS = [
  { name: 'Harbour Street', address: '12 Harbour Street, Northport', blurb: 'Right on the quay, next to the ferry.' },
  { name: 'Old Mill', address: '3 Mill Lane, Northport', blurb: 'In the yard of the old mill, with free parking.' },
  { name: 'Station Square', address: '1 Station Square, Eastbrook', blurb: 'Thirty steps from platform 1.' },
];
const EXTRAS = ['helmet', 'lock', 'child seat', 'basket', 'panniers'];
const NOTES = ['Prefers the Harbour Street shop.', 'Asked for a taller saddle.', 'Pays by card.', 'Travels with two children.'];
const COMMENTS = [
  'Smooth ride and the saddle was comfortable.',
  'Picked it up in five minutes. Will rent again.',
  'The gears slipped a little on the hill.',
  'Lovely staff, clean bike.',
  'A bit pricey for a short ride, but the bike was like new.',
  'Great for the coast path.',
  'Brakes were sharp and the lights worked.',
  'The basket rattled all day.',
];
const COMMENTS_WITH_ENTITIES = [
  'Great bike &amp; friendly staff.',
  'The &quot;Heron&quot; was perfect for the canal path.',
  'Brakes weren&#39;t great on the way down.',
  'Ready in &lt; 10 minutes. Impressive.',
  'Worth it: 5 stars &gt; any other shop in town.',
];
const JOBS = [
  'Replaced brake pads', 'New chain and cassette', 'Trued the rear wheel', 'Full service', 'Fixed a puncture',
  'Replaced the saddle', 'Adjusted the gears',
];
const JOB_COSTS = [18, 42.5, 25, 60, 9.9, 35, 12];
const RATINGS = [5, 5, 4, 4, 4, 3, 5, 2, 1, 5];

// Rentals with a deliberate problem, by their position in the list.
const RENTALS_WITH_MISSING_BIKE = new Set([101, 377, 640, 912, 1203]);
const RENTALS_WITH_UNKNOWN_EMAIL = [58, 433, 871, 1290];
const RENTALS_WITH_TEXT_TOTAL = new Set([211, 644, 1077]);
const RENTAL_WITH_IMPOSSIBLE_DATE = 700;
const RENTALS_WITH_CONTRACT = [14, 120, 233, 349, 458, 571, 666, 783, 899, 1004, 1118, 1239];
/** 25 rentals changed in one go, so they share one `updated_date` to the millisecond. */
const BULK_CHANGE = { from: 900, to: 924, ago: 9 * DAY + 4 * HOUR };

// The first bytes of each kind of file, so that a copy can be recognised for what it is.
const FILE_KINDS = {
  jpg: { head: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]), tail: Buffer.from([0xff, 0xd9]), type: 'image/jpeg' },
  png: { head: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), tail: Buffer.from('IEND'), type: 'image/png' },
  pdf: { head: Buffer.from('%PDF-1.4\n'), tail: Buffer.from('\n%%EOF\n'), type: 'application/pdf' },
};

/** A small, fast random number generator with a seed (mulberry32). */
function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 26 first names and 23 last names give 598 different people before a pair repeats. */
function person(index) {
  const first = FIRST_NAMES[index % FIRST_NAMES.length];
  const last = LAST_NAMES[index % LAST_NAMES.length];
  return { full_name: `${first} ${last}`, email: `${first}.${last}@mail.example`.toLowerCase() };
}

const twoDigits = (number) => String(number).padStart(2, '0');

/**
 * @param {{now?: Date, seed?: number}} [options]
 * @returns {{
 *   records: Record<string, object[]>,
 *   files: Map<string, {bytes: Buffer|null, contentType: string, status: number, declaredLength?: number}>
 * }}  `files` maps each file address to what the stand-in answers there.
 */
export function seedSample({ now = new Date(), seed = 44 } = {}) {
  const rand = mulberry32(seed);
  const t0 = now.getTime();
  const int = (below) => Math.floor(rand() * below);
  const pick = (list) => list[int(list.length)];
  const hex = (length) => Array.from({ length }, () => int(16).toString(16)).join('');
  const stamp = (ms) => new Date(ms).toISOString().replace('Z', '000');
  const dateOnly = (ms) => new Date(ms).toISOString().slice(0, 10);

  /** The fields Base44 adds to every record. Times are given as "this long ago", in milliseconds. */
  const builtIn = (by, createdAgo, updatedAgo = createdAgo) => ({
    id: hex(24),
    created_date: stamp(t0 - createdAgo),
    updated_date: stamp(t0 - Math.min(createdAgo, updatedAgo)),
    created_by: by.email,
    created_by_id: by.id,
    is_sample: false,
  });

  // ------------------------------------------------------------- files
  const files = new Map();
  const addFile = (url, kind, name, overrides = {}) => {
    const { head, tail, type } = FILE_KINDS[kind];
    const padding = Buffer.from(Array.from({ length: 200 + int(1200) }, () => int(256)));
    files.set(url, {
      bytes: Buffer.concat([head, Buffer.from(` made-up sample file ${name} `), padding, tail]),
      contentType: type,
      status: 200,
      ...overrides,
    });
  };
  const addMissing = (url) => files.set(url, { bytes: null, contentType: 'text/html', status: 404 });

  // ------------------------------------------------------------- users
  const users = [];
  const addUser = (email, fullName, role, createdAgo, updatedAgo, extra = {}) => {
    const id = hex(24);
    users.push({
      id,
      created_date: stamp(t0 - createdAgo),
      updated_date: stamp(t0 - Math.min(createdAgo, updatedAgo)),
      created_by: email,
      created_by_id: id,
      is_sample: false,
      email,
      full_name: fullName,
      role,
      ...extra,
    });
    return users.at(-1);
  };
  const owner = addUser(OWNER_EMAIL, 'Robin Castell', 'admin', 420 * DAY, 3 * DAY, { phone: '+44 20 7946 0001' });
  const desk = addUser('desk@pedal.example', 'Front Desk', 'user', 419 * DAY, 30 * DAY);
  const mechanic = addUser('mechanic@pedal.example', 'Teo Marsh', 'user', 418 * DAY, 90 * DAY);
  const manager = addUser('ines@pedal.example', 'Ines Novak', 'admin', 417 * DAY, 14 * DAY);

  // --------------------------------------------------------- locations
  const locations = SHOPS.map((shop, index) => {
    const fileName = `${hex(8)}_map-${index + 1}.png`;
    const map = `https://storage.base44.com/${APP}/${fileName}`;
    addFile(map, 'png', fileName);
    return {
      ...builtIn(owner, 410 * DAY, index === 0 ? 20 * DAY : (300 - index * 40) * DAY),
      name: shop.name,
      address: shop.address,
      description: `<p>${shop.blurb}</p><p><img src="${map}" alt="Map of the shop"></p>`,
      opening_hours: { mon_fri: '08:00-19:00', sat: '09:00-17:00', sun: index === 2 ? '10:00-14:00' : 'closed' },
    };
  });

  // People 12 to 67 have an account of their own. The other customers were entered by staff.
  for (let p = 12; p < 68; p++) {
    const { full_name, email } = person(p);
    const createdAgo = Math.round((390 - (p - 12) * 6.5) * DAY) + int(HOUR);
    addUser(email, full_name, 'user', createdAgo, int(createdAgo), {
      ...(p % 3 === 0 ? { phone: `+44 20 7946 0${300 + p}` } : {}),
      preferred_location_id: locations[p % 3].id,
    });
  }
  const accounts = new Map(users.map((user) => [user.email, user]));

  // ------------------------------------------------------------- bikes
  const bikes = BIKE_NAMES.map((name, k) => {
    const fileName = `${hex(8)}_bike-${twoDigits(k + 1)}.jpg`;
    const photo = `https://base44.app/api/apps/${APP}/files/public/${APP}/${fileName}`;
    if (k === 6) {
      // bike-07 moved: the address in the data answers 404 and the file now lives on the media host.
      addMissing(photo);
      addFile(`https://media.base44.com/images/public/${APP}/${fileName}`, 'jpg', fileName);
    } else if (k === 10) {
      // bike-11 is served with a type that says nothing about what it is.
      addFile(photo, 'jpg', fileName, { contentType: 'application/octet-stream' });
    } else {
      addFile(photo, 'jpg', fileName);
    }
    return {
      ...builtIn(k % 2 === 0 ? owner : manager, (400 - k) * DAY, Math.round((k + 1) * 1.9 * DAY) + k * 977),
      is_sample: k >= 22,
      name,
      model: BIKE_MODELS[k % BIKE_MODELS.length],
      daily_rate: 12 + (k % 7) * 3.5,
      status: k === 4 ? 'maintenance' : k === 19 ? 'retired' : k % 5 === 1 ? 'rented' : 'available',
      photo_url: photo,
      gallery: BIKES_WITH_GALLERY.includes(k)
        ? [1, 2].map((n) => `https://images.example.org/bikes/${name.toLowerCase()}-${n}.jpg`)
        : [],
      location_id: locations[k % 3].id,
    };
  });

  // --------------------------------------------------------- customers
  const customers = [];
  for (let k = 0; k < 180; k++) {
    // 178 people, and two of them were entered twice.
    const who = k < 178 ? person(k) : person(k === 178 ? 5 : 31);
    const by = k < 12 ? owner : k < 68 ? accounts.get(who.email) : desk;
    const createdAgo = Math.round((395 - k * 2.1) * DAY) + int(HOUR);
    const customer = {
      ...builtIn(by, createdAgo, rand() < 0.3 ? int(createdAgo) : createdAgo),
      full_name: who.full_name,
      email: who.email,
      phone: k % 20 === 7 ? 'N/A' : k % 20 === 13 ? null : `+44 20 7946 0${100 + k}`,
    };
    if (k === 40) customer.notes = 'Leaves the key with a neighbour.\u0000 Call before delivery.';
    else if (k % 9 === 0) customer.notes = NOTES[(k / 9) % NOTES.length];
    else if (k % 9 === 4) customer.notes = '';
    customers.push(customer);
  }

  // ----------------------------------------------------------- rentals
  const rentals = [];
  const spacing = (400 * DAY) / 1351;
  for (let r = 0; r < 1350; r++) {
    const createdAgo = Math.round((1350 - r) * spacing) + int(HOUR);
    let updatedAgo = createdAgo;
    if (r >= BULK_CHANGE.from && r <= BULK_CHANGE.to) updatedAgo = BULK_CHANGE.ago;
    else if (rand() < 0.45) updatedAgo = int(createdAgo);

    const bike = pick(bikes);
    const customer = customers[int(178)];
    const startMs = t0 - createdAgo + (1 + int(14)) * DAY;
    const days = 1 + int(5);
    const endMs = startMs + (days - 1) * DAY;
    // Whole euros plus 5 to 94 cents: never a whole number, so a number column must keep decimals.
    const total = (Math.floor(days * bike.daily_rate) * 100 + 5 + int(90)) / 100;
    let status = 'active';
    if (endMs < t0 - DAY) status = rand() < 0.1 ? 'cancelled' : 'returned';
    else if (startMs > t0) status = 'booked';
    const by = r % 5 < 3 ? desk : r % 5 === 3 ? manager : accounts.get(customer.email) ?? desk;

    const rental = {
      ...builtIn(by, createdAgo, updatedAgo),
      bike_id: RENTALS_WITH_MISSING_BIKE.has(r) ? hex(24) : bike.id,
      customer_email: customer.email,
      start_date: r === RENTAL_WITH_IMPOSSIBLE_DATE ? '2026-13-45' : dateOnly(startMs),
      end_date: dateOnly(endMs),
      total: RENTALS_WITH_TEXT_TOTAL.has(r) ? '12,50' : total,
      status,
      extras: EXTRAS.filter(() => rand() < 0.25),
      paid: status === 'returned' || rand() < 0.5,
    };

    const unknown = RENTALS_WITH_UNKNOWN_EMAIL.indexOf(r);
    if (unknown !== -1) rental.customer_email = person(180 + unknown).email;

    const contract = RENTALS_WITH_CONTRACT.indexOf(r);
    if (contract !== -1) {
      const fileName = `${hex(8)}_contract-${twoDigits(contract + 1)}.pdf`;
      rental.contract_file = `https://base44.app/api/apps/${APP}/files/mp/public/${APP}/${fileName}`;
      addFile(rental.contract_file, 'pdf', fileName);
    } else if (r % 10 === 3) {
      rental.contract_file = null;
    }

    // A field from an earlier version of the app. It is not in the schema any more.
    if (r % 34 === 5) rental.legacy_code = `R-${2000 + r}`;
    rentals.push(rental);
  }

  // ----------------------------------------------------------- reviews
  const reviews = [];
  let photoNumber = 0;
  let reviewsWithPhotos = 0;
  for (let v = 0; v < 240; v++) {
    const rental = pick(rentals);
    const createdAgo = Math.round((380 - v * 1.55) * DAY) + int(HOUR);
    const review = {
      ...builtIn(accounts.get(rental.customer_email) ?? desk, createdAgo, rand() < 0.2 ? int(createdAgo) : createdAgo),
      rental_id: rental.id,
      rating: pick(RATINGS),
      comment: v % 14 === 3 ? COMMENTS_WITH_ENTITIES[((v - 3) / 14) % COMMENTS_WITH_ENTITIES.length] : pick(COMMENTS),
      photos: [],
    };
    if (v % 12 === 1) {
      // 20 reviews have photos: the first ten have two, the rest one. 30 photos in all.
      const count = reviewsWithPhotos < 10 ? 2 : 1;
      reviewsWithPhotos += 1;
      for (let n = 0; n < count; n++) {
        photoNumber += 1;
        const fileName = `${hex(8)}_review-${twoDigits(photoNumber)}.png`;
        const url = `https://media.base44.com/images/public/${APP}/${fileName}`;
        if (photoNumber === 19) addMissing(url);
        else addFile(url, 'png', fileName);
        review.photos.push(url);
      }
    }
    reviews.push(review);
  }

  // ---------------------------------------------------- maintenance log
  // Nobody has touched this entity for more than 200 days: it is what a dormant table looks like.
  const logs = [];
  const quietFor = 201 * DAY;
  for (let m = 0; m < 45; m++) {
    const createdAgo = (420 - m * 4) * DAY + int(HOUR);
    const log = {
      ...builtIn(m % 2 === 0 ? mechanic : manager, createdAgo, quietFor + int(createdAgo - quietFor)),
      bike_id: bikes[m % bikes.length].id,
      performed_at: new Date(t0 - createdAgo - 2 * HOUR).toISOString(),
      description: JOBS[m % JOBS.length],
      cost: JOB_COSTS[m % JOB_COSTS.length],
    };
    if (m === 17) {
      // One scan is far too large to copy. The stand-in announces its size and never sends it.
      log.attachment = `https://media.base44.com/files/public/${APP}/${hex(8)}_frame-scan.tif`;
      files.set(log.attachment, { bytes: null, contentType: 'image/tiff', status: 200, declaredLength: 73_000_000 });
    }
    // Private files are kept as a reference, not as a web address.
    if (m === 8 || m === 30) log.report_uri = `private/${APP}/${hex(8)}_service-report-${m === 8 ? 1 : 2}.pdf`;
    logs.push(log);
  }

  // ---------------------------------------------------------- settings
  const settings = [
    { key: 'shop_name', value: 'Pedal & Co.' },
    { key: 'share_link', value: `https://${SLUG}.base44.app/Bikes`, api_token: '' },
    { key: 'payments', value: 'card', api_token: 'demo-token-not-a-real-secret-1' },
    { key: 'newsletter', value: 'monthly', api_token: 'demo-token-not-a-real-secret-2' },
  ].map((setting, index) => ({ ...builtIn(owner, 300 * DAY, index === 0 ? 12 * DAY : 300 * DAY), ...setting }));

  return {
    records: {
      User: users,
      Location: locations,
      Bike: bikes,
      Customer: customers,
      Rental: rentals,
      Review: reviews,
      MaintenanceLog: logs,
      Coupon: [],
      AppSetting: settings,
    },
    files,
  };
}
