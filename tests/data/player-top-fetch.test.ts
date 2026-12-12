import { PREVIEW_ROW, previewDropped } from '../__utils__/playerTop.ts';

previewDropped('a preview row whose ID no link can encode is dropped whole', [
  PREVIEW_ROW,
  { ...PREVIEW_ROW, playerId: '\ud800' }
]);
