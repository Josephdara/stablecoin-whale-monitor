import { readFileSync } from "node:fs";

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "export",
  trailingSlash: true,
  env: {
    TOKENS: readFileSync(new URL("../src/tokens.json", import.meta.url), "utf8"),
    WATCHED_WALLETS: readFileSync(new URL("../src/watched-wallets.json", import.meta.url), "utf8"),
  },
  turbopack: {
    root: process.cwd(),
  },
};

export default nextConfig;
