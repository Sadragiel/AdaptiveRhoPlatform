import type {Context} from 'aws-lambda';
import {parseDispatcherPinsV2,makeScientificDispatcherHostV2} from '../lib/scientific-dispatcher-host-v2.js';
export async function handler(event:unknown,context:Context) {
 try{return await makeScientificDispatcherHostV2(parseDispatcherPinsV2(process.env.SCIENTIFIC_DISPATCHER_PINS))(event,context);}
 catch{throw Error('scientific dispatch unconfirmed; reconcile before retry');}
}
