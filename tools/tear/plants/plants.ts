/**
 * Planted bugs for the TypeScript side (D-63 Q2; the C++ ones come with the first C++ rule, as SCX_PLANTED_BUGS). A plant is a
 * source patch that tools/tear/plants/preload.ts applies to one file as Bun loads it, when SCX_PLANT_BUG names it. The shipped
 * code has no hook for it and nothing on disk changes. Each plant names the rule that must fail, and the test file that holds it.
 *
 * Ways a plant can fail to prove anything, each caught by `bun run test:tear:plant`:
 *  1. The patch does not apply (the code moved): the preload throws and the run reports it.
 *  2. The rule does not fail with the bug: the script fails.
 *  3. A test has no plant: the script fails and names it.
 */

export type PlantBase = {
  readonly name: string;
  /** The rule (the propTest title) that must fail with the bug in. */
  readonly rule: string;
  readonly test: string;
};

/** A source patch, applied as Bun loads the file (the test process) and as it bundles the generated app. */
export type SourcePlant = PlantBase & {
  /** The file patched, from the repository root, with forward slashes. */
  readonly file: string;
  readonly find: string;
  readonly replace: string;
};

/** A bug compiled into the debug and asan builds of scx-app (SCX_PLANTED_BUGS); the plant run sets SCX_PLANT_BUG for the child. */
export type NativePlant = PlantBase & { readonly native: true };

export type Plant = SourcePlant | NativePlant;

export function isNative(plant: Plant): plant is NativePlant {
  return "native" in plant;
}

const PROPS = "packages/solid/src/props.ts";
const CALL_SITE = "tools/tear/props/call-site.prop.test.ts";

const MOUNT = "tools/tear/props/mount.prop.test.ts";

export const PLANTS: readonly Plant[] = [
  {
    name: "explicit-max-ignored",
    rule: "invalid-stops-at-call-site",
    test: CALL_SITE,
    file: PROPS,
    find: "if (number > max) throw",
    replace: "if (info.max === null && number > max) throw",
  },
  {
    name: "min-bound-exclusive",
    rule: "valid-writes-apply",
    test: CALL_SITE,
    file: PROPS,
    find: "if (number < min) throw",
    replace: "if (number <= min) throw",
  },
  {
    name: "mount-min-exclusive",
    rule: "valid-never-fails",
    test: MOUNT,
    file: PROPS,
    find: "if (number < min) throw",
    replace: "if (number <= min) throw",
  },
  {
    name: "second-run-differs",
    rule: "replays-exactly",
    test: MOUNT,
    file: PROPS,
    find: "return f32Bits(numberOf(info, value));",
    replace: "return f32Bits(numberOf(info, value) + ((globalThis.__plantCalls = (globalThis.__plantCalls ?? 0) + 1) % 2));",
  },
  { name: "layout-negative-text-height", rule: "layout-sane", test: MOUNT, native: true },
  { name: "dump-text-width", rule: "backends-agree", test: MOUNT, native: true },
];

/** The source with the plant's patch applied if `path` is the plant's file; a patch that matches no text, or several places, throws. */
export function applyPlant(plant: SourcePlant, path: string, source: string): string {
  if (!path.replaceAll("\\", "/").endsWith(plant.file)) return source;
  const places = source.split(plant.find).length - 1;

  if (places !== 1) throw new Error(`plant ${plant.name}: "${plant.find}" is in ${plant.file} ${places} times, not once`);

  return source.replace(plant.find, () => plant.replace);
}

export function plantNamed(name: string): Plant {
  const plant = PLANTS.find((candidate) => candidate.name === name);

  if (plant === undefined) throw new Error(`SCX_PLANT_BUG=${name}: no such plant; they are ${PLANTS.map((candidate) => candidate.name).join(", ")}`);

  return plant;
}

/** The source plant a run names, or undefined when it names a native one or none. */
export function sourcePlantOf(name: string | undefined): SourcePlant | undefined {
  if (name === undefined || name === "") return undefined;
  const plant = plantNamed(name);

  return isNative(plant) ? undefined : plant;
}
