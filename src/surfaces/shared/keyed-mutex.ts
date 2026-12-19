/**
 * ------------------
 * キー別直列実行ミューテックス
 * ------------------
 * 同じキーでは前の処理の成否にかかわらず順番に実行し、異なるキー同士は並行に走る。
 * 末尾の処理が終わればキーを忘れるため、size は実行中・待機中のキー数を表す。
 * 例外は実行した呼び出し側へそのまま返す。
 */
export class KeyedMutex {
  private readonly tails = new Map<string, Promise<unknown>>();

  async run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const result = previous.then(task, task);

    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(key, tail);
    try {
      return await result;
    } finally {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }

  get size(): number {
    return this.tails.size;
  }
}
