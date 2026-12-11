// Renders the typed @solana/kit client from the committed Anchor IDL. Usage: pnpm run generate
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  accountValueNode,
  addPdasVisitor,
  argumentValueNode,
  bytesTypeNode,
  constantPdaSeedNodeFromString,
  createFromRoot,
  fixedSizeTypeNode,
  pdaSeedValueNode,
  pdaValueNode,
  publicKeyTypeNode,
  setInstructionAccountDefaultValuesVisitor,
  variablePdaSeedNode,
} from 'codama';
import { rootNodeFromAnchor } from '@codama/nodes-from-anchor';
import { renderVisitor } from '@codama/renderers-js';
import * as babel from 'prettier/plugins/babel';
import * as estree from 'prettier/plugins/estree';
import * as typescript from 'prettier/plugins/typescript';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));

const idl = JSON.parse(readFileSync(here('../idl/kalea_escrow.json'), 'utf8'));
const codama = createFromRoot(rootNodeFromAnchor(idl));

// The order PDA is seeded with an instruction argument (`external_ref`), which the Anchor importer
// does not turn into a PDA. Declare it with the program's seeds (`ORDER_SEED`, depositor,
// external_ref) so clients get `findOrderPda` and `lock` derives the order account by itself.
codama.update(
  addPdasVisitor({
    kaleaEscrow: [
      {
        name: 'order',
        seeds: [
          constantPdaSeedNodeFromString('utf8', 'order'),
          variablePdaSeedNode('depositor', publicKeyTypeNode()),
          variablePdaSeedNode('externalRef', fixedSizeTypeNode(bytesTypeNode(), 32)),
        ],
      },
    ],
  }),
);
codama.update(
  setInstructionAccountDefaultValuesVisitor([
    {
      account: 'order',
      instruction: 'lock',
      defaultValue: pdaValueNode('order', [
        pdaSeedValueNode('depositor', accountValueNode('depositor')),
        // `argumentValueNode('externalRef')` relies on the Anchor importer flattening
        // `p: LockParams` into top-level arguments. If a Codama upgrade stops doing that,
        // `lock` no longer finds `externalRef`: check the order address after upgrading.
        pdaSeedValueNode('externalRef', argumentValueNode('externalRef')),
      ]),
    },
  ]),
);

// The renderer formats with the repo's .prettierrc, so `pnpm format:check` passes on the output.
// That config lists the Astro plugin, which the standalone formatter cannot load: swap in the
// plugins it needs for TypeScript.
const prettierOptions = { plugins: [babel, estree, typescript] };

await codama.accept(
  renderVisitor(here('.'), {
    generatedFolder: 'src/generated',
    // Runs under Node's type stripping without a build step.
    erasableSyntax: true,
    importExtension: 'ts',
    kitImportStrategy: 'rootOnly',
    syncPackageJson: false,
    prettierOptions,
  }),
);
