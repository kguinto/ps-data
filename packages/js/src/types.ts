// Types for every table. Field names and value types follow Showdown's own
// declarations (sim/dex-*.ts) where it has them; `scripts/check-data-types.ts`
// checks that every file in data/ fits these types with no unknown fields.

// Handler types are generated per kind from data/handlers.json; see the
// README's "Handlers".
import type {
  AbilityHandlers,
  ConditionHandlers,
  HitEffectHandlers,
  ItemHandlers,
  MoveHandlers,
  SecondaryEffectHandlers,
} from '../data/handler-types.js';

export type * from '../data/handler-types.js';

/** A patch id: the UTC date of the patch's first commit, as `YYYY.M.D` (valid semver). */
export type PatchId = string;

/** A semver range over patch ids: `*`, `<2026.12.2`, `>=2026.6.17 <2026.9.9`, joined with ` || `. */
export type PatchRange = string;

/** One version of an entity, with the patches it covers. */
export type Versioned<T> = T & { readonly patches: PatchRange };

/** A table as stored: every entity's versions, oldest first. */
export type VersionedTable<T> = Readonly<Record<string, readonly Versioned<T>[]>>;

// ------------------------------------------------------------- shared

export type TypeName =
  | 'Bug' | 'Dark' | 'Dragon' | 'Electric' | 'Fairy' | 'Fighting' | 'Fire' | 'Flying' | 'Ghost' | 'Grass'
  | 'Ground' | 'Ice' | 'Normal' | 'Poison' | 'Psychic' | 'Rock' | 'Steel' | 'Stellar' | 'Water';

export type StatId = 'hp' | 'atk' | 'def' | 'spa' | 'spd' | 'spe';
export type StatIdExceptHP = Exclude<StatId, 'hp'>;
export type BoostId = StatIdExceptHP | 'accuracy' | 'evasion';
export type StatsTable = Readonly<Record<StatId, number>>;
export type SparseBoostsTable = Readonly<Partial<Record<BoostId, number>>>;

export type GenderName = 'M' | 'F' | 'N';
export type StatusId = 'brn' | 'frz' | 'par' | 'psn' | 'slp' | 'tox';

/** An effect a move, item or ability leaves behind (a volatile, side or field condition). */
export interface Condition {
  readonly duration?: number;
  readonly counterMax?: number;
  readonly effectType?: 'Condition' | 'Weather' | 'Status' | 'Terrain';
  readonly noCopy?: boolean;
  readonly handlers?: ConditionHandlers;
}

// ------------------------------------------------------------ pokedex

export type EvoType = 'trade' | 'useItem' | 'levelMove' | 'levelExtra' | 'levelFriendship' | 'levelHold' | 'other';

export interface Species {
  readonly num: number;
  readonly name: string;
  readonly baseSpecies?: string;
  readonly forme?: string;
  readonly baseForme?: string;
  /** From data/text/pokedex.ts: "Mega Venusaur". */
  readonly formeName?: string;
  readonly types: readonly TypeName[];
  readonly gender?: GenderName;
  readonly genderRatio?: { readonly M: number; readonly F: number };
  readonly baseStats: StatsTable;
  readonly abilities: { readonly 0: string; readonly 1?: string; readonly H?: string; readonly S?: string };
  readonly heightm: number;
  readonly weightkg: number;
  readonly color: string;
  readonly eggGroups: readonly string[];
  readonly prevo?: string;
  readonly evos?: readonly string[];
  readonly evoType?: EvoType;
  readonly evoLevel?: number;
  readonly evoItem?: string;
  readonly evoMove?: string;
  readonly evoCondition?: string;
  readonly evoRegion?: string;
  readonly otherFormes?: readonly string[];
  readonly cosmeticFormes?: readonly string[];
  readonly formeOrder?: readonly string[];
  readonly requiredItem?: string;
  readonly requiredAbility?: string;
  readonly battleOnly?: string | readonly string[];
  readonly changesFrom?: string;
  readonly canGigantamax?: string;
  readonly canHatch?: boolean;
  readonly gen?: number;
  readonly mother?: string;
  readonly tags?: readonly string[];
}

// -------------------------------------------------------------- moves

export type MoveCategory = 'Physical' | 'Special' | 'Status';

