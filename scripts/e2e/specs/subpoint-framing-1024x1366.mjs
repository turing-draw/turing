import { runSubpointFraming } from '../subpoint-framing.mjs';

export const name = 'subpoint-framing-1024x1366';
export const tier = 'fast';
export const timeoutMs = 120000;
export const run = h => runSubpointFraming(h, '1024x1366');
