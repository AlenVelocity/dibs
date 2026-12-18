import type { VisionService } from './models.ts';
import { VisionServiceError, type VisionProvider, type VisionRequest, type VisionResponse } from './provider.ts';

/** One service in the order to try: which it is, the model it will use, and how to get its provider. */
export interface ChainLink {
  service: VisionService;
  model: string;
  open: () => Promise<VisionProvider>;
}

export interface ChainOptions {
  /** The services to try, first choice first. Asked again for every photo, so a changed order or a new key takes effect at once. */
  links: () => ChainLink[];
  now?: () => number;
  /** How long a service that could not be used is passed over before it is given another go. */
  restMs?: number;
  /** Told each time a service answers (no error) or cannot be used. */
  onResult?: (link: ChainLink, error: VisionServiceError | null) => void;
}

/** No service has a key, so there was nothing to ask. */
export class NoServiceError extends Error {}

/** Every service was tried and none gave a verdict. `first` is what went wrong with the first choice. */
export class AllFailedError extends Error {
  readonly first: { link: ChainLink; error: unknown };
  readonly tried: number;

  constructor(first: { link: ChainLink; error: unknown }, tried: number) {
    super('No service gave a verdict.');
    this.first = first;
    this.tried = tried;
  }
}

/**
 * Asks the first service, and the next one if that fails, and so on.
 *
 * A service that could not be used at all (bad key, out of credit, no answer)
 * is passed over for a couple of minutes while another is available. Without
 * that, every photo would wait out the first service's timeout before the
 * backup saw it, and a sale is a race.
 */
export class ChainVisionProvider implements VisionProvider {
  private readonly options: ChainOptions;
  private readonly resting = new Map<VisionService, number>();

  constructor(options: ChainOptions) {
    this.options = options;
  }

  get id(): string {
    return (
      this.options
        .links()
        .map((link) => `${link.service}:${link.model}`)
        .join('>') || 'none'
    );
  }

  /** Forgets which services were being passed over, for when a key or a model has changed. */
  reset(): void {
    this.resting.clear();
  }

  async classify(request: VisionRequest): Promise<VisionResponse> {
    const links = this.options.links();
    if (links.length === 0) throw new NoServiceError('No service has a key.');
    const now = (this.options.now ?? Date.now)();
    const isResting = (link: ChainLink) => (this.resting.get(link.service) ?? 0) > now;
    // Resting services go to the back: still better than giving up if the others fail too.
    const order = [...links.filter((link) => !isResting(link)), ...links.filter(isResting)];

    let first: { link: ChainLink; error: unknown } | null = null;
    for (const link of order) {
      try {
        const response = await (await link.open()).classify(request);
        this.resting.delete(link.service);
        this.options.onResult?.(link, null);
        return response;
      } catch (error) {
        first ??= { link, error };
        // A problem with this one photo says nothing about the service, so it is not rested for it.
        if (error instanceof VisionServiceError) {
          this.resting.set(link.service, now + (this.options.restMs ?? 120_000));
          this.options.onResult?.(link, error);
        }
      }
    }
    throw new AllFailedError(first!, order.length);
  }
}
