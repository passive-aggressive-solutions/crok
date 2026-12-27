/**
 * Public country and US-state landmark catalog for anonymous viewer globes.
 *
 * Privacy contract:
 * - Inputs carry only an ISO-3166-1 alpha-2 country code, an optional US state
 *   code, and an optional anonymous aggregate count.
 * - IP addresses, user-agent strings, cookies, and raw visitor coordinates are
 *   never accepted, stored, or emitted.
 * - Unknown, Tor, anonymous proxy, and satellite codes (XX, T1, A1, A2, O1)
 *   are ignored.
 * - US-NY visitors are included and mapped strictly to "Statue of Liberty"
 *   (40.6892, -74.0445) with no state name in any label or region field.
 * - Every active landmark renders with a single common indicator.
 */

export const COMMON_LANDMARK_INDICATOR = "common" as const;
export type CommonLandmarkIndicator = typeof COMMON_LANDMARK_INDICATOR;

export const IGNORED_REGION_CODES: ReadonlySet<string> = new Set(["XX", "T1", "A1", "A2", "O1"]);

export type LandmarkKind = "country" | "us-state" | "landmark";

export type LandmarkEntry = {
  readonly code: string;
  readonly name: string;
  readonly lat: number;
  readonly lng: number;
  readonly kind: LandmarkKind;
};

export type ViewerRegionInput = {
  country?: string | null;
  region?: string | null;
  count?: number;
};

export type ViewerLandmarkPin = {
  readonly code: string;
  readonly label: string;
  readonly lat: number;
  readonly lng: number;
  readonly indicator: CommonLandmarkIndicator;
  readonly count: number;
};

/**
 * Public landmarks for all 50 US states and DC.
 * US-NY points strictly to the Statue of Liberty with no state label.
 */
