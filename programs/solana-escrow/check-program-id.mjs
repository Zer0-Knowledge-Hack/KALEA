// Fails when the program ID drifted away from the deployed one. Runs after `anchor idl build`, which
// rewrites declare_id! and Anchor.toml if it ever runs `keys sync` (see Anchor.toml).
import { readFileSync } from 'node:fs';

const DEPLOYED = 'EENC3ZjZmVkcCFAXPAaiByTsW5bTeeq1MtTji6E85Zvu';
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

const found = {
  'src/lib.rs declare_id!': read('./src/lib.rs').match(/declare_id!\("(\w+)"\)/)?.[1],
  'idl/kalea_escrow.json address': JSON.parse(read('./idl/kalea_escrow.json')).address,
  ...Object.fromEntries(
    [...read('./Anchor.toml').matchAll(/\[programs\.(\w+)\]\s*\nkalea_escrow = "(\w+)"/g)].map(
      ([, cluster, id]) => [`Anchor.toml [programs.${cluster}]`, id],
    ),
  ),
};

const wrong = Object.entries(found).filter(([, id]) => id !== DEPLOYED);
if (!found['Anchor.toml [programs.localnet]'])
  wrong.push(['Anchor.toml [programs.localnet]', 'missing']);
if (wrong.length) {
  console.error(`Program ID is not the deployed one (${DEPLOYED}):`);
  for (const [where, id] of wrong) console.error(`  ${where}: ${id}`);
  console.error(
    'Anchor probably ran `keys sync`. Restore with `git checkout -- src/lib.rs Anchor.toml idl` and delete the keypair it generated in target/deploy/.',
  );
  process.exit(1);
}
console.log(`Program ID OK: ${DEPLOYED}`);
