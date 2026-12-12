/**
 * An in-memory `REPORTS` bucket over a plain record, as the player aggregator
 * and snapshot builders read it.
 * @param store - Key to stored text; put and delete write through to it
 * @param throwOn - Keys whose `get` throws, simulating a transport failure
 */
export function makeEnv(store: Record<string, string>, throwOn: ReadonlySet<string> = new Set()) {
  const bucket = store; // local alias so put/delete don't reassign the param
  return {
    REPORTS: {
      async get(key: string) {
        if (throwOn.has(key)) {
          throw new Error(`simulated transport failure for ${key}`);
        }
        if (!(key in bucket)) {
          return null;
        }
        const value = bucket[key];
        return { text: async () => value };
      },
      async put(key: string, data: string | ArrayBuffer | ArrayBufferView) {
        bucket[key] = typeof data === 'string' ? data : Buffer.from(data as ArrayBuffer).toString('utf-8');
      },
      async delete(key: string) {
        delete bucket[key];
      }
    }
  };
}
