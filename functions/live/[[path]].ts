/** GET /live/*: the app. An event is named in the app, so its HTML says only that this is a live page. */

import { unnamedPage } from '../../shared/pageMeta.js';
import { type PageContext, servePage } from '../lib/page.js';

export const onRequest = (context: PageContext<never>): Promise<Response> =>
  servePage(context, unnamedPage('Live'), Promise.resolve(null));
