import type {Context} from 'aws-lambda';
import {parseDispatcherPinsV2} from '../lib/scientific-dispatcher-host-v2.js';
import {parseControllerPinsV2} from '../lib/scientific-controller-host-v2.js';
import {makeLaunchingDispatcherV2} from '../lib/scientific-launching-dispatcher-v2.js';
export async function handler(event:unknown,context:Context){
 try{return await makeLaunchingDispatcherV2(parseDispatcherPinsV2(process.env.SCIENTIFIC_DISPATCHER_PINS),parseControllerPinsV2(process.env.SCIENTIFIC_LAUNCH_PINS))(event,context);}
 catch{throw Error('scientific launch dispatch unconfirmed; reconcile before retry');}
}
