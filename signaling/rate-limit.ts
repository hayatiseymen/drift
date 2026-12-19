// Harici kütüphanesiz, bellek içi kayan pencere (sliding window) hız sınırlayıcı.

export interface RateLimitResult {
  allowed: boolean;
  retryAfterMs: number;
}

export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** İsteği sayar; limit aşıldıysa `allowed: false` döner (aşan istek sayılmaz). */
  hit(key: string): RateLimitResult {
    const current = this.now();
    const cutoff = current - this.windowMs;
    const timestamps = (this.hits.get(key) ?? []).filter((t) => t > cutoff);

    if (timestamps.length >= this.limit) {
      this.hits.set(key, timestamps);
      const oldest = timestamps[0] ?? current;
      return { allowed: false, retryAfterMs: Math.max(0, oldest + this.windowMs - current) };
    }

    timestamps.push(current);
    this.hits.set(key, timestamps);
    return { allowed: true, retryAfterMs: 0 };
  }

  /** Süresi dolmuş kayıtları temizler (bellek sızıntısını önler). */
  prune(): void {
    const cutoff = this.now() - this.windowMs;
    for (const [key, timestamps] of this.hits.entries()) {
      const last = timestamps[timestamps.length - 1];
      if (last === undefined || last <= cutoff) {
        this.hits.delete(key);
      }
    }
  }

  get trackedKeys(): number {
    return this.hits.size;
  }
}
