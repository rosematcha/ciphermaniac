import { PREVIEW_ROW, previewDropped } from '../__utils__/playerTop.ts';

previewDropped('a preview row with a count that is not a number is dropped whole', [
  PREVIEW_ROW,
  { ...PREVIEW_ROW, playerId: '2', day2s: '1' }
]);
