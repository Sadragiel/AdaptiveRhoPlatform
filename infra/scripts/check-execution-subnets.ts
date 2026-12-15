import { reviewedPublicSubnets } from '../lib/execution-deployment-input.js';
if (process.argv.length !== 3) throw new Error('Usage: tsx scripts/check-execution-subnets.ts subnet-id[,subnet-id]');
const ids = reviewedPublicSubnets(process.argv[2]);
console.log(`SUBNET_INPUT_VALID count=${ids.length}; AWS routing/identity checks still required`);