export const US_STATE_LANDMARKS: Readonly<Record<string, LandmarkEntry>> = Object.freeze({
  "US-AL": { code: "US-AL", name: "Cheaha Mountain", lat: 33.4856, lng: -85.8086, kind: "us-state" },
  "US-AK": { code: "US-AK", name: "Denali", lat: 63.0692, lng: -151.007, kind: "us-state" },
  "US-AZ": { code: "US-AZ", name: "Grand Canyon", lat: 36.1069, lng: -112.1129, kind: "us-state" },
  "US-AR": { code: "US-AR", name: "Hot Springs National Park", lat: 34.5217, lng: -93.0423, kind: "us-state" },
  "US-CA": { code: "US-CA", name: "Yosemite Valley", lat: 37.7456, lng: -119.5936, kind: "us-state" },
  "US-CO": { code: "US-CO", name: "Rocky Mountain National Park", lat: 40.3428, lng: -105.6836, kind: "us-state" },
  "US-CT": { code: "US-CT", name: "Mystic Seaport", lat: 41.3612, lng: -71.9659, kind: "us-state" },
  "US-DE": { code: "US-DE", name: "Cape Henlopen", lat: 38.7824, lng: -75.0919, kind: "us-state" },
  "US-DC": { code: "US-DC", name: "National Mall", lat: 38.8895, lng: -77.0353, kind: "us-state" },
  "US-FL": { code: "US-FL", name: "Everglades", lat: 25.2866, lng: -80.8987, kind: "us-state" },
  "US-GA": { code: "US-GA", name: "Stone Mountain", lat: 33.8053, lng: -84.1457, kind: "us-state" },
  "US-HI": { code: "US-HI", name: "Haleakala", lat: 20.7097, lng: -156.2533, kind: "us-state" },
  "US-ID": { code: "US-ID", name: "Craters of the Moon", lat: 43.4166, lng: -113.5166, kind: "us-state" },
  "US-IL": { code: "US-IL", name: "Starved Rock", lat: 41.3198, lng: -88.9937, kind: "us-state" },
  "US-IN": { code: "US-IN", name: "Indiana Dunes", lat: 41.6533, lng: -87.0524, kind: "us-state" },
  "US-IA": { code: "US-IA", name: "Effigy Mounds", lat: 43.0906, lng: -91.1862, kind: "us-state" },
  "US-KS": { code: "US-KS", name: "Tallgrass Prairie", lat: 38.4333, lng: -96.5586, kind: "us-state" },
  "US-KY": { code: "US-KY", name: "Mammoth Cave", lat: 37.187, lng: -86.1005, kind: "us-state" },
  "US-LA": { code: "US-LA", name: "Atchafalaya Basin", lat: 30.2896, lng: -91.5904, kind: "us-state" },
  "US-ME": { code: "US-ME", name: "Acadia National Park", lat: 44.3386, lng: -68.2733, kind: "us-state" },
  "US-MD": { code: "US-MD", name: "Chesapeake Bay", lat: 38.9784, lng: -76.3827, kind: "us-state" },
  "US-MA": { code: "US-MA", name: "Cape Cod National Seashore", lat: 41.9301, lng: -69.9822, kind: "us-state" },
  "US-MI": { code: "US-MI", name: "Pictured Rocks", lat: 46.5644, lng: -86.3168, kind: "us-state" },
  "US-MN": { code: "US-MN", name: "Boundary Waters", lat: 47.9975, lng: -91.4981, kind: "us-state" },
  "US-MS": { code: "US-MS", name: "Natchez Trace", lat: 32.3547, lng: -90.1782, kind: "us-state" },
  "US-MO": { code: "US-MO", name: "Gateway Arch", lat: 38.6247, lng: -90.1848, kind: "us-state" },
  "US-MT": { code: "US-MT", name: "Glacier National Park", lat: 48.7596, lng: -113.787, kind: "us-state" },
  "US-NE": { code: "US-NE", name: "Chimney Rock", lat: 41.7031, lng: -103.3477, kind: "us-state" },
  "US-NV": { code: "US-NV", name: "Red Rock Canyon", lat: 36.1358, lng: -115.427, kind: "us-state" },
  "US-NH": { code: "US-NH", name: "Mount Washington", lat: 44.2706, lng: -71.3033, kind: "us-state" },
  "US-NJ": { code: "US-NJ", name: "Delaware Water Gap", lat: 40.9718, lng: -75.1418, kind: "us-state" },
  "US-NM": { code: "US-NM", name: "White Sands", lat: 32.7872, lng: -106.3257, kind: "us-state" },
  "US-NY": { code: "US-NY", name: "Statue of Liberty", lat: 40.6892, lng: -74.0445, kind: "landmark" },
  "US-NC": { code: "US-NC", name: "Blue Ridge Parkway", lat: 35.7647, lng: -82.2651, kind: "us-state" },
  "US-ND": { code: "US-ND", name: "Theodore Roosevelt National Park", lat: 46.979, lng: -103.5387, kind: "us-state" },
  "US-OH": { code: "US-OH", name: "Cuyahoga Valley", lat: 41.2808, lng: -81.5678, kind: "us-state" },
  "US-OK": { code: "US-OK", name: "Wichita Mountains", lat: 34.7364, lng: -98.7167, kind: "us-state" },
  "US-OR": { code: "US-OR", name: "Crater Lake", lat: 42.9446, lng: -122.109, kind: "us-state" },
  "US-PA": { code: "US-PA", name: "Gettysburg National Park", lat: 39.8109, lng: -77.2367, kind: "us-state" },
  "US-RI": { code: "US-RI", name: "Block Island", lat: 41.1724, lng: -71.5581, kind: "us-state" },
  "US-SC": { code: "US-SC", name: "Congaree National Park", lat: 33.7948, lng: -80.7821, kind: "us-state" },
  "US-SD": { code: "US-SD", name: "Badlands", lat: 43.8554, lng: -102.3397, kind: "us-state" },
  "US-TN": { code: "US-TN", name: "Great Smoky Mountains", lat: 35.6118, lng: -83.4895, kind: "us-state" },
  "US-TX": { code: "US-TX", name: "Big Bend", lat: 29.2498, lng: -103.2502, kind: "us-state" },
  "US-UT": { code: "US-UT", name: "Arches National Park", lat: 38.7331, lng: -109.5925, kind: "us-state" },
  "US-VT": { code: "US-VT", name: "Green Mountains", lat: 44.1598, lng: -72.8868, kind: "us-state" },
  "US-VA": { code: "US-VA", name: "Shenandoah Valley", lat: 38.5326, lng: -78.4353, kind: "us-state" },
  "US-WA": { code: "US-WA", name: "Mount Rainier", lat: 46.8523, lng: -121.7603, kind: "us-state" },
  "US-WV": { code: "US-WV", name: "New River Gorge", lat: 38.0684, lng: -81.0826, kind: "us-state" },
  "US-WI": { code: "US-WI", name: "Apostle Islands", lat: 46.9669, lng: -90.6606, kind: "us-state" },
  "US-WY": { code: "US-WY", name: "Yellowstone", lat: 44.428, lng: -110.5885, kind: "us-state" },
});

