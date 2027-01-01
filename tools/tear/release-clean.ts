/**
 * `bun tools/tear/release-clean.ts <bin directory>`: no executable of a release build holds the name or the replacement text of a
 * planted bug of the reference rule or of the tree rule (rows R87 and R118 of tools/ref/README.md), or the name of one of the service
 * bridge (row S10 of tools/tear/README.md). The names and texts are read from the sources that plant them.
 * The text a shader plant looks for must be found, which shows that the search reads the executables that hold the shaders.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";

const NAMES = readFileSync(join("engine", "core", "include", "scx", "core", "planted.h"), "utf8");
const SHADERS = readFileSync(join("engine", "gpu", "src", "shaders.cc"), "utf8");

const PLANT = /"((?:paint|shader|pipeline|readback|upload|service|launch)-[a-z0-9-]+)"/gu;

function captured(source: string, pattern: RegExp): readonly string[] {
  return [...source.matchAll(pattern)].flatMap((match) => (match[1] === undefined || match[1] === "" ? [] : [match[1]]));
}

/** The table of shader plants alone: the honest WGSL above it has no `.find` or `.replace`. */
const TABLE = /kShaderPlants = [\s\S]*?\n\}\);/u.exec(SHADERS)?.[0] ?? "";

const names = captured(NAMES, PLANT);
const replacements = captured(TABLE, /\.replace = "([^"]*)"/gu);

/** The guard's two texts are not in the honest shader once each, so they prove nothing about where the search reads. */
const found = captured(TABLE, /\.find = "([^"]*)"/gu).filter((text) => !text.startsWith("a text that"));

function executables(directory: string): readonly string[] {
  return readdirSync(directory)
    .map((name) => join(directory, name))
    .filter((path) => statSync(path).isFile() && (extname(path) === ".exe" || extname(path) === ".dll" || extname(path) === ""));
}

function fail(message: string): never {
  console.error(`release-clean: ${message}`);
  process.exit(1);
}

const directory = Bun.argv[2];

if (directory === undefined) fail("usage: bun tools/tear/release-clean.ts <bin directory>");

if (names.length < 27 || !names.includes("service-empty-unlocked") || replacements.length < 7 || found.length < 8) fail(`read ${names.length} names, ${replacements.length} replacements and ${found.length} texts from the sources`);

const files = executables(directory).map((path) => ({ path, bytes: readFileSync(path) }));

if (files.length === 0) fail(`${directory} holds no executable`);

for (const text of found) {
  if (!files.some((file) => file.bytes.includes(text))) fail(`no executable of ${directory} holds "${text}", so the search does not see the shaders`);
}

const planted = [...names, ...replacements];
const held = files.flatMap(({ path, bytes }) => planted.flatMap((text) => (bytes.includes(text) ? [`${path} holds "${text}"`] : [])));

if (held.length > 0) fail(`planted bugs in a release build:\n${held.join("\n")}`);

console.log(`release-clean: ${files.length} executables of ${directory} hold none of ${names.length} plant names and ${replacements.length} replacement texts`);
