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

export type Plant = {
  readonly name: string;
  /** The rule (the propTest title) that must fail with the bug in. */
  readonly rule: string;
  readonly test: string;
  /** The file patched, from the repository root, with forward slashes. */
  readonly file: string;
  readonly find: string;
  readonly replace: string;
};

const PROPS = "packages/solid/src/props.ts";
const CALL_SITE = "tools/tear/props/call-site.prop.test.ts";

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
];

export function plantNamed(name: string): Plant {
  const plant = PLANTS.find((candidate) => candidate.name === name);

  if (plant === undefined) throw new Error(`SCX_PLANT_BUG=${name}: no such plant; they are ${PLANTS.map((candidate) => candidate.name).join(", ")}`);

  return plant;
}