/**
 * Public landmarks by ISO-3166-1 alpha-2 country code.
 * Covers major countries across all continents with recognizable public natural
 * or civic landmarks.
 */
export const COUNTRY_LANDMARKS: Readonly<Record<string, LandmarkEntry>> = Object.freeze({
  // Europe
  AL: { code: "AL", name: "Accursed Mountains", lat: 42.4419, lng: 19.8126, kind: "country" },
  AT: { code: "AT", name: "Grossglockner", lat: 47.0742, lng: 12.6947, kind: "country" },
  BA: { code: "BA", name: "Dinaric Alps", lat: 43.3438, lng: 17.8078, kind: "country" },
  BE: { code: "BE", name: "Ardennes", lat: 50.25, lng: 5.6667, kind: "country" },
  BG: { code: "BG", name: "Rila Mountains", lat: 42.1833, lng: 23.5833, kind: "country" },
  CH: { code: "CH", name: "Swiss Alps", lat: 46.5475, lng: 7.9821, kind: "country" },
  CY: { code: "CY", name: "Troodos Mountains", lat: 34.9364, lng: 32.8631, kind: "country" },
  CZ: { code: "CZ", name: "Bohemian Switzerland", lat: 50.8833, lng: 14.3833, kind: "country" },
  DE: { code: "DE", name: "Black Forest", lat: 48.2775, lng: 8.186, kind: "country" },
  DK: { code: "DK", name: "Mons Klint", lat: 54.9667, lng: 12.55, kind: "country" },
  EE: { code: "EE", name: "Lahemaa National Park", lat: 59.5667, lng: 25.8667, kind: "country" },
  ES: { code: "ES", name: "Pyrenees", lat: 42.65, lng: 0.65, kind: "country" },
  FI: { code: "FI", name: "Lapland Fells", lat: 67.8558, lng: 24.808, kind: "country" },
  FR: { code: "FR", name: "Mont Blanc", lat: 45.8326, lng: 6.8652, kind: "country" },
  GB: { code: "GB", name: "Stonehenge", lat: 51.1789, lng: -1.8262, kind: "country" },
  GR: { code: "GR", name: "Mount Olympus", lat: 40.0856, lng: 22.3583, kind: "country" },
  HR: { code: "HR", name: "Plitvice Lakes", lat: 44.8654, lng: 15.582, kind: "country" },
  HU: { code: "HU", name: "Lake Balaton", lat: 46.85, lng: 17.75, kind: "country" },
  IE: { code: "IE", name: "Cliffs of Moher", lat: 52.9715, lng: -9.4309, kind: "country" },
  IS: { code: "IS", name: "Vatnajokull", lat: 64.4167, lng: -16.8, kind: "country" },
  IT: { code: "IT", name: "Dolomites", lat: 46.4102, lng: 11.844, kind: "country" },
  LT: { code: "LT", name: "Curonian Spit", lat: 55.3, lng: 21.0, kind: "country" },
  LU: { code: "LU", name: "Mullerthal", lat: 49.7897, lng: 6.3075, kind: "country" },
  LV: { code: "LV", name: "Gauja Valley", lat: 57.1667, lng: 24.85, kind: "country" },
  ME: { code: "ME", name: "Durmitor", lat: 43.1333, lng: 19.0333, kind: "country" },
  MK: { code: "MK", name: "Lake Ohrid", lat: 41.0333, lng: 20.7167, kind: "country" },
  MT: { code: "MT", name: "Blue Grotto", lat: 35.8211, lng: 14.4564, kind: "country" },
  NL: { code: "NL", name: "Kinderdijk", lat: 51.8833, lng: 4.6333, kind: "country" },
  NO: { code: "NO", name: "Geirangerfjord", lat: 62.1008, lng: 7.0941, kind: "country" },
  PL: { code: "PL", name: "Tatra Mountains", lat: 49.1794, lng: 20.0881, kind: "country" },
  PT: { code: "PT", name: "Douro Valley", lat: 41.1621, lng: -7.7869, kind: "country" },
  RO: { code: "RO", name: "Carpathian Mountains", lat: 45.5833, lng: 24.6333, kind: "country" },
  RS: { code: "RS", name: "Tara National Park", lat: 43.9167, lng: 19.45, kind: "country" },
  RU: { code: "RU", name: "Lake Baikal", lat: 53.5587, lng: 108.165, kind: "country" },
  SE: { code: "SE", name: "Abisko National Park", lat: 68.3495, lng: 18.8312, kind: "country" },
  SI: { code: "SI", name: "Lake Bled", lat: 46.3639, lng: 14.0938, kind: "country" },
  SK: { code: "SK", name: "High Tatras", lat: 49.1642, lng: 20.1319, kind: "country" },
  TR: { code: "TR", name: "Cappadocia", lat: 38.6431, lng: 34.8289, kind: "country" },
  UA: { code: "UA", name: "Hoverla", lat: 48.1603, lng: 24.5, kind: "country" },

  // North & Central America & Caribbean
  BS: { code: "BS", name: "Exuma Cays", lat: 24.25, lng: -76.5, kind: "country" },
  BZ: { code: "BZ", name: "Great Blue Hole", lat: 17.316, lng: -87.5351, kind: "country" },
  CA: { code: "CA", name: "Banff / Canadian Rockies", lat: 51.4968, lng: -115.9281, kind: "country" },
  CR: { code: "CR", name: "Arenal Volcano", lat: 10.4626, lng: -84.7032, kind: "country" },
  CU: { code: "CU", name: "Vinales Valley", lat: 22.6189, lng: -83.7158, kind: "country" },
  DO: { code: "DO", name: "Pico Duarte", lat: 19.0231, lng: -70.9981, kind: "country" },
  GT: { code: "GT", name: "Tikal", lat: 17.222, lng: -89.6237, kind: "country" },
  HN: { code: "HN", name: "Copan Ruins", lat: 14.84, lng: -89.1419, kind: "country" },
  JM: { code: "JM", name: "Blue Mountains", lat: 18.0464, lng: -76.5789, kind: "country" },
  MX: { code: "MX", name: "Chichen Itza", lat: 20.6843, lng: -88.5678, kind: "country" },
  NI: { code: "NI", name: "Ometepe Island", lat: 11.5097, lng: -85.5819, kind: "country" },
  PA: { code: "PA", name: "Panama Canal", lat: 9.08, lng: -79.68, kind: "country" },
  PR: { code: "PR", name: "El Yunque", lat: 18.3167, lng: -65.7833, kind: "country" },
  SV: { code: "SV", name: "Santa Ana Volcano", lat: 13.853, lng: -89.63, kind: "country" },
  TT: { code: "TT", name: "Asa Wright Nature Centre", lat: 10.7167, lng: -61.2981, kind: "country" },
  US: { code: "US", name: "Grand Canyon", lat: 36.1069, lng: -112.1129, kind: "country" },

  // South America
  AR: { code: "AR", name: "Patagonia / Fitz Roy", lat: -49.2713, lng: -73.0432, kind: "country" },
  BO: { code: "BO", name: "Salar de Uyuni", lat: -20.1338, lng: -67.4891, kind: "country" },
  BR: { code: "BR", name: "Iguazu Falls", lat: -25.6953, lng: -54.4367, kind: "country" },
  CL: { code: "CL", name: "Torres del Paine", lat: -50.9423, lng: -73.4068, kind: "country" },
  CO: { code: "CO", name: "Cocora Valley", lat: 4.6378, lng: -75.4875, kind: "country" },
  EC: { code: "EC", name: "Galapagos Islands", lat: -0.9538, lng: -90.9656, kind: "country" },
  GY: { code: "GY", name: "Kaieteur Falls", lat: 5.1778, lng: -59.4806, kind: "country" },
  PE: { code: "PE", name: "Machu Picchu", lat: -13.1631, lng: -72.545, kind: "country" },
  PY: { code: "PY", name: "Ybycui National Park", lat: -26.0772, lng: -56.8467, kind: "country" },
  SR: { code: "SR", name: "Central Suriname Nature Reserve", lat: 4.0, lng: -56.5, kind: "country" },
  UY: { code: "UY", name: "Cabo Polonio", lat: -34.4036, lng: -53.7806, kind: "country" },
  VE: { code: "VE", name: "Angel Falls", lat: 5.9701, lng: -62.5362, kind: "country" },

  // Asia
  AE: { code: "AE", name: "Liwa Oasis", lat: 23.1333, lng: 53.7667, kind: "country" },
  AM: { code: "AM", name: "Lake Sevan", lat: 40.35, lng: 45.35, kind: "country" },
  AZ: { code: "AZ", name: "Gobustan", lat: 40.1114, lng: 49.3811, kind: "country" },
  BD: { code: "BD", name: "Sundarbans", lat: 21.9497, lng: 89.1833, kind: "country" },
  BH: { code: "BH", name: "Tree of Life", lat: 25.9942, lng: 50.5831, kind: "country" },
  BN: { code: "BN", name: "Ulu Temburong", lat: 4.55, lng: 115.1667, kind: "country" },
  BT: { code: "BT", name: "Paro Taktsang", lat: 27.4919, lng: 89.3636, kind: "country" },
  CN: { code: "CN", name: "Zhangjiajie", lat: 29.317, lng: 110.434, kind: "country" },
  GE: { code: "GE", name: "Mount Kazbek", lat: 42.6967, lng: 44.5186, kind: "country" },
  HK: { code: "HK", name: "Victoria Peak", lat: 22.2759, lng: 114.1455, kind: "country" },
  ID: { code: "ID", name: "Mount Bromo", lat: -7.9425, lng: 112.953, kind: "country" },
  IL: { code: "IL", name: "Masada", lat: 31.3156, lng: 35.3536, kind: "country" },
  IN: { code: "IN", name: "Himalayas", lat: 30.7346, lng: 79.0669, kind: "country" },
  IQ: { code: "IQ", name: "Mesopotamian Marshes", lat: 31.0, lng: 47.0, kind: "country" },
  IR: { code: "IR", name: "Mount Damavand", lat: 35.9519, lng: 52.1094, kind: "country" },
  JO: { code: "JO", name: "Petra", lat: 30.3285, lng: 35.4444, kind: "country" },
  JP: { code: "JP", name: "Mount Fuji", lat: 35.3606, lng: 138.7274, kind: "country" },
  KG: { code: "KG", name: "Issyk-Kul", lat: 42.4167, lng: 77.25, kind: "country" },
  KH: { code: "KH", name: "Angkor Wat", lat: 13.4125, lng: 103.867, kind: "country" },
  KR: { code: "KR", name: "Seoraksan", lat: 38.1194, lng: 128.4656, kind: "country" },
  KW: { code: "KW", name: "Failaka Island", lat: 29.4333, lng: 48.3333, kind: "country" },
  KZ: { code: "KZ", name: "Charyn Canyon", lat: 43.3514, lng: 79.0794, kind: "country" },
  LA: { code: "LA", name: "Kuang Si Falls", lat: 19.7494, lng: 101.9917, kind: "country" },
  LB: { code: "LB", name: "Cedars of God", lat: 34.2436, lng: 36.0486, kind: "country" },
  LK: { code: "LK", name: "Sigiriya", lat: 7.957, lng: 80.7603, kind: "country" },
  MM: { code: "MM", name: "Bagan Plains", lat: 21.1717, lng: 94.8585, kind: "country" },
  MN: { code: "MN", name: "Gobi Desert", lat: 43.5, lng: 104.5, kind: "country" },
  MV: { code: "MV", name: "Baa Atoll", lat: 5.1667, lng: 73.0, kind: "country" },
  MY: { code: "MY", name: "Mount Kinabalu", lat: 6.075, lng: 116.5583, kind: "country" },
  NP: { code: "NP", name: "Mount Everest", lat: 27.9881, lng: 86.925, kind: "country" },
  OM: { code: "OM", name: "Jebel Akhdar", lat: 23.0736, lng: 57.6611, kind: "country" },
  PH: { code: "PH", name: "Chocolate Hills", lat: 9.8297, lng: 124.1397, kind: "country" },
  PK: { code: "PK", name: "Karakoram / K2", lat: 35.8808, lng: 76.5155, kind: "country" },
  QA: { code: "QA", name: "Khor Al Adaid", lat: 24.645, lng: 51.315, kind: "country" },
  SA: { code: "SA", name: "AlUla", lat: 26.6084, lng: 37.9232, kind: "country" },
  SG: { code: "SG", name: "Gardens by the Bay", lat: 1.2816, lng: 103.8636, kind: "country" },
  TH: { code: "TH", name: "Phang Nga Bay", lat: 8.275, lng: 98.5, kind: "country" },
  TJ: { code: "TJ", name: "Pamir Mountains", lat: 38.5, lng: 72.5, kind: "country" },
  TW: { code: "TW", name: "Taroko Gorge", lat: 24.1586, lng: 121.6214, kind: "country" },
  UZ: { code: "UZ", name: "Registan", lat: 39.6547, lng: 66.9756, kind: "country" },
  VN: { code: "VN", name: "Ha Long Bay", lat: 20.9101, lng: 107.1839, kind: "country" },

  // Africa
  AO: { code: "AO", name: "Kalandula Falls", lat: -9.0736, lng: 16.0028, kind: "country" },
  BW: { code: "BW", name: "Okavango Delta", lat: -19.2833, lng: 22.9, kind: "country" },
  CI: { code: "CI", name: "Tai National Park", lat: 5.8333, lng: -7.1667, kind: "country" },
  CM: { code: "CM", name: "Mount Cameroon", lat: 4.2167, lng: 9.1708, kind: "country" },
  DZ: { code: "DZ", name: "Tassili n'Ajjer", lat: 25.5, lng: 9.0, kind: "country" },
  EG: { code: "EG", name: "Pyramids of Giza", lat: 29.9792, lng: 31.1342, kind: "country" },
  ET: { code: "ET", name: "Simien Mountains", lat: 13.25, lng: 38.1, kind: "country" },
  GH: { code: "GH", name: "Kakum National Park", lat: 5.35, lng: -1.3833, kind: "country" },
  KE: { code: "KE", name: "Mount Kenya", lat: -0.1521, lng: 37.3084, kind: "country" },
  MA: { code: "MA", name: "Atlas Mountains", lat: 31.06, lng: -7.9158, kind: "country" },
  MG: { code: "MG", name: "Avenue of the Baobabs", lat: -20.2508, lng: 44.4183, kind: "country" },
  MU: { code: "MU", name: "Le Morne Brabant", lat: -20.4608, lng: 57.3144, kind: "country" },
  MZ: { code: "MZ", name: "Bazaruto Archipelago", lat: -21.65, lng: 35.4833, kind: "country" },
  NA: { code: "NA", name: "Sossusvlei", lat: -24.7274, lng: 15.3424, kind: "country" },
  NG: { code: "NG", name: "Zuma Rock", lat: 9.1306, lng: 7.2336, kind: "country" },
  RW: { code: "RW", name: "Volcanoes National Park", lat: -1.4833, lng: 29.5333, kind: "country" },
  SC: { code: "SC", name: "Aldabra Atoll", lat: -9.4167, lng: 46.3667, kind: "country" },
  SN: { code: "SN", name: "Lake Retba", lat: 14.8386, lng: -17.2353, kind: "country" },
  TN: { code: "TN", name: "Chott el Djerid", lat: 33.7, lng: 8.4333, kind: "country" },
  TZ: { code: "TZ", name: "Mount Kilimanjaro", lat: -3.0674, lng: 37.3556, kind: "country" },
  UG: { code: "UG", name: "Rwenzori Mountains", lat: 0.3833, lng: 29.8667, kind: "country" },
  ZA: { code: "ZA", name: "Table Mountain", lat: -33.9628, lng: 18.4098, kind: "country" },
  ZM: { code: "ZM", name: "Victoria Falls", lat: -17.9243, lng: 25.8572, kind: "country" },
  ZW: { code: "ZW", name: "Matobo Hills", lat: -20.55, lng: 28.5, kind: "country" },

  // Oceania
  AU: { code: "AU", name: "Uluru", lat: -25.3444, lng: 131.0369, kind: "country" },
  FJ: { code: "FJ", name: "Yasawa Islands", lat: -16.9, lng: 177.4, kind: "country" },
  NZ: { code: "NZ", name: "Milford Sound", lat: -44.6414, lng: 167.8974, kind: "country" },
  PG: { code: "PG", name: "Mount Wilhelm", lat: -5.78, lng: 145.0297, kind: "country" },
  WS: { code: "WS", name: "To Sua Ocean Trench", lat: -14.01, lng: -171.5639, kind: "country" },
});

