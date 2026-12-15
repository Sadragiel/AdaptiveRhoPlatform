import {adaptiveWorkerMain} from '../lib/adaptive-worker-entry.js';
const stop=new AbortController();
const shutdown=()=>stop.abort();process.once('SIGTERM',shutdown);process.once('SIGINT',shutdown);
adaptiveWorkerMain(process.argv.slice(2),stop.signal).then(result=>console.log(JSON.stringify(result))).catch(()=>{
  // Never emit credentials, signed headers, SDK response bodies or input data.
  console.error('ADAPTIVE_WORKER_FAILED');process.exitCode=1;
}).finally(()=>{process.removeListener('SIGTERM',shutdown);process.removeListener('SIGINT',shutdown);});
