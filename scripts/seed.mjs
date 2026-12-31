// npm run seed            adds the sample games
// npm run seed -- remove  deletes them again, with their account
import { close } from '../lib/db.mjs';
import { addSamples, removeSamples } from '../lib/samples.mjs';
import { storage } from '../lib/storage.mjs';

if (process.argv[2] === 'remove') { await removeSamples(); console.log('Sample games removed.'); }
else { await storage.setup(); console.log(await addSamples() ? 'Sample games added.' : 'The sample games are already there.'); }
await close();