export type MoveTarget =
  | 'adjacentAlly' | 'adjacentAllyOrSelf' | 'adjacentFoe' | 'all' | 'allAdjacent' | 'allAdjacentFoes'
  | 'allies' | 'allySide' | 'allyTeam' | 'any' | 'foeSide' | 'normal' | 'randomNormal' | 'scripted' | 'self';

/** Showdown's `MoveFlags` (sim/dex-moves.ts). */
export type MoveFlag =
  | 'allyanim' | 'bypasssub' | 'bite' | 'bullet' | 'cantusetwice' | 'charge' | 'contact' | 'dance' | 'defrost'
  | 'distance' | 'failcopycat' | 'failencore' | 'failinstruct' | 'failmefirst' | 'failmimic' | 'futuremove'
  | 'gravity' | 'heal' | 'metronome' | 'minimize' | 'mirror' | 'mustpressure' | 'noassist' | 'nonsky'
  | 'noparentalbond' | 'nosketch' | 'nosleeptalk' | 'pledgecombo' | 'powder' | 'protect' | 'pulse' | 'punch'
  | 'recharge' | 'reflectable' | 'slicing' | 'snatch' | 'sound' | 'wind';

/** What a move or its secondary effect does when it hits. */
interface HitEffectFields {
  readonly boosts?: SparseBoostsTable;
  readonly status?: StatusId;
  readonly volatileStatus?: string;
  readonly sideCondition?: string;
  readonly slotCondition?: string;
  readonly pseudoWeather?: string;
  readonly terrain?: string;
  readonly weather?: string;
}

/** What a secondary effect does to its user (upstream `HitEffect`). */
export interface HitEffect extends HitEffectFields {
  readonly handlers?: HitEffectHandlers;
}

export interface SecondaryEffect extends HitEffectFields {
  readonly chance?: number;
  readonly self?: HitEffect;
  readonly handlers?: SecondaryEffectHandlers;
}

export interface Move extends HitEffectFields {
  readonly num: number;
  readonly name: string;
  readonly type: TypeName;
  readonly category: MoveCategory;
  readonly basePower: number;
  /** `true`: never misses. */
  readonly accuracy: number | true;
  readonly pp: number;
  readonly priority: number;
  readonly target: MoveTarget;
  readonly flags: Readonly<Partial<Record<MoveFlag, 1>>>;
  readonly contestType?: string;
  readonly desc?: string;
  readonly shortDesc: string;
  readonly secondary?: SecondaryEffect;
  readonly secondaries?: readonly SecondaryEffect[];
  /** What the move does to its user (upstream, a SecondaryEffect). */
  readonly self?: SecondaryEffect;
  readonly selfBoost?: { readonly boosts: SparseBoostsTable };
  readonly condition?: Condition;
  readonly critRatio?: number;
  readonly willCrit?: boolean;
  /** Fraction of damage dealt: `[1, 2]` is half. */
  readonly drain?: readonly [number, number];
  /** Fraction of the user's max HP. */
  readonly heal?: readonly [number, number];
  /** Fraction of damage dealt. */
  readonly recoil?: readonly [number, number];
  /** A fixed number of hits, or `[min, max]`. */
  readonly multihit?: number | readonly [number, number];
  readonly multiaccuracy?: boolean;
  readonly damage?: number | 'level';
  readonly ohko?: true | 'Ice';
  readonly selfdestruct?: 'always' | 'ifHit';
  readonly selfSwitch?: true | 'copyvolatile' | 'shedtail';
  readonly forceSwitch?: boolean;
  readonly breaksProtect?: boolean;
  readonly stallingMove?: boolean;
  readonly callsMove?: boolean;
  readonly hasCrashDamage?: boolean;
  readonly mindBlownRecoil?: boolean;
  readonly struggleRecoil?: boolean;
  readonly hasSheerForceBoost?: boolean;
  readonly ignoreDefensive?: boolean;
  readonly ignoreEvasion?: boolean;
  readonly ignoreImmunity?: boolean;
  readonly overrideOffensivePokemon?: 'target' | 'source';
  readonly overrideOffensiveStat?: StatIdExceptHP;
  readonly overrideDefensiveStat?: StatIdExceptHP;
  readonly noPPBoosts?: boolean;
  readonly sleepUsable?: boolean;
  readonly smartTarget?: boolean;
  readonly thawsTarget?: boolean;
  readonly tracksTarget?: boolean;
  readonly zMove?: { readonly basePower?: number; readonly effect?: string; readonly boost?: SparseBoostsTable };
  readonly maxMove?: { readonly basePower: number };
  readonly tags?: readonly string[];
  readonly handlers?: MoveHandlers;
}

