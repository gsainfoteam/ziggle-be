// AS18297 snapshot reviewed 2026-12-30. No external lookup on request paths.
// https://www.pdflibr.com/AS18297 and https://www.ipregistry.co/AS18297
export const DEFAULT_GIST_NETWORK_CIDRS = [
  ...[48, 49, 52, 53, 54, 55, 56, 57, 58, 59].map((n) => `203.230.${n}.0/24`),
  '203.237.32.0/19',
  ...Array.from({ length: 16 }, (_, n) => `210.107.${176 + n}.0/24`),
].join(',');
