import type {Context} from 'aws-lambda';
import {makeScientificControllerHostV2,parseControllerPinsV2} from '../lib/scientific-controller-host-v2.js';
export async function handler(event:unknown,context:Context){
 try{return await makeScientificControllerHostV2(parseControllerPinsV2(process.env.SCIENTIFIC_CONTROLLER_PINS))(event,context);}
 catch{throw Error('scientific controller unconfirmed; reconcile before retry');}
}
