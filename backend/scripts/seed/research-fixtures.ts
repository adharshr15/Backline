// Vocabulary for the research-scale corpus (scripts/seed/research.ts). Kept apart
// from fixtures.ts, which is the hand-written dev seed: nothing here names a real
// band or venue -- names are combined from these word lists.

export type ResearchCity = { key: string; name: string; state: string; lat: number; lng: number; weight: number };

/** ~10 Texas and Southern cities; `weight` is the share of profiles/shows. */
export const RESEARCH_CITIES: ResearchCity[] = [
  { key: "houston", name: "Houston", state: "TX", lat: 29.7604, lng: -95.3698, weight: 0.17 },
  { key: "dallas", name: "Dallas", state: "TX", lat: 32.7767, lng: -96.797, weight: 0.14 },
  { key: "austin", name: "Austin", state: "TX", lat: 30.2672, lng: -97.7431, weight: 0.15 },
  { key: "san-antonio", name: "San Antonio", state: "TX", lat: 29.4241, lng: -98.4936, weight: 0.11 },
  { key: "fort-worth", name: "Fort Worth", state: "TX", lat: 32.7555, lng: -97.3308, weight: 0.07 },
  { key: "el-paso", name: "El Paso", state: "TX", lat: 31.7619, lng: -106.485, weight: 0.06 },
  { key: "denton", name: "Denton", state: "TX", lat: 33.2148, lng: -97.1331, weight: 0.05 },
  { key: "college-station", name: "College Station", state: "TX", lat: 30.628, lng: -96.3344, weight: 0.05 },
  { key: "new-orleans", name: "New Orleans", state: "LA", lat: 29.9511, lng: -90.0715, weight: 0.12 },
  { key: "oklahoma-city", name: "Oklahoma City", state: "OK", lat: 35.4676, lng: -97.5164, weight: 0.08 },
];

export const FIRST_NAMES = [
  "Alex", "Jordan", "Sam", "Taylor", "Casey", "Riley", "Morgan", "Jamie", "Avery", "Quinn",
  "Maya", "Luis", "Sofia", "Diego", "Priya", "Noah", "Emma", "Liam", "Olivia", "Mateo",
  "Ava", "Elijah", "Isabella", "Lucas", "Mia", "Ethan", "Camila", "Aiden", "Harper", "Daniel",
  "Lena", "Marcus", "Chloe", "Andre", "Zoe", "Hector", "Nina", "Owen", "Rosa", "Theo",
  "Yuki", "Kofi", "Amara", "Ines", "Ravi", "Jade", "Cole", "Marisol", "Dante", "Hazel",
  "Wren", "Felix", "Iris", "Jonah", "Lucia", "Miles", "Nora", "Omar", "Paige", "Reed",
  "Sage", "Tomas", "Uma", "Vince", "Willa", "Xavier", "Yara", "Zane", "Beatriz", "Cyrus",
];

export const LAST_NAMES = [
  "Garcia", "Nguyen", "Smith", "Johnson", "Martinez", "Lee", "Brown", "Davis", "Lopez", "Wilson",
  "Hernandez", "Clark", "Lewis", "Walker", "Young", "Allen", "King", "Wright", "Scott", "Torres",
  "Hill", "Flores", "Green", "Adams", "Baker", "Rivera", "Campbell", "Mitchell", "Carter", "Roberts",
  "Patel", "Kim", "Chen", "Okafor", "Silva", "Reyes", "Cruz", "Ramos", "Ortiz", "Morales",
  "Brooks", "Hayes", "Price", "Bennett", "Wood", "Barnes", "Ross", "Henderson", "Coleman", "Jenkins",
  "Perry", "Powell", "Long", "Hughes", "Flynn", "Vega", "Castillo", "Moreno", "Duarte", "Salazar",
];

