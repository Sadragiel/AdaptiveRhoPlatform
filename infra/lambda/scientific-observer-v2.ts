import type {Context} from 'aws-lambda';
import {makeScientificObserverHostV2,parseObserverHostPinsV2} from '../lib/scientific-observer-host-v2.js';

/** No event logging, implicit rates, mutable version aliases or launch authority. */
export async function handler(event:unknown,context:Context) {
 try {
  const pins=parseObserverHostPinsV2(process.env.SCIENTIFIC_OBSERVER_PINS);
  return await makeScientificObserverHostV2(pins)(event,context);
 }catch{throw Error('scientific observation unconfirmed; reconcile before retry');}
}
