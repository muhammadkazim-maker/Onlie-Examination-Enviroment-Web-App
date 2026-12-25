"use client";

import { useEffect } from "react";
import { attemptAutoHttpsUpgrade } from "@/lib/utils/https-upgrade";

/**
 * Performs a one-time client-side HTTP -> HTTPS upgrade on real domains.
 * Renders nothing and never loops or runs on localhost/private LAN hosts.
 */
export function AutoHttpsUpgrade() {
  useEffect(() => {
    attemptAutoHttpsUpgrade();
  }, []);

  return null;
}
