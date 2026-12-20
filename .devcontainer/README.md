# Solana toolchain in Docker

Anchor 1.2.x and the Agave CLI support Linux and macOS only. To keep everyone on the versions that built the deployed escrow, and to avoid native Windows installs, the Solana toolchain runs in a container defined by the [`Dockerfile`](Dockerfile) in this folder.

| Tool | Version | Why this version |
| --- | --- | --- |
| Solana CLI (Agave) | 4.4.2 | Built the program deployed on devnet ([`deployments/devnet.md`](../contracts/solana/escrow/deployments/devnet.md)) |
| Rust | 1.98.1 | Host toolchain for Cargo and the LiteSVM tests (they need 1.97.1 or newer) |
| Anchor CLI | 1.2.2 | Only for `anchor idl build`; the program is built with `cargo build-sbf` |
| Node.js / pnpm | 24 / pinned in `package.json` | Devnet scripts and the generated client |

The only requirement on the host is Docker Desktop (Windows or macOS) or Docker Engine (Linux).

The image is `linux/amd64` only, because Agave and Anchor publish no arm64 Linux builds. On Apple Silicon it runs under emulation, which has not been tested.

The `solana` service runs with `seccomp:unconfined` so that `solana-test-validator` can use `io_uring`. This weakens the container sandbox: use it only for local development. The validator ports are published on `127.0.0.1` only.

## Option A: VS Code or Cursor

Open the repository and run **Dev Containers: Reopen in Container**. The editor attaches to the `solana` service in [`compose.yaml`](../compose.yaml), with the repository mounted at `/workspace`.

## Option B: terminal only

Run these from the repository root:

```sh
docker compose build solana                 # first time only, takes a few minutes
docker compose run --rm solana bash         # interactive shell with every tool
```

Inside the container:

```sh
cd contracts/solana/escrow
cargo build-sbf                             # compiles the program to target/deploy/kalea_escrow.so
sha256sum target/deploy/kalea_escrow.so     # compare with the hash in README.md
```

On Git Bash for Windows, prefix `docker compose run` with `MSYS_NO_PATHCONV=1` so Git Bash does not rewrite container paths.

## Persistent volumes

Named volumes keep build output, caches and keys between runs:

| Volume | Path in container | Holds |
| --- | --- | --- |
| `escrow-target` | `/workspace/contracts/solana/escrow/target` | Program build output, including `target/deploy/` |
| `escrow-tests-target` | `/workspace/contracts/solana/escrow/tests-litesvm/target` | LiteSVM test build output |
| `cargo-registry` | `~/.cargo/registry` | Downloaded crates |
| `solana-cache` | `~/.cache/solana` | Platform tools for `cargo build-sbf` |
| `solana-config` | `~/.config/solana` | CLI config and your local keypair (`id.json`) |

Your keypair never lives in the repository. To start over, remove the volume with `docker volume rm kalea_solana-config`.

## Performance on Windows

The source code is mounted from your checkout, so you can edit it with any Windows editor. Build output goes to volumes instead, because Cargo writing thousands of files to a Windows drive (`C:\`) through the mount is very slow. The first build compiles every dependency and takes several minutes; later builds only recompile the program.

Because `target/` lives in a volume, it is not visible from Windows. Use `docker compose run --rm solana ...` to read files from it.

## Devnet

Inside the container:

```sh
solana config set --url devnet
solana-keygen new --no-bip39-passphrase     # stored in the solana-config volume
solana airdrop 2                            # or https://faucet.solana.com
```

Devnet USDC (Circle) mint: `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`. Request test USDC at <https://faucet.circle.com>.

Never commit keypair files.
