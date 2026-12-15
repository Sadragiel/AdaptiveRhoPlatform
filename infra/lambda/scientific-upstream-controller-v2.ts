import {makeRegisteredScientificUpstreamV2} from '../lib/scientific-upstream-host-v2.js';
export const handler=makeRegisteredScientificUpstreamV2('controller',process.env.SCIENTIFIC_UPSTREAM_PROFILE??'',process.env.SCIENTIFIC_UPSTREAM_PROFILE_HASH??'');