function cleanCode(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.trim().toUpperCase();
}

function cleanCount(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 1;
  const n = Math.floor(raw);
  return n > 0 ? n : 0;
}

/**
 * Resolve an anonymous country + optional US state region to a public landmark.
 *
 * - Unknown / Tor / proxy codes (XX, T1, A1, A2, O1) return null.
 * - US + NY (or region "US-NY") resolves strictly to "Statue of Liberty"
 *   (40.6892, -74.0445) with no state name.
 * - Never reads or retains IP, user-agent, or raw coordinates.
 */
export function resolveLandmark(input: ViewerRegionInput | null | undefined): LandmarkEntry | null {
  if (!input || typeof input !== "object") return null;
  const country = cleanCode(input.country);
  if (!country || IGNORED_REGION_CODES.has(country)) return null;

  if (country === "US") {
    const rawRegion = cleanCode(input.region);
    if (rawRegion && !IGNORED_REGION_CODES.has(rawRegion)) {
      const stateKey = rawRegion.startsWith("US-") ? rawRegion : `US-${rawRegion}`;
      const stateEntry = US_STATE_LANDMARKS[stateKey];
      if (stateEntry) return stateEntry;
    }
    return COUNTRY_LANDMARKS.US ?? null;
  }

  return COUNTRY_LANDMARKS[country] ?? null;
}

