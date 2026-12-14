import sodiumModule from 'libsodium-wrappers-sumo';
import type { Sodium } from '../sps2.js';

/** libsodium, loaded, as an app hands it to the package. */
export async function sodium(): Promise<typeof sodiumModule & Sodium> { await sodiumModule.ready; return sodiumModule; }
