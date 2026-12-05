// Prints the project version (default) or bumps the patch number in every version file (--write).
// Fails when the version files disagree. Used by the version-bump and release workflows.
import fs from "node:fs";

const PY_INIT = fs.existsSync("src")
  ? fs
      .readdirSync("src")
      .map((d) => `src/${d}/__init__.py`)
      .filter((f) => fs.existsSync(f))
  : [];
const FILES = ["package.json", "pyproject.toml", ".claude-plugin/plugin.json", ".claude-plugin/marketplace.json"]
  .filter((f) => fs.existsSync(f))
  .concat(PY_INIT);

const reFor = (f) =>
  f.endsWith(".toml")
    ? /^(version\s*=\s*")(\d+\.\d+\.\d+)(")/m
    : f.endsWith(".py")
      ? /^(__version__\s*=\s*")(\d+\.\d+\.\d+)(")/m
      : /("version"\s*:\s*")(\d+\.\d+\.\d+)(")/;

const found = FILES.flatMap((f) => {
  const m = reFor(f).exec(fs.readFileSync(f, "utf8"));
  return m ? [[f, m[2]]] : [];
});
if (!found.length) {
  console.error("no version found");
  process.exit(1);
}
const versions = new Set(found.map(([, v]) => v));
if (versions.size !== 1) {
  console.error("version mismatch: " + found.map(([f, v]) => `${f}=${v}`).join(", "));
  process.exit(2);
}
const current = [...versions][0];
if (process.argv.includes("--write")) {
  const [a, b, c] = current.split(".").map(Number);
  const next = `${a}.${b}.${c + 1}`;
  for (const [f] of found) {
    const s = fs.readFileSync(f, "utf8");
    fs.writeFileSync(f, s.replace(reFor(f), (_m, p1, _v, p3) => p1 + next + p3));
  }
  console.log(next);
} else {
  console.log(current);
}
