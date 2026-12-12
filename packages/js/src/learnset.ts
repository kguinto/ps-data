// A species' full learnset, as Showdown resolves it for the Champions mods
// (sim/dex-species.ts, `getFullLearnset` and `learnsetParent`). Most formes
// have no learnset of their own: Megas, battle-only formes and some
// cosmetic-but-listed formes use their base species'.
import type { Learnset, Species } from './types.ts';

/** Showdown's `toID`: lowercase, alphanumerics only. */
export function toID(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/**
 * `changesFrom` as Showdown's Species constructor fills it in
 * (sim/dex-species.ts): the data's own, or else `battleOnly`, which for a
 * Mega or Primal defaults to its base species. Floette-Mega is battle-only
 * from Floette-Eternal, so it changes from Floette-Eternal, not Floette.
 */
export function changesFrom(species: Species): string | undefined {
  if (species.changesFrom) return species.changesFrom;
  const forme = species.forme ?? '';
  const battleOnly = species.battleOnly ?? (forme.includes('Mega') || forme === 'Primal' ? species.baseSpecies : undefined);
  return typeof battleOnly === 'string' ? battleOnly : battleOnly?.[0];
}

/**
 * Where Showdown looks next after a species that has a learnset (the
 * `checkingMoves` case of `learnsetParent`). In Champions mods a prevo is
 * never followed: learnsets there already list everything.
 */
function parentAfterLearnset(species: Species, pokedex: Readonly<Record<string, Species>>): string | undefined {
  if (species.prevo) return undefined;
  const from = changesFrom(species);
  if (from && species.baseSpecies !== 'Kyurem') return toID(from);
  if (species.baseSpecies) {
    // Formes like Cap Pikachu, without a prevo of their own, get their base
    // evolution line's root.
    let base = pokedex[toID(species.baseSpecies)];
    if (!base?.prevo) return undefined;
    while (base?.prevo) {
      const prevo: Species | undefined = pokedex[toID(base.prevo)];
      if (!prevo) break;
      base = prevo;
    }
    return base ? toID(base.name) : undefined;
  }
  return undefined;
}

/**
 * Every move id `speciesId` can learn: its own learnset plus those Showdown
 * chains to, sorted. Undefined if the species doesn't exist or no learnset is
 * found for it.
 *
 * Without a learnset of its own, a forme uses its `changesFrom` (see
 * changesFrom) or else its `baseSpecies`; a base species without one uses its prevo's. After a
 * learnset is found, the chain continues only through `changesFrom` (not for
 * Kyurem) or, for a forme without a prevo whose base species has one, the
 * root of that evolution line.
 */
export function fullLearnset(
  speciesId: string,
  pokedex: Readonly<Record<string, Species>>,
  learnsets: Readonly<Record<string, Learnset>>,
): string[] | undefined {
  const moves = new Set<string>();
  let found = false;
  const seen = new Set<string>();
  let id: string | undefined = speciesId;
  while (id !== undefined && !seen.has(id)) {
    seen.add(id);
    const species: Species | undefined = pokedex[id];
    if (!species) break;
    const own = learnsets[id];
    if (own) {
      found = true;
      for (const move of own.moves) moves.add(move);
      id = parentAfterLearnset(species, pokedex);
      continue;
    }
    const parent = changesFrom(species) ?? species.baseSpecies ?? species.name;
    if (parent !== species.name) {
      id = toID(parent);
    } else if (species.prevo && learnsets[toID(species.prevo)]) {
      id = toID(species.prevo);
    } else {
      break;
    }
  }
  return found ? [...moves].sort() : undefined;
}
