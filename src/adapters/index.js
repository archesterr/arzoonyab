import { torob } from './torob.js';
import { digikala } from './digikala.js';
import { basalam } from './basalam.js';

// New site = one file exporting { id, label, search(query, signal) } and one line here.
export const adapters = [torob, digikala, basalam];
