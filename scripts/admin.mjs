// npm run admin -- make <username>   gives an account the review page
// npm run admin -- drop <username>   takes it away
import { run } from '../lib/db.mjs';
const [what, name] = process.argv.slice(2);
if (!['make', 'drop'].includes(what) || !name) { console.log('Use: npm run admin -- make <username>'); process.exit(1); }
const n = run('UPDATE users SET is_admin=? WHERE username=?', what === 'make' ? 1 : 0, name).changes;
console.log(n ? `${name} is ${what === 'make' ? 'now' : 'no longer'} an admin.` : `No account is called ${name}.`);
process.exit(n ? 0 : 1);
