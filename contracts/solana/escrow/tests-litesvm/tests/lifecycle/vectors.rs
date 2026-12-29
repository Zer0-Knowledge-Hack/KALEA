//! Runs the shared vectors of `docs/escrow-test-vectors.json` (docs/escrow-spec.md, section 10).

use super::*;
use serde_json::Value;

const VECTORS: &str = include_str!("../../../../../../docs/escrow-test-vectors.json");
/// Every requirement name a vector may use, so a misspelled one cannot silently skip a scenario.
const KNOWN: [&str; 3] = ["no_operator", "pinned_config", "arbiter_not_party"];
/// Rules of the specification that this program implements. A vector that requires another one is skipped.
const IMPLEMENTED: [&str; 1] = ["no_operator"];

/// Decimal USDC to base units (6 decimals).
fn units(v: &Value) -> i64 {
    let s = v.as_str().expect("amount");
    let (sign, s) = s.strip_prefix('-').map_or((1, s), |r| (-1, r));
    let (int, frac) = s.split_once('.').unwrap_or((s, ""));
    assert!(frac.len() <= 6, "{s} has more decimals than the token");
    let frac: i64 = format!("{frac:0<6}").parse().unwrap();
    sign * (int.parse::<i64>().unwrap() * UNIT as i64 + frac)
}

fn code_of(name: &str) -> u32 {
    escrow(match name {
        "InvalidAmount" => EscrowError::InvalidAmount,
        "InvalidTimeout" => EscrowError::InvalidTimeout,
        "SameParties" => EscrowError::SameParties,
        "InvalidMerchant" => EscrowError::InvalidMerchant,
        "InvalidState" => EscrowError::InvalidState,
        "DeadlinePassed" => EscrowError::DeadlinePassed,
        "NotExpired" => EscrowError::NotExpired,
        "Paused" => EscrowError::Paused,
        "NotAllowed" => EscrowError::NotAllowed,
        other => panic!("no Solana error for {other}"),
    })
}

struct Run {
    env: Env,
    buy: bool,
    new_arbiter: Keypair,
    /// Holds no role: the contract has no operator (specification, section 2.1).
    no_role: Keypair,
    order: Option<Address>,
}

impl Run {
    fn who(&self, role: &str) -> Keypair {
        let e = &self.env;
        match (role, self.buy) {
            ("depositor", true) | ("recipient", false) => e.merchant.insecure_clone(),
            ("depositor", false) | ("recipient", true) => e.user.insecure_clone(),
            ("arbiter", _) => e.arbiter.insecure_clone(),
            ("new_arbiter", _) => self.new_arbiter.insecure_clone(),
            ("admin", _) => e.admin.insecure_clone(),
            ("operator", _) => self.no_role.insecure_clone(),
            ("stranger", _) => e.outsider.insecure_clone(),
            (other, _) => panic!("unknown role {other}"),
        }
    }

    fn status(&self) -> Status {
        self.env.order_state(&self.order.expect("order")).status
    }

    fn admin(&mut self, ix: Instruction) {
        let admin = self.env.admin.insecure_clone();
        assert_ok(self.env.send(ix, &[&admin]));
    }

    fn lock(&mut self, step: &Value, defaults: &Value) {
        let get = |k: &str| step.get(k).unwrap_or(&defaults[k]).clone();
        let party = |k: &str, default: &str| {
            let role = step.get(k).map_or(default, |r| r.as_str().unwrap());
            self.who(role).pubkey()
        };
        let merchant_role = if self.buy { "depositor" } else { "recipient" };
        let depositor = self.who("depositor");
        let reference = get("reference").as_u64().unwrap() as u8;
        let mut p = self.env.default_params(
            party("recipient", "recipient"),
            party("merchant", merchant_role),
            reference,
        );
        p.recipient_amount = units(&get("recipient_amount")) as u64;
        p.reward = units(&get("reward")) as u64;
        p.insurance = units(&get("insurance")) as u64;
        p.payment_timeout = get("payment_timeout").as_u64().unwrap();
        p.confirmation_timeout = get("confirmation_timeout").as_u64().unwrap();
        let ix = self.env.lock_ix(depositor.pubkey(), p);
        let result = self.env.send(ix, &[&depositor]);
        match step.get("error").map(|e| e.as_str().unwrap()) {
            None => {
                assert_ok(result);
                self.order = Some(self.env.order_address(&depositor.pubkey(), reference));
            }
            // The order address is derived from the reference, so reuse fails at account creation.
            Some("DuplicateRef") => assert_already_in_use(result),
            Some(e) => assert_code(result, code_of(e)),
        }
    }

