/**
 * その場で音素材を生成するローカルサーバー（tools/dream_server.py）への窓口。
 * サーバーは任意。見つからなければ、用意済みのテイクだけで遊べる。
 */
export class DreamClient {
  available = false;
  busy = false;

  constructor(private readonly base = "http://127.0.0.1:8765") {}

  /** サーバーが動いていて、生成の準備ができているかを確かめる。 */
  async probe(): Promise<boolean> {
    try {
      const res = await fetch(`${this.base}/health`, { signal: AbortSignal.timeout(1500) });
      const body = (await res.json()) as { ok: boolean; ready: boolean };
      this.available = res.ok && body.ok && body.ready;
    } catch {
      this.available = false;
    }
    return this.available;
  }

  /** 新しいテイクを 1 本生成してもらい、その URL を返す。できなければ null。 */
  async dream(world: string, role: string): Promise<string | null> {
    if (!this.available || this.busy) return null;
    this.busy = true;
    try {
      const res = await fetch(`${this.base}/dream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ world, role }),
        signal: AbortSignal.timeout(180000),
      });
      if (!res.ok) return null;
      const body = (await res.json()) as { url?: string };
      return body.url ?? null;
    } catch {
      this.available = false;
      return null;
    } finally {
      this.busy = false;
    }
  }
}
