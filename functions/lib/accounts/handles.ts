// Copied from ciphermaniac-events functions/lib/accounts/handles.ts at 4daa14fc613b4da5117d1b59a2d4638c743e79bf; only the refusals the age check answers.

import { msg } from '../../../shared/i18n.js';

type RenameRefusal = 'taken' | 'limit';

/** What a refused rename answers, by why. */
export const RENAME_REFUSED = {
  taken: { error: msg('That username is taken'), status: 409 },
  limit: { error: msg('You can change your username three times a day'), status: 429 }
} as const satisfies Record<RenameRefusal, { error: string; status: number }>;
