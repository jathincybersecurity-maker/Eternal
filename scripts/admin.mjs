// npm run admin -- make <username>   gives an account the review page
// npm run admin -- drop <username>   takes it away
import { run, close } from '../lib/db.mjs';
const [what, name] = process.argv.slice(2);
if (!['make', 'drop'].includes(what) || !name) { console.log('Use: npm run admin -- make <username>'); process.exit(1); }
const n = (await run('UPDATE users SET is_admin=? WHERE lower(username)=lower(?)', what === 'make' ? 1 : 0, name)).changes;
console.log(n ? `${name} is ${what === 'make' ? 'now' : 'no longer'} an admin.` : `No account is called ${name}.`);
await close(); process.exit(n ? 0 : 1);
