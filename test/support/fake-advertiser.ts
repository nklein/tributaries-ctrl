// A DNS-SD publisher for tests: it records what's published and withdrawn, and
// why nothing was, and sends nothing on the network.
import type { Advertisement, Advertiser } from "../../lib/registry/advertise.ts";

/** Records what's published and withdrawn. */
export class FakeAdvertiser implements Advertiser {
  readonly published: Advertisement[] = [];
  live: Advertisement[] = [];
  /** Each reason given for not publishing. */
  readonly skips: string[] = [];
  publish(ad: Advertisement) {
    this.published.push(ad);
    this.live.push(ad);
    return { stop: async () => void (this.live = this.live.filter((a) => a !== ad)) };
  }
  skipped(reason: string) {
    this.skips.push(reason);
  }
}
