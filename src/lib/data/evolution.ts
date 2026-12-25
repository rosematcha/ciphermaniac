import { createDataClient } from './client';

/** Never asks twice: a decklist's hand says at once that it didn't load. */
const client = createDataClient({ retryMs: [] });

/**
 * Maps `"SET::NUMBER"` to the lowercase name of the Pokémon that card evolves
 * from. Empty when the file can't be read: evolution data is optional.
 */
export async function fetchEvolutionMap(): Promise<Map<string, string>> {
  const map = await client
    .fetchJsonOptional<Record<string, string>>('/assets/data/evolves-from.json')
    .catch(() => null);
  return new Map(Object.entries(map ?? {}));
}