/**
 * Turn a list of anonymous viewer region observations into deduplicated,
 * metadata-free public landmark pins with a single common indicator.
 *
 * Any extraneous fields on input objects are dropped.
 */
export function filterViewerLandmarks(inputs: readonly ViewerRegionInput[] | null | undefined): ViewerLandmarkPin[] {
  if (!Array.isArray(inputs) || inputs.length === 0) return [];
  const byCode = new Map<string, { entry: LandmarkEntry; count: number }>();

  for (const item of inputs) {
    const entry = resolveLandmark(item);
    if (!entry) continue;
    const add = item?.count === undefined ? 1 : cleanCount(item.count);
    if (add <= 0) continue;
    const prev = byCode.get(entry.code);
    if (prev) {
      prev.count += add;
    } else {
      byCode.set(entry.code, { entry, count: add });
    }
  }

  return Array.from(byCode.values())
    .sort((a, b) => a.entry.code.localeCompare(b.entry.code))
    .map(({ entry, count }) => ({
      code: entry.code,
      label: entry.name,
      lat: entry.lat,
      lng: entry.lng,
      indicator: COMMON_LANDMARK_INDICATOR,
      count,
    }));
}

/** Format an accessible aria-label for a landmark pin without exposing any visitor metadata. */
export function formatLandmarkLabel(pin: Pick<ViewerLandmarkPin, "label">): string {
  return pin.label;
}
