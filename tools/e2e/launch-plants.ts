/**
 * `bun run test:e2e:launch:plants`: each planted bug of the launcher's services must make its row fail, and for the reason the row is
 * there for. The output of each is kept in artifacts/e2e/launch-services/plants/. With names it runs only those.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const FOLDER = join("artifacts", "e2e", "launch-services", "plants");

const PLANTS = [
  { name: "launch-opens-any-id", file: "launch-apps", row: "[open-unknown-id] an id from the stored list", says: String.raw`^-\s+"not_found"` },
  { name: "launch-keeps-cancelled-list", file: "launch-apps", row: "[apps-cancelled-list]", says: `^Received: "not_found"` },
  { name: "launch-list-ignores-cancel", file: "launch-apps", row: "[open-before-list]", says: "^Expected: < 50" },
  { name: "launch-write-in-place", file: "launch-storage", row: "[storage-atomic]", says: "^error: not one whole text" },
] as const;

const escaped = (text: string): string => text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
const wanted = process.argv.slice(2);
let survived = 0;

mkdirSync(FOLDER, { recursive: true });

for (const plant of PLANTS.filter((each) => wanted.length === 0 || wanted.includes(each.name))) {
  const run = Bun.spawnSync([process.execPath, "test", `./tools/e2e/${plant.file}.test.ts`, "-t", escaped(plant.row)], { env: { ...process.env, SCX_PLANT_BUG: plant.name } });
  const output = `${run.stdout.toString()}${run.stderr.toString()}`;
  const failed = output.split("\n").some((line) => line.startsWith("(fail)") && line.includes(plant.row));
  const caught = run.exitCode !== 0 && failed && new RegExp(plant.says, "mu").test(Bun.stripANSI(output));

  writeFileSync(join(FOLDER, `${plant.name}.txt`), output);
  console.log(`${caught ? "caught  " : "SURVIVED"} ${plant.name} by ${plant.row}`);

  if (!caught) {
    survived += 1;
    console.log(output.slice(-4000));
  }
}

process.exitCode = survived === 0 ? 0 : 1;
