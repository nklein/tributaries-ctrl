import { hostname } from "node:os";

/** The DNS-SD service type control planes advertise, and apps browse for. */
export const SERVICE_TYPE = "_tributaries._tcp";
/** The protocol a registry speaks, always in its TXT record as `proto`. */
export const PROTO = "tributaries.v1";

/** How a registry announces itself on the local network. */
export interface RegistryOptions {
  /** Publish a DNS-SD service while running. Default true; a registry listening
   * only on loopback, such as "localhost:5700", never does, since nothing else
   * could reach it. */
  advertise?: boolean;
  /** The service instance name. Default: this computer's host name. */
  name?: string;
  /** Free text for the TXT record's `description`, such as "Joyful Math, Northern Commons". */
  description?: string;
  /** More TXT key/value pairs. `proto` is always `tributaries.v1`. */
  txt?: Record<string, string>;
}

/** What gets published: a service instance name, a port, and a TXT record. */
export interface Advertisement {
  name: string;
  port: number;
  txt: Record<string, string>;
}

/** Something published, which `stop()` withdraws. */
export interface Published {
  stop(): Promise<void>;
}

/** @internal Publishes advertisements. Tests use a fake, so they need no multicast. */
export interface Advertiser {
  publish(ad: Advertisement): Published;
  /** Says why nothing is published, for a registry that could have been. */
  skipped(reason: string): void;
}

/** This computer's host name, without ".local". */
export function defaultServiceName(): string {
  return hostname().replace(/\.local\.?$/, "");
}

/** The TXT record for these options: their pairs, the description, and `proto`. */
export function txtRecord(options: RegistryOptions): Record<string, string> {
  return {
    ...options.txt,
    ...(options.description ? { description: options.description } : {}),
    proto: PROTO,
  };
}

/** True for an address only this computer can reach, such as "localhost:5700". */
export function isLoopbackOnly(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  return h === "localhost" || h === "::1" || h.startsWith("127.");
}

/**
 * @internal Keeps an advertisement up while a registry runs: `started` publishes
 * it, if wanted and not already up, and `stopped` withdraws it.
 */
export class Advertising {
  readonly #options: RegistryOptions;
  readonly #advertiser: () => Advertiser;
  #published: Published | undefined;
  #current: Advertisement | undefined;
  #saidWhy = false;

  constructor(options: RegistryOptions, advertiser: () => Advertiser) {
    this.#options = options;
    this.#advertiser = advertiser;
  }

  /** What's published now, if anything. */
  get current(): Advertisement | undefined {
    return this.#current;
  }

  /** The registry is listening on `host`, at `port`. */
  started(host: string, port: number): void {
    if (this.#published || this.#options.advertise === false) return;
    if (isLoopbackOnly(host)) {
      // Once per registry: pausing and starting again needn't say it twice.
      if (!this.#saidWhy)
        this.#advertiser().skipped(
          `Not advertising on the network: listening on ${host} only, so other devices can't reach this ` +
            `registry. Use ":${port}" to listen on every interface and be found by tributaries-app.`,
        );
      this.#saidWhy = true;
      return;
    }
    const ad = { name: this.#options.name ?? defaultServiceName(), port, txt: txtRecord(this.#options) };
    this.#published = this.#advertiser().publish(ad);
    this.#current = ad;
  }

  /** The registry has stopped listening, or is about to. */
  async stopped(): Promise<void> {
    const published = this.#published;
    this.#published = undefined;
    this.#current = undefined;
    await published?.stop();
  }
}

/**
 * Publishes with the operating system's own tool, run as a child process for as
 * long as the advertisement is up: `dns-sd -R` on macOS, `avahi-publish-service`
 * on Linux. (bonjour-service, in JavaScript, can't send multicast from Bun: every
 * send fails with EHOSTUNREACH.) Elsewhere, or if the tool is missing, it warns
 * and publishes nothing.
 */
export function systemAdvertiser(): Advertiser {
  return {
    skipped(reason: string): void {
      console.warn(reason);
    },
    publish(ad: Advertisement): Published {
      const pairs = Object.entries(ad.txt).map(([k, v]) => `${k}=${v}`);
      const command =
        process.platform === "darwin"
          ? ["dns-sd", "-R", ad.name, SERVICE_TYPE, "local.", String(ad.port), ...pairs]
          : process.platform === "linux"
            ? ["avahi-publish-service", ad.name, SERVICE_TYPE, String(ad.port), ...pairs]
            : undefined;
      if (!command) {
        console.warn(`Not advertising on the network: there's no DNS-SD publisher for ${process.platform} here.`);
        return { stop: async () => {} };
      }
      let child: ReturnType<typeof Bun.spawn>;
      try {
        child = Bun.spawn(command, { stdout: "ignore", stderr: "pipe" });
      } catch (e) {
        console.warn(`Not advertising on the network: couldn't run ${command[0]} (${(e as Error).message}).`);
        return { stop: async () => {} };
      }
      let stopping = false;
      void child.exited.then(async (code) => {
        if (stopping) return;
        const why = (await new Response(child.stderr as ReadableStream).text()).trim();
        console.warn(`Stopped advertising on the network: ${command[0]} exited with code ${code}. ${why}`.trim());
      });
      return {
        async stop() {
          stopping = true;
          child.kill();
          await child.exited;
        },
      };
    },
  };
}