export const NAME_ADJECTIVES = [
  "Velvet", "Hollow", "Neon", "Paper", "Static", "Golden", "Broken", "Silent", "Crimson", "Electric",
  "Pale", "Feral", "Lunar", "Rusty", "Wild", "Tender", "Gilded", "Phantom", "Liquid", "Sour",
  "Bitter", "Sunken", "Copper", "Holy", "Glass", "Cosmic", "Midnight", "Plastic", "Burning", "Faded",
  "Dusty", "Savage", "Gentle", "Wicked", "Hazy", "Iron", "Salt", "Blue", "Black", "Violet",
];

export const NAME_NOUNS = [
  "Wolves", "Rivers", "Ghosts", "Saints", "Echo", "Moth", "Signal", "Harbor", "Cathedral", "Static",
  "Lantern", "Coyote", "Mirage", "Thorn", "Antenna", "Orchard", "Comet", "Vessel", "Prairie", "Delta",
  "Bayou", "Mesa", "Arcade", "Engine", "Mosaic", "Fever", "Hymn", "Satellite", "Garden", "Machine",
  "Lotus", "Spiral", "Canyon", "Tide", "Ember", "Shrine", "Parade", "Siren", "Veil", "Horizon",
  "Ruins", "Pilot", "Magnet", "Ocean", "Window", "Kitchen", "Monument", "Feather", "Fossil", "Riot",
];

export const VENUE_KINDS = [
  "Hall", "Room", "Tavern", "Lounge", "House", "Club", "Ballroom", "Theater", "Bar", "Social Club",
  "Warehouse", "Saloon", "Cantina", "Listening Room", "Music Hall", "Icehouse", "Garage", "Basement",
];

export const DIY_KINDS = ["House", "Basement", "Garage", "Loft", "Backyard", "Warehouse"];

export const STREETS = [
  "Main St", "Elm St", "Congress Ave", "Westheimer Rd", "Commerce St", "Magazine St", "Broadway",
  "Houston St", "Fry St", "Montrose Blvd", "Deep Ellum Ave", "Frenchmen St", "Film Row", "Mesa St",
];

export const BIO_HOOKS = [
  "Loud, sweaty and always on time.",
  "Recorded our last record in a garage over one weekend.",
  "Playing every Friday we can find a stage.",
  "New songs out this season.",
  "Booking now -- message us for dates.",
  "Three-piece, one van, too many pedals.",
  "Live set leans heavy, the record leans soft.",
  "Born out of the local DIY scene.",
];

export const VENUE_BIO_HOOKS = [
  "All ages most nights.",
  "Full backline and an in-house sound engineer.",
  "Local bands every weeknight, touring acts on weekends.",
  "Neighborhood bar with a stage in the back.",
  "Great sightlines and a patio.",
  "We book local openers for every touring show.",
];

export const ROLE_BIOS: Record<string, string[]> = {
  fan: ["Always at the front.", "Going to every show I can afford.", "Record collector, show goer.", "Here for the openers."],
  musician: ["Guitarist looking for a band.", "Drummer, available for fill-ins.", "Bass player and part-time sound person.", "Songwriter, plays a little of everything."],
  photographer: ["Live music photographer.", "Shooting shows since forever.", "Concert and press photos, DM for rates."],
  scene: ["Booking local shows.", "Promoter and part-time DJ.", "Putting on DIY shows around town."],
  worker: ["Sound engineer for hire.", "Stage and lighting tech.", "Tour manager between tours."],
};

export const SHOW_NOTE_TEMPLATES = [
  "{genre} night with {headliner} and friends.",
  "{headliner} headlining, doors early, all ages.",
  "Record release show for {headliner}.",
  "A night of {genre} at {venue}.",
  "Free show, bring a friend.",
  "21+ with ID. Limited tickets at the door.",
  "{headliner} back in {city} for one night only.",
  "Benefit show for the local music fund.",
];

