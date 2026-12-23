import fs from "fs";
import path from "path";
import type { NextConfig } from "next";

interface VersionFile {
  version?: string;
  buildId?: string;
}

function readVersionFile(): VersionFile {
  try {
    const file = path.join(process.cwd(), "public/version.json");
    return JSON.parse(fs.readFileSync(file, "utf8")) as VersionFile;
  } catch {
    return {};
  }
}

const versionFile = readVersionFile();
const appVersion =
  process.env.NEXT_PUBLIC_APP_VERSION || versionFile.version || "1.1.1";
const buildId =
  process.env.NEXT_PUBLIC_BUILD_ID ||
  versionFile.buildId ||
  `${appVersion}-local`;

const nextConfig: NextConfig = {
  output: "export",
  images: {
    unoptimized: true,
  },
  trailingSlash: true,
  env: {
    NEXT_PUBLIC_APP_VERSION: appVersion,
    NEXT_PUBLIC_BUILD_ID: buildId,
  },
};

export default nextConfig;
