interface CacheOptions {
  maxEntries: number;
  freshMs: number;
  staleMs: number;
  now?: () => number;
}

type Loader<T> = (previous?: T) => Promise<T>;

// Callers must authorize each lookup and include the effective visibility
// scope and revision in the key. Values are shared and must be treated as immutable.
export class SwrCache<T> {
  private readonly entries = new Map<string, { value: T; savedAt: number }>();
  private readonly flights = new Map<string, Promise<T>>();
  private readonly now: () => number;

  constructor(private readonly options: CacheOptions) {
    this.now = options.now ?? Date.now;
  }

  get(key: string, load: Loader<T>, coldFallback?: () => T): Promise<T> {
    const { freshMs, staleMs } = this.options;
    const entry = this.entries.get(key);
    if (entry) {
      const age = this.now() - entry.savedAt;
      this.entries.delete(key);
      if (age >= 0 && age < freshMs + staleMs) {
        this.entries.set(key, entry);
        if (age >= freshMs && !this.flights.has(key)) {
          void this.start(key, load, entry.value).catch(() => {}); // Preserve the original expiry on failure.
        }
        return Promise.resolve(entry.value);
      }
    }
    const pending = this.flights.get(key) ?? this.start(key, load);
    if (!coldFallback) return pending;
    void pending.catch(() => {});
    return Promise.resolve(coldFallback());
  }

  private start(key: string, load: Loader<T>, previous?: T): Promise<T> {
    // Keep in-flight work separate so LRU eviction cannot start a duplicate.
    const pending = Promise.resolve().then(() => load(previous)).then(value => {
      this.entries.delete(key);
      this.entries.set(key, { value, savedAt: this.now() });
      if (this.entries.size > this.options.maxEntries) {
        this.entries.delete(this.entries.keys().next().value!);
      }
      return value;
    }).finally(() => this.flights.delete(key));
    this.flights.set(key, pending);
    return pending;
  }
}
