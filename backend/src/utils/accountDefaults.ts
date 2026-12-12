import { randomInt } from 'crypto';

/**
 * Capitalize name initials without lowercasing names such as McDonald. A word typed ENTIRELY
 * in capitals (two or more letters, e.g. "KUMAR", caps lock) is not a deliberate spelling, so
 * it is title-cased — each part after a hyphen or apostrophe too ("O'BRIEN" → "O'Brien").
 */
export function normalizePersonName(name: string): string {
  return name.trim().split(/\s+/u).map(normalizeNamePart).join(' ');
}

function normalizeNamePart(part: string): string {
  const letters = part.match(/\p{L}/gu) ?? [];
  const allCaps = letters.length >= 2 && part === part.toUpperCase() && part !== part.toLowerCase();
  if (allCaps) return part.toLowerCase().replace(/(^|[-'’])(\p{L})/gu, (_m, sep: string, letter: string) => sep + letter.toUpperCase());
  return part.replace(/\p{L}/u, (letter) => letter.toUpperCase());
}

/** Short, cryptographically random temporary credentials; omit easily confused characters. */
export function generateTemporaryPassword(minLength = 8): string {
  const groups = ['ABCDEFGHJKMNPQRSTUVWXYZ', 'abcdefghjkmnpqrstuvwxyz', '23456789', '!@#'];
  const length = Math.max(8, Number.isFinite(minLength) ? Math.ceil(minLength) : 8);
  const pick = (alphabet: string) => alphabet[randomInt(alphabet.length)];
  const characters = groups.map(pick);
  const alphabet = groups.join('');
  while (characters.length < length) characters.push(pick(alphabet));
  for (let index = characters.length - 1; index > 0; index--) {
    const other = randomInt(index + 1);
    [characters[index], characters[other]] = [characters[other], characters[index]];
  }
  return characters.join('');
}
