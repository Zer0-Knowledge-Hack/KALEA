# Solana toolchain for Kalea contributors.
# Anchor 1.2.x and the Agave CLI support Linux and macOS only, so Windows
# contributors build and test the Solana program inside this container.
FROM ubuntu:24.04

# Agave must match the version that built the deployed program
# (contracts/solana/escrow/deployments/devnet.md), or `cargo build-sbf`
# produces a binary with a different hash.
ARG AGAVE_VERSION=4.4.2
# Host Rust for cargo and the LiteSVM tests, which need rustc 1.97.1 or newer.
# Matches contracts/solana/escrow/tests-litesvm/rust-toolchain.toml, so rustup
# does not download another toolchain on every run.
ARG RUST_VERSION=1.98.1
# Anchor CLI is only used to build the IDL (`anchor idl build`); the program
# itself is built with `cargo build-sbf`.
ARG ANCHOR_VERSION=1.2.2
ARG NODE_MAJOR=24

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        build-essential bzip2 ca-certificates curl git gnupg libssl-dev \
        libudev-dev pkg-config xz-utils \
    && curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && npm install -g corepack@latest \
    && corepack enable \
    && rm -rf /var/lib/apt/lists/*

# Anchor ships a prebuilt Linux binary, so no source build is needed.
# The checksum matches the release asset digest on GitHub; update it with the version.
ARG ANCHOR_SHA256=e2c35a973bcfe476f3a89b120e99820f917229faf33d3e71f6625bd94199e741
RUN curl -fsSL -o /usr/local/bin/anchor \
        "https://github.com/solana-foundation/anchor/releases/download/v${ANCHOR_VERSION}/anchor-${ANCHOR_VERSION}-x86_64-unknown-linux-gnu" \
    && echo "${ANCHOR_SHA256}  /usr/local/bin/anchor" | sha256sum --check --strict \
    && chmod +x /usr/local/bin/anchor

# Pre-create volume mount points owned by the dev user; new named volumes copy this ownership.
RUN mkdir -p \
        /workspace/contracts/solana/escrow/target \
        /workspace/contracts/solana/escrow/tests-litesvm/target \
    && chown -R ubuntu:ubuntu /workspace

USER ubuntu
WORKDIR /home/ubuntu

ENV PATH="/home/ubuntu/.cargo/bin:/home/ubuntu/.local/share/solana/install/active_release/bin:${PATH}"

RUN curl -fsSL https://sh.rustup.rs \
        | sh -s -- -y --profile minimal --default-toolchain "${RUST_VERSION}" --component rustfmt,clippy \
    && sh -c "$(curl -sSfL https://release.anza.xyz/v${AGAVE_VERSION}/install)" \
    && mkdir -p /home/ubuntu/.config/solana /home/ubuntu/.cache/solana /home/ubuntu/.cargo/registry

WORKDIR /workspace