export const CAPTION_TEMPLATES = [
  "Last night in {city} was unreal.",
  "New {genre} songs coming soon.",
  "Thanks to everyone who came out!",
  "Practice room vibes.",
  "See you at the next one.",
  "Shot from the front row.",
  "Sold out crowd, thank you {city}!",
  "Loading in.",
];

export const COMMENT_TEXTS = [
  "so good", "need this on vinyl", "best set I've seen this year", "when's the next show?",
  "great shot", "wish I was there", "lineup goals", "see you there!",
];

/** Gear catalog: listing titles are drawn from `items`, prices from `price`. */
export const GEAR: { category: string; items: string[]; price: [number, number]; rentRate: [number, number] }[] = [
  { category: "Amp", items: ["Fender Twin Reverb", "Vox AC30", "Marshall JCM800", "Orange Rockerverb 50", "Fender Deluxe Reverb", "Mesa Boogie Mark V", "Roland JC-120"], price: [300, 1800], rentRate: [25, 80] },
  { category: "Bass", items: ["Ampeg SVT bass head", "Fender Precision Bass", "Fender Jazz Bass", "Ampeg 8x10 bass cab", "Music Man StingRay", "Rickenbacker 4003"], price: [250, 1600], rentRate: [20, 70] },
  { category: "Guitar", items: ["Fender Stratocaster", "Gibson SG", "Fender Telecaster", "Gibson Les Paul", "Rickenbacker 330", "Fender Jazzmaster", "Gretsch hollow body"], price: [300, 2500], rentRate: [20, 60] },
  { category: "Drums", items: ["Ludwig drum kit", "Pearl snare", "Zildjian cymbal pack", "DW pedal", "Gretsch drum kit", "Tama hardware set"], price: [150, 2000], rentRate: [30, 120] },
  { category: "Keys / Synth", items: ["Nord Stage", "Korg MS-20", "Roland Juno-106", "Moog Subsequent 37", "Rhodes Mark I", "Yamaha DX7"], price: [400, 3000], rentRate: [30, 100] },
  { category: "PA / Speakers", items: ["QSC K12 powered speakers", "Mackie mixer", "PA system with subs", "Behringer X32 console", "JBL monitor wedges"], price: [300, 3500], rentRate: [60, 250] },
  { category: "Pedals / FX", items: ["Big Muff fuzz", "Boss DD-3 delay", "Strymon BigSky reverb", "Ibanez Tube Screamer", "Electro-Harmonix POG", "pedalboard with power supply"], price: [50, 450], rentRate: [5, 25] },
  { category: "Microphones", items: ["Shure SM58", "Shure SM57", "Sennheiser e609", "drum mic kit", "Neumann condenser mic"], price: [60, 1200], rentRate: [5, 40] },
  { category: "Recording", items: ["Focusrite audio interface", "Tascam 4-track", "studio monitors", "outboard compressor", "home studio bundle"], price: [100, 1500], rentRate: [15, 60] },
  { category: "Lighting", items: ["LED par cans", "fog machine", "DMX lighting controller", "moving head lights"], price: [80, 1200], rentRate: [20, 90] },
  { category: "DJ Gear", items: ["Pioneer CDJ pair", "Technics turntables", "DJ mixer", "Serato controller"], price: [200, 2500], rentRate: [40, 150] },
  { category: "Cases / Stands", items: ["road case", "keyboard stand", "guitar rack", "mic stand set"], price: [30, 400], rentRate: [5, 20] },
];

export const CONDITIONS = ["mint", "excellent", "good", "road-worn", "well loved"];

export const LISTING_DESCRIPTIONS = [
  "{item} in {condition} condition. Pickup in {city}.",
  "Selling my {item}, {condition}. Can meet near downtown {city}.",
  "{item} available for shows and sessions in {city}. {condition} condition.",
  "Upgrading rigs -- {item}, {condition}, works perfectly.",
  "{item} for rent by the night or weekend. Local to {city}.",
];
