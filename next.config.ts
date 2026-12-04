import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

if (process.env.CF_LOCAL_DEV === "true") {
  initOpenNextCloudflareForDev();
}

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingExcludes: {
    "*": [
      "./public/models/**/*",
      "./node_modules/@mediapipe/**/*",
      "./node_modules/@tensorflow/**/*",
      "./node_modules/@vladmandic/**/*",
    ],
  },
  allowedDevOrigins: [
    "*.run.app",
    "*.aistudio.google.com",
    "*.trycloudflare.com",
    "192.168.2.100",
    "192.168.137.1",
    "localhost",
    "127.0.0.1",
    "::1",
    "[::1]",
  ],
  images: {
    unoptimized: true,
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
