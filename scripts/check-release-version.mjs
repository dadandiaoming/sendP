import { readFileSync } from "node:fs";
if (
  process.env.REQUIRE_RELEASE_TAG === "1" &&
  process.env.GITHUB_REF_TYPE !== "tag"
)
  throw new Error("Select a version tag when starting a release");
const version = JSON.parse(readFileSync("package.json")).version;
const config = JSON.parse(readFileSync("src-tauri/tauri.conf.json"));
const cargo = readFileSync("src-tauri/Cargo.toml", "utf8").match(
  /^version\s*=\s*"([^"]+)"/m,
)?.[1];
if (version !== config.version || version !== cargo)
  throw new Error(
    "package.json, tauri.conf.json and Cargo.toml versions must match",
  );
if (
  process.env.GITHUB_REF_TYPE === "tag" &&
  process.env.GITHUB_REF_NAME !== `v${version}`
)
  throw new Error("Release tag must match package version");
console.log(`Release version: ${version}`);