// ---------------------------------------------------------- abilities

/** Showdown's `AbilityFlags` (sim/dex-abilities.ts). */
export type AbilityFlag =
  | 'breakable' | 'cantsuppress' | 'failroleplay' | 'failskillswap' | 'noentrain' | 'noreceiver' | 'notrace'
  | 'notransform';

export interface Ability {
  readonly num: number;
  readonly name: string;
  readonly rating: number;
  readonly flags: Readonly<Partial<Record<AbilityFlag, 1>>>;
  readonly desc?: string;
  readonly shortDesc: string;
  readonly suppressWeather?: boolean;
  readonly condition?: Condition;
  readonly handlers?: AbilityHandlers;
}

// -------------------------------------------------------------- items

export interface Item {
  readonly num: number;
  readonly name: string;
  readonly gen: number;
  readonly spritenum: number;
  readonly desc?: string;
  readonly shortDesc: string;
  readonly fling?: { readonly basePower: number; readonly status?: StatusId; readonly volatileStatus?: string };
  /** Base species name → Mega name: `{ Abomasnow: 'Abomasnow-Mega' }`. */
  readonly megaStone?: Readonly<Record<string, string>>;
  readonly itemUser?: readonly string[];
  readonly isBerry?: boolean;
  readonly naturalGift?: { readonly basePower: number; readonly type: TypeName };
  readonly isChoice?: boolean;
  readonly isGem?: boolean;
  readonly boosts?: SparseBoostsTable;
  /** Judgment's type with this Plate. */
  readonly onPlate?: TypeName;
  /** Techno Blast's type with this Drive. */
  readonly onDrive?: TypeName;
  /** Multi-Attack's type with this Memory. */
  readonly onMemory?: TypeName;
  readonly condition?: Condition;
  readonly handlers?: ItemHandlers;
}

// ------------------------------------------------------- other tables

export interface Learnset {
  /** Sorted move ids. */
  readonly moves: readonly string[];
}

/** 0 neutral, 1 weak (2×), 2 resists (½×), 3 immune. */
export type DamageTaken = 0 | 1 | 2 | 3;

export interface TypeChartEntry {
  /** How much damage this type takes from each attacking type. */
  readonly damageTaken: Readonly<Record<TypeName, DamageTaken>>;
}

export interface Nature {
  readonly name: string;
  readonly plus?: StatIdExceptHP;
  readonly minus?: StatIdExceptHP;
}

// ------------------------------------------------ patches, regulations

export interface PatchInfo {
  readonly id: PatchId;
  /** The game version a commit message states (`1.3.0`), or null. */
  readonly version: string | null;
  readonly commits: readonly string[];
  readonly title: string;
  /** Regulations running on the `champions` mod at the patch's last commit. */
  readonly regulations: readonly string[];
  /** Every file the patch's commits touched upstream. */
  readonly files: readonly string[];
}

export interface Manifest {
  readonly repository: string;
  readonly commit: string;
  readonly reviewedThrough: string;
  readonly tables: Readonly<Record<string, { readonly paths: readonly string[]; readonly count: number }>>;
  /** The sim files handlers.json is read from, and the commits whose declarations it merges. */
  readonly handlers: { readonly paths: readonly string[]; readonly commits: readonly string[] };
}

export interface Format {
  readonly name: string;
  readonly mod: string;
  readonly ruleset?: readonly string[];
  readonly banlist?: readonly string[];
}

export interface Whitelist {
  readonly format: Format;
  /** Sorted ids of the species, abilities, items and moves the regulation allows. */
  readonly species: readonly string[];
  readonly abilities: readonly string[];
  readonly items: readonly string[];
  readonly moves: readonly string[];
}

export interface Regulation {
  /** "M-C". */
  readonly regulation: string;
  /** Every patch the regulation belongs to. */
  readonly patches: PatchRange;
  readonly source: { readonly repository: string; readonly commit: string; readonly paths: readonly string[] };
  readonly versions: readonly Versioned<Whitelist>[];
}
