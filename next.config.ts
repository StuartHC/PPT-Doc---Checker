import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["@electric-sql/pglite", "mupdf", "sharp", "pg"],
  devIndicators: false,
};

export default nextConfig;
