import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["@electric-sql/pglite", "mupdf", "sharp", "pg", "tesseract.js"],
  devIndicators: false,
};

export default nextConfig;