    fn step(&mut self, step: &Value, defaults: &Value) {
        let action = step["do"].as_str().unwrap();
        match action {
            "lock" => return self.lock(step, defaults),
            "advance" => return self.env.advance(step["seconds"].as_i64().unwrap()),
            "pause" => {
                let ix = self.env.admin_ix(
                    self.env.admin.pubkey(),
                    kalea_escrow::instruction::SetPaused { paused: true }.data(),
                );
                return self.admin(ix);
            }
            "rotate_payouts" => {
                let (a, b) = (Keypair::new().pubkey(), Keypair::new().pubkey());
                let (vault, fund) = (
                    self.env.new_token_account(&a),
                    self.env.new_token_account(&b),
                );
                let ix = self.env.set_vaults_ix(self.env.admin.pubkey(), vault, fund);
                return self.admin(ix);
            }
            "rotate_arbiter" => {
                let ix = self.env.admin_ix(
                    self.env.admin.pubkey(),
                    kalea_escrow::instruction::SetRoles {
                        arbiter: pk(self.new_arbiter.pubkey()),
                    }
                    .data(),
                );
                return self.admin(ix);
            }
            _ => {}
        }
        let order = self.order.expect("a lock comes first");
        // Settling closes the vault. Put one back so a later attempt reaches the program's state checks.
        if matches!(
            self.status(),
            Status::Released | Status::Cancelled | Status::Expired
        ) {
            self.env.revive_vault(&order);
        }
        // `expire` is permissionless: any signer works.
        let by = self.who(step.get("by").map_or("stranger", |r| r.as_str().unwrap()));
        let who = by.pubkey();
        let ix = match action {
            "mark_paid" => self.env.mark_paid_ix(who, order),
            "dispute" => self.env.dispute_ix(who, order),
            "release" => self.env.settle_ix(Settle::Release, who, order),
            "cancel" => self.env.refund_ix(Exit::Cancel, who, order),
            "expire" => self.env.refund_ix(Exit::Expire, who, order),
            "resolve" if step["fiat_paid"].as_bool().unwrap() => {
                self.env.settle_ix(Settle::ResolveRelease, who, order)
            }
            "resolve" => self.env.refund_ix(Exit::ResolveRefund, who, order),
            other => panic!("unknown action {other}"),
        };
        let result = self.env.send(ix, &[&by]);
        match step.get("error") {
            None => assert_ok(result),
            Some(e) => assert_code(result, code_of(e.as_str().unwrap())),
        }
    }

    fn balances(&self) -> [(&'static str, i64); 4] {
        let e = &self.env;
        let b = |a: &Address| e.balance(a) as i64;
        let of = |role: &str| b(&e.token_of(&self.who(role).pubkey()));
        [
            ("depositor", of("depositor")),
            ("recipient", of("recipient")),
            ("reward_vault", b(&e.reward_vault)),
            ("insurance_fund", b(&e.insurance_fund)),
        ]
    }
}

#[test]
fn shared_vectors() {
    let doc: Value = serde_json::from_str(VECTORS).unwrap();
    let (mut ran, mut skipped) = (0, Vec::new());
    for v in doc["vectors"].as_array().unwrap() {
        let name = v["name"].as_str().unwrap();
        let requires = v["requires"].as_array().cloned().unwrap_or_default();
        for r in &requires {
            let r = r.as_str().unwrap();
            assert!(KNOWN.contains(&r), "{name}: unknown requirement {r}");
        }
        let missing = requires
            .iter()
            .any(|r| !IMPLEMENTED.contains(&r.as_str().unwrap()));
        if missing {
            skipped.push(name);
            continue;
        }
        // Printed so that a failed assertion names its vector.
        println!("vector: {name}");
        let mut env = Env::new();
        let new_arbiter = Keypair::new();
        let no_role = Keypair::new();
        for k in [&new_arbiter, &no_role] {
            env.svm.airdrop(&k.pubkey(), 100_000_000_000).unwrap();
        }
        let mut run = Run {
            env,
            buy: v["side"].as_str().unwrap() == "buy",
            new_arbiter,
            no_role,
            order: None,
        };
        let start = run.balances();
        for step in v["steps"].as_array().unwrap() {
            run.step(step, &doc["defaults"]);
        }
        for ((party, before), (_, after)) in start.iter().zip(run.balances()) {
            let want = units(&v["expect"]["balances"][*party]);
            assert_eq!(after - before, want, "{name}: {party}");
        }
        match v["expect"]["status"].as_str() {
            Some(want) => {
                let got = match run.status() {
                    Status::EscrowLocked => "escrow_locked",
                    Status::FiatSent => "fiat_sent",
                    Status::Disputed => "disputed",
                    Status::Released => "released",
                    Status::Cancelled => "cancelled",
                    Status::Expired => "expired",
                };
                assert_eq!(got, want, "{name}: status");
            }
            None => assert!(run.order.is_none(), "{name}: no order"),
        }
        ran += 1;
    }
    println!("vectors: {ran} run, skipped: {skipped:?}");
}
