#!/usr/bin/env node
import fs from "fs";
import path from "path";
import { execSync } from "child_process";

const ROOT = process.cwd();

function fail(message) {
  console.error(`[version] ${message}`);
  process.exit(1);
}

const pkgPath = path.join(ROOT, "package.json");
const brandPath = path.join(ROOT, "src/config/brand.ts");

if (!fs.existsSync(pkgPath)) fail("package.json not found");
if (!fs.existsSync(brandPath)) fail("src/config/brand.ts not found");

const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
const brandSource = fs.readFileSync(brandPath, "utf8");
const brandVersion = brandSource.match(
  /APP_VERSION\s*=\s*["']([^"']+)["']/
)?.[1];

if (!pkg.version) fail("package.json is missing a version");
if (!brandVersion) fail("Could not read APP_VERSION from src/config/brand.ts");
if (pkg.version !== brandVersion) {
  fail(
    `Version mismatch: package.json is ${pkg.version} but src/config/brand.ts is ${brandVersion}. Bump both together.`
  );
}

function resolveCommit() {
  const fromEnv =
    process.env.GITHUB_SHA ||
    process.env.CF_PAGES_COMMIT_SHA ||
    process.env.VERCEL_GIT_COMMIT_SHA ||
    process.env.COMMIT_SHA;
  if (fromEnv && /^[0-9a-f]{7,40}$/i.test(fromEnv.trim())) {
    return fromEnv.trim();
  }
  try {
    return execSync("git rev-parse HEAD", {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  } catch {
    return "";
  }
}

const fullCommit = resolveCommit();
const shortCommit = fullCommit ? fullCommit.slice(0, 12) : "local";
const builtAt = new Date().toISOString();
const buildId = `${pkg.version}-${shortCommit}`;

const info = {
  version: pkg.version,
  buildId,
  commit: shortCommit,
  builtAt,
};

const publicDir = path.join(ROOT, "public");
fs.mkdirSync(publicDir, { recursive: true });
fs.writeFileSync(
  path.join(publicDir, "version.json"),
  `${JSON.stringify(info, null, 2)}\n`,
  "utf8"
);

console.log(`[version] Generated version.json -> ${buildId} (${builtAt})`);
