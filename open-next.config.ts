import { defineCloudflareConfig } from "@opennextjs/cloudflare";

const openNextConfig = {
  ...defineCloudflareConfig({
    incrementalCache: "dummy",
    tagCache: "dummy",
    queue: "dummy",
    cachePurge: "dummy",
    enableCacheInterception: false,
    routePreloadingBehavior: "none",
  }),
  buildCommand: "npm run build:next",
};

export default openNextConfig;
