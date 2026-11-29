/**
 * Region code → icon pack entry names (B4-W2a review follow-up).
 *
 * Region pools know their code (`region: 'JP'`), which is a far stronger hint than any word in
 * the pool name — but pack entries are named inconsistently: Qure uses `Hong_Kong` /
 * `United_States` / `Korea`, while lige prefixes a directory and a serial
 * (`01Country/Hong Kong(1)`). The shared matcher already normalizes separators, directories and
 * serial numbers, so listing the real spellings per pack here is enough.
 *
 * Order matters: canonical country names first, then short codes/aliases. Pools and groups try
 * these names before any keyword from the block name, so a region pool always wins over an
 * unrelated word in its title. Data only — no imports, no side effects.
 */
export const REGION_ICON_NAMES: Readonly<Record<string, readonly string[]>> = {
  // The 12 built-in region pools (design §3.2 / T1).
  HK: ['Hong_Kong', 'Hong Kong', 'HK'],
  TW: ['Taiwan', 'TW'],
  JP: ['Japan', 'JP'],
  SG: ['Singapore', 'SG'],
  US: ['United_States', 'United States', 'US', 'USA', 'America'],
  KR: ['Korea', 'South_Korea', 'South Korea', 'KR'],
  GB: ['United_Kingdom', 'United Kingdom', 'UK', 'GB', 'England'],
  DE: ['Germany', 'DE'],
  FR: ['France', 'FR'],
  NL: ['Netherlands', 'Holland', 'NL'],
  CA: ['Canada', 'CA'],
  AU: ['Australia', 'AU'],
  // Remaining regions the app can filter on, so user-made pools get a flag too.
  MO: ['Macau', 'Macao', 'MO'],
  IN: ['India', 'IN'],
  RU: ['Russia', 'RU'],
  TR: ['Turkey', 'Turkiye', 'TR'],
  AR: ['Argentina', 'AR'],
  BR: ['Brazil', 'BR'],
  MY: ['Malaysia', 'MY'],
  TH: ['Thailand', 'TH'],
  VN: ['Vietnam', 'VN'],
  PH: ['Philippines', 'PH'],
  ID: ['Indonesia', 'ID'],
  CH: ['Switzerland', 'CH'],
  SE: ['Sweden', 'SE'],
  IT: ['Italy', 'IT'],
  ES: ['Spain', 'ES'],
  AE: ['United_Arab_Emirates', 'United Arab Emirates', 'UAE', 'AE'],
  NG: ['Nigeria', 'NG'],
  NZ: ['New_Zealand', 'New Zealand', 'NZ'],
};
